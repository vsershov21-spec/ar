#!/bin/bash
# Автообновление ar.vershov.com — /usr/local/bin/ar-update.sh (сервис ar-update, таймер раз в 2 мин, пользователь
# vershov-commander; юниты — server/systemd/). Ставит scripts/deploy/release-setup.sh (с бэкапом и откатом);
# docs/RELEASE.md, docs/RUNBOOK.md.
#
#   main    → корень (/), /lab, /test: push в main → через 2–5 мин на сайте;
#   release → /mvp (редакция pilot, к детям): только из ветки release. Своя рабочая копия $RSRC, сборка
#             AR_EDITIONS=mvp,pilot, готовый результат — кэш $RCACHE/<sha> (пересобирается только при новом коммите
#             release; push в main /mvp не трогает).
#
# Имя релиза: /srv/ar/releases/<main>-r<release>; ветки release нет — <main>, /mvp из main (как было до 26.11).
#
# /mvp изолирован от main (OPS-01): сборка pilot читает ассеты из /mvp/ и несёт их снимок в dist/mvp/
# (scripts/build/pilot-assets.mjs) — модели, озвучку, Vosk, клипы Meshy, звуки — такими, какими они были при сборке
# release. /mvp из кэша кладётся целиком жёсткими ссылками. Старые сборки release (до 30.11, без mvp/ar-release.json)
# — как раньше: недостающие хэшированные файлы докладываются в корень без перезаписи (cp -an).
#
# Проверки (OPS-05/06): сборка release → дымовой тест scripts/build/release-smoke.mjs (AR_REQUIRE_EXTRA=1 в ar.env —
# нет Vosk/озвучки/сжатых моделей = ошибка) и покрытие озвучки scripts/voice/coverage.mjs --require (ВНИМАНИЕ;
# AR_REQUIRE_COVERAGE=1 — ошибка); не прошёл — sha помечается $RCACHE/<sha>.failed, /mvp остаётся прежним.
# После переключения симлинка — проверка по HTTP (AR_SMOKE_URL в ar.env, scripts/deploy/http-smoke.sh): не прошла —
# симлинк назад, виновник (main или release) помечается .failed.
#
# Красный main не блокирует /mvp (OPS-04): сборка main упала — $BASE/main-<sha>.failed (повторов каждые 2 мин нет,
# новый коммит main — новая попытка), корень и /lab остаются из текущего релиза, шаг release выполняется.
#
# Ручное управление (OPS-02), файл $BASE/HOLD (владелец vershov-commander; server/ar-update/ar-rollback.sh):
#   пустой или «all»  — ничего не трогать (сайт заморожен, таймер идёт вхолостую);
#   «mvp=<sha>»       — /mvp держать на сборке release <sha> (из кэша $RCACHE; нет — собрать этот коммит), корень и
#                       /lab обновляются как обычно. AR_FAST=1 (ar-rollback.sh) — без пересборки main: только /mvp.
# Один запуск за раз: flock $BASE/.lock (AR_LOCK_WAIT=<с> — ждать, по умолчанию сразу выйти).
set -euo pipefail
source "${AR_ENV:-/etc/ar/ar.env}"            # REPO_URL, BRANCH, [RELEASE_BRANCH, AR_REQUIRE_EXTRA, AR_SMOKE_URL, AR_SMOKE_RESOLVE]
BASE=${AR_BASE:-/srv/ar}                       # AR_ENV / AR_BASE — только для проверки на стенде (tests)
export HOME=$BASE npm_config_cache=$BASE/.npm
SRC=$BASE/repo; RSRC=$BASE/repo-release; RCACHE=$BASE/release-dist; LOG=$BASE/update.log
RB=${RELEASE_BRANCH:-release}
exec >>"$LOG" 2>&1
mkdir -p "$RCACHE" "$BASE/releases"
exec 9>"$BASE/.lock"
flock -w "${AR_LOCK_WAIT:-0}" 9 || { [ "${AR_LOCK_WAIT:-0}" = 0 ] && exit 0; echo "$(date -Is) ar-update занят дольше ${AR_LOCK_WAIT} с — пропуск"; exit 1; }

# ── HOLD ──
PIN=""
if [ -f "$BASE/HOLD" ]; then
  HV=$(head -c 200 "$BASE/HOLD" | tr -d ' \t\r\n')
  if [ "h:$HV" != "$(cat "$BASE/.hold-seen" 2>/dev/null || true)" ]; then
    echo "$(date -Is) HOLD: «${HV:-all}» — $( [ "${HV#mvp=}" != "$HV" ] && echo "/mvp закреплён" || echo "сайт заморожен")"
    printf 'h:%s' "$HV" > "$BASE/.hold-seen"
  fi
  if [[ "$HV" =~ ^mvp=([0-9a-f]{7,40})$ ]]; then PIN=${BASH_REMATCH[1]:0:7}
  else exit 0; fi
elif [ -f "$BASE/.hold-seen" ]; then
  rm -f "$BASE/.hold-seen"; echo "$(date -Is) HOLD снят — обычный режим"
fi

# ── main ──
if [ ! -d "$SRC/.git" ]; then git clone --depth 50 -b "${BRANCH:-main}" "$REPO_URL" "$SRC"; fi
cd "$SRC"
git fetch -q origin "${BRANCH:-main}"
NEW=$(git rev-parse --short FETCH_HEAD)

# ── release: есть ли ветка (сеть упала — ждём следующего раза, не публикуем /mvp из main) ──
RSHA=""
if [ -n "$PIN" ]; then
  RSHA=$PIN
else
  RHEADS=$(git ls-remote --heads origin "$RB") || { echo "$(date -Is) ls-remote $RB: ошибка сети — пропуск"; exit 1; }
  if [ -n "$RHEADS" ]; then
    [ -d "$RSRC/.git" ] || git clone -q --depth 50 -b "$RB" "$REPO_URL" "$RSRC"
    git -C "$RSRC" fetch -q origin "$RB"
    RSHA=$(git -C "$RSRC" rev-parse --short=7 FETCH_HEAD)
  fi
fi

CUR=$(readlink "$BASE/current" 2>/dev/null | xargs -r basename || true)
CUR_MAIN=${CUR%%-r*}
OLDR=""; case "$CUR" in *-r*) OLDR=${CUR##*-r} ;; esac
HAVE_CUR=0; [ -f "$BASE/current/index.html" ] && HAVE_CUR=1
# main этого sha уже не собрался (или AR_FAST) — корень остаётся прежним
MEFF=$NEW
if [ "$HAVE_CUR" = 1 ] && { [ -f "$BASE/main-$NEW.failed" ] || [ "${AR_FAST:-0}" = 1 ]; }; then MEFF=$CUR_MAIN; fi
# release этого sha уже не собрался — /mvp остаётся прежним
EFF=$RSHA
if [ -n "$RSHA" ] && [ -f "$RCACHE/$RSHA.failed" ]; then EFF=$OLDR; fi
NAME=$MEFF; [ -n "$EFF" ] && NAME="$MEFF-r$EFF"
[ "$NAME" = "$CUR" ] && exit 0
echo "$(date -Is) сборка $NAME (main $NEW${MEFF:+, корень $MEFF}, release ${RSHA:-нет}${PIN:+ — HOLD})"

# диск: < 2 ГБ — предупреждение, < 1 ГБ — не собираем (сайт остаётся прежним)
AVAIL=$(df -Pk "$BASE" | awk 'NR==2{print $4}')
if [ "${AVAIL:-0}" -lt "${AR_MIN_FREE_KB:-1048576}" ]; then echo "$(date -Is) ВНИМАНИЕ: свободно $((AVAIL / 1024)) МБ — сборка пропущена"; exit 1; fi
[ "$AVAIL" -lt 2097152 ] && echo "$(date -Is) ВНИМАНИЕ: на диске свободно $((AVAIL / 1024)) МБ (< 2 ГБ)"

rm -rf "$BASE"/releases/.build-* 2>/dev/null || true
TMP=$BASE/releases/.build-$$
mkdir -p "$TMP"
copy_tree() { # $1 → $2: жёсткими ссылками (тот же диск), иначе копией
  cp -al "$1/." "$2/" 2>/dev/null || { rm -rf "$2" && mkdir -p "$2" && cp -a "$1/." "$2/"; }
}

# ── корень, /lab, /test — из main ──
build_main() {
  echo "$(date -Is) сборка main $NEW (node $(node -v 2>/dev/null || echo '?'))"
  cd "$SRC" || return 1
  git reset -q --hard FETCH_HEAD || return 1
  if [ -f package.json ]; then
    if [ -f package-lock.json ]; then npm ci --no-audit --no-fund || return 1; else npm install --no-audit --no-fund || return 1; fi
    npm run build || return 1
    cp -a dist/. "$TMP/" || return 1
  else
    printf '<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width"><title>AR</title><body style="font:20px system-ui;display:grid;place-items:center;height:100vh;margin:0">AR-кот скоро будет здесь (%s)</body>' "$NEW" > "$TMP/index.html"
  fi
}
ROOTM=$MEFF
if [ "$MEFF" = "$CUR_MAIN" ] && [ "$HAVE_CUR" = 1 ]; then
  echo "main $MEFF без изменений — корень и /lab из текущего релиза"
  copy_tree "$BASE/current" "$TMP"
elif build_main; then
  ROOTM=$NEW
else
  touch "$BASE/main-$NEW.failed"
  echo "$(date -Is) ВНИМАНИЕ: main $NEW не собрался — корень и /lab остаются прежними (${CUR_MAIN:-нет}); /mvp обновляется отдельно; новый коммит main — новая попытка"
  if [ "$HAVE_CUR" = 1 ]; then rm -rf "$TMP" && mkdir -p "$TMP" && copy_tree "$BASE/current" "$TMP"; ROOTM=$CUR_MAIN
  else rm -rf "$TMP"; exit 1; fi
fi

# ── /mvp из release ──
smoke() { # $1 = dist, $2 = sha → дымовой тест сборки (скрипт release, иначе main; нет нигде — пропуск)
  local s=""
  for c in "$RSRC/scripts/build/release-smoke.mjs" "$SRC/scripts/build/release-smoke.mjs"; do [ -f "$c" ] && { s=$c; break; }; done
  [ -n "$s" ] || { echo "release-smoke: скрипта нет — пропуск"; return 0; }
  local req=(); [ "${AR_REQUIRE_EXTRA:-0}" = 1 ] && req=(--require-extra)
  node "$s" --dist "$1" --sha "$2" --write "${req[@]}"
}
build_release() { # $1 = sha → $RCACHE/$1 (dist сборки mvp,pilot); код возврата ≠ 0 — не собралось
  local sha=$1 out=$RCACHE/$1
  [ -f "$out/.ok" ] && { echo "release $sha — из кэша"; return 0; }
  echo "$(date -Is) сборка release $sha"
  [ -d "$RSRC/.git" ] || git clone -q --depth 50 -b "$RB" "$REPO_URL" "$RSRC" || return 1
  cd "$RSRC" || return 1
  if [ -n "$PIN" ]; then
    git reset -q --hard "$sha" 2>/dev/null || { git fetch -q --depth 200 origin "$RB" && git reset -q --hard "$sha"; } || { echo "release: коммита $sha нет"; return 1; }
  else
    git reset -q --hard FETCH_HEAD || return 1
  fi
  [ "$(git rev-parse --short=7 HEAD)" = "$sha" ] || { echo "release: HEAD не $sha"; return 1; }
  npm ci --no-audit --no-fund || return 1
  # кэш сжатых моделей — общий с main (по содержимому): модели, которых release не менял, не кодируются заново
  AR_EDITIONS=mvp,pilot AR_MODEL_CACHE="$SRC/.cache/model-opt" npm run build || return 1
  [ -f dist/mvp/index.html ] || { echo "release: нет dist/mvp/index.html"; return 1; }
  smoke "$RSRC/dist" "$sha" || { echo "release $sha: дымовой тест не прошёл"; return 1; }
  # покрытие озвучки (MECH-05, scripts/voice/coverage.mjs): шаг диалога без записи — кот «говорит пузырём» без голоса.
  # По умолчанию — ВНИМАНИЕ в журнал (алерт ar-monitor); AR_REQUIRE_COVERAGE=1 — сборка не выкатывается
  if [ -f scripts/voice/coverage.mjs ] && [ "${AR_REQUIRE_EXTRA:-0}" = 1 ]; then
    local cov=0
    node scripts/voice/coverage.mjs --require --manifest dist/mvp/voice/el/manifest.json | tail -n 15 || cov=$?
    if [ "$cov" != 0 ]; then
      echo "$(date -Is) ВНИМАНИЕ: покрытие озвучки release $sha — код $cov (1 — шаг диалога без записи, 2 — нет манифеста)"
      [ "${AR_REQUIRE_COVERAGE:-0}" = 1 ] && return 1
    fi
  fi
  rm -rf "$out.tmp" && mkdir -p "$out.tmp" && cp -a dist/. "$out.tmp/" || return 1
  touch "$out.tmp/.ok" && rm -rf "$out" && mv "$out.tmp" "$out" || return 1
  # кэш: 3 последних сборки + та, что сейчас на /mvp (откат на неё — без пересборки); метки неудач старше 14 дней
  ls -1dt "$RCACHE"/*/ 2>/dev/null | tail -n +4 | while read -r d; do [ "$(basename "$d")" = "$OLDR" ] || rm -rf "$d"; done
  find "$RCACHE" "$BASE" -maxdepth 1 -name '*.failed' -mtime +14 -delete 2>/dev/null || true
  echo "$(date -Is) release $sha собран"
}
put_release() { # $1 = sha из кэша → $TMP/mvp (снимок целиком; старая сборка — плюс хэшированные ассеты в корень)
  local src=$RCACHE/$1
  [ -f "$src/mvp/index.html" ] || return 1
  rm -rf "$TMP/mvp" && mkdir -p "$TMP/mvp" && copy_tree "$src/mvp" "$TMP/mvp" || return 1
  if [ -f "$src/mvp/ar-release.json" ]; then echo "/mvp ← release $1 (свой снимок ассетов)"
  else
    cp -an "$src/." "$TMP/" 2>/dev/null || true
    echo "/mvp ← release $1 (старая сборка: ассеты из корня)"
  fi
  rm -f "$TMP/.ok"
}
USED=""
if [ -n "$RSHA" ] && [ "$EFF" = "$RSHA" ]; then
  if build_release "$RSHA" && put_release "$RSHA"; then USED=$RSHA
  else
    echo "$(date -Is) ВНИМАНИЕ: release $RSHA не собрался — /mvp остаётся прежним (${OLDR:-нет}); новый коммит release — новая попытка"
    touch "$RCACHE/$RSHA.failed"
  fi
fi
if [ -n "$RSHA" ] && [ -z "$USED" ] && [ -n "$OLDR" ]; then
  if put_release "$OLDR"; then USED=$OLDR
  elif [ -f "$BASE/current/mvp/index.html" ]; then rm -rf "$TMP/mvp"; mkdir -p "$TMP/mvp"; copy_tree "$BASE/current/mvp" "$TMP/mvp"; USED=$OLDR; echo "/mvp ← текущий релиз ($OLDR)"
  fi
fi
[ -n "$RSHA" ] && [ -z "$USED" ] && echo "$(date -Is) ВНИМАНИЕ: прежнего /mvp из release нет — /mvp из main $ROOTM"
NAME=$ROOTM; [ -n "$USED" ] && NAME="$ROOTM-r$USED"

cd "$BASE"
# ничего не собралось, а /mvp и main — те же, что сейчас на сайте: ничего не переключаем
if [ "$NAME" = "$CUR" ]; then rm -rf "$TMP"; echo "$(date -Is) без изменений: $NAME"; exit 0; fi

# окно совместимости для собранного релиза целиком (и для /mvp из кэша): ассеты живого релиза — «сейчас»
KA=$SRC/scripts/build/keep-assets.mjs
if [ -f "$KA" ] && [ "$HAVE_CUR" = 1 ]; then
  AR_ASSET_POOL=${AR_ASSET_POOL:-$BASE/asset-pool} AR_PREV_RELEASE=$BASE/current node "$KA" --dist "$TMP" || echo "keep-assets: ошибка — без окна совместимости"
fi

REL=$BASE/releases/$NAME
rm -rf "$REL"; mv "$TMP" "$REL"
# что на сайте (для release:rollback, мониторинга): /ar-status.json, без секретов
status_json() {
  local cache failed
  cache=$(cd "$RCACHE" && for d in */; do [ -f "$d.ok" ] && printf '"%s",' "${d%/}"; done)
  failed=$(cd "$RCACHE" && for f in *.failed; do [ -f "$f" ] && printf '"%s",' "${f%.failed}"; done)
  printf '{"name":"%s","main":"%s","release":"%s","hold":"%s","at":"%s","cache":[%s],"failed":[%s]}\n' \
    "$NAME" "$ROOTM" "$USED" "${PIN:+mvp=$PIN}" "$(date -Is)" "${cache%,}" "${failed%,}"
}
status_json > "$REL/.ar-status.tmp" && mv -f "$REL/.ar-status.tmp" "$REL/ar-status.json"
PREV=$(readlink "$BASE/current" 2>/dev/null || true)
ln -sfn "$REL" "$BASE/current.tmp" && mv -Tf "$BASE/current.tmp" "$BASE/current"

# проверка по HTTP (AR_SMOKE_URL, например https://ar.vershov.com): не прошла — назад, виновник .failed
HS=$SRC/scripts/deploy/http-smoke.sh
if [ -n "${AR_SMOKE_URL:-}" ] && [ -f "$HS" ]; then
  set +e
  H="$AR_SMOKE_URL" RESOLVE="${AR_SMOKE_RESOLVE:-}" WANT_MAIN="$ROOTM" WANT_MVP="$USED" CUR="$BASE/current" bash "$HS"
  rc=$?
  set -e
  if [ "$rc" != 0 ]; then
    echo "$(date -Is) ВНИМАНИЕ: проверка по HTTP после переключения не прошла (код $rc) — назад на ${PREV:+$(basename "$PREV")}"
    if [ -n "$PREV" ] && [ -d "$PREV" ]; then ln -sfn "$PREV" "$BASE/current.tmp" && mv -Tf "$BASE/current.tmp" "$BASE/current"; fi
    [ $((rc & 1)) = 1 ] && [ "$ROOTM" != "$CUR_MAIN" ] && touch "$BASE/main-$ROOTM.failed"
    [ $((rc & 2)) = 2 ] && [ -n "$USED" ] && [ "$USED" != "$OLDR" ] && touch "$RCACHE/$USED.failed"
    exit 1
  fi
fi
ls -1dt "$BASE"/releases/* | tail -n +6 | while read -r d; do [ "$d" = "$REL" ] || [ "$d" = "$PREV" ] || rm -rf "$d"; done   # храним 5 последних
echo "$(date -Is) готово: $NAME"
