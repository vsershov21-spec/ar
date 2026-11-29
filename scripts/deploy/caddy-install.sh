#!/usr/bin/env bash
# Каноничный блок сайта ar.vershov.com из репозитория → /etc/caddy/Caddyfile (OPS-13/14, root на swe).
# Заменяет только блок `ar.vershov.com { … }` (остальные сайты файла как были), корень сайта (`root * …`) берёт из
# текущего блока. Вместо наслоившихся awk-правок (pilot-setup, lab-setup, progress-*, caddy-encode, caddy-static).
#
#   bash caddy-install.sh                — показать diff и проверить `caddy validate` (ничего не меняет)
#   bash caddy-install.sh --apply        — записать (бэкап /etc/caddy/Caddyfile.bak.<время>), reload, проверки curl;
#                                          сломалось (страницы, API, /mvp) — откат на бэкап и reload
#   bash caddy-install.sh --test         — без root и без сервера: свой Caddy на 127.0.0.1 с фиктивным релизом,
#                                          проверка маршрутов, кэша, 404 и заголовков (CI, ноутбук; CADDY=<бинарь>)
# Блок берётся рядом со скриптом (../../server/caddy/ar.vershov.com.caddy) или скачивается с коммита REF.
set -u
MODE=dry; for a in "$@"; do case "$a" in --apply) MODE=apply ;; --test) MODE=test ;; esac; done
HERE=$(cd "$(dirname "$0")" && pwd)
BLOCK=${BLOCK:-$HERE/../../server/caddy/ar.vershov.com.caddy}
CADDY=${CADDY:-caddy}
SITE='ar.vershov.com {'
T=$(mktemp -d); trap 'rm -rf "$T"; [ -n "${CPID:-}" ] && kill "$CPID" 2>/dev/null' EXIT
if [ ! -f "$BLOCK" ]; then
  REF=${REF:-main}
  curl -fsSL "https://raw.githubusercontent.com/vsershov21-spec/ar/$REF/server/caddy/ar.vershov.com.caddy" -o "$T/block" || { echo "нет блока сайта (ни рядом, ни по REF=$REF)"; exit 1; }
  BLOCK=$T/block
fi
VER=$("$CADDY" version 2>/dev/null | head -1)
echo "=== $(date -Is) caddy-install ($MODE, caddy ${VER:-?}) ==="
# log_skip — с Caddy 2.8; раньше это skip_log
adapt() { # $1 = файл блока, $2 = корень → stdout
  local b; b=$(sed "s#@@ROOT@@#$2#g" "$1")
  case "$VER" in v2.[0-7].*) b=$(printf '%s\n' "$b" | sed 's/^\(\t*\)log_skip /\1skip_log /') ;; esac
  printf '%s\n' "$b"
}
# заменить блок сайта в Caddyfile: $1 = файл, $2 = новый блок → stdout (блок — по глубине скобок)
replace_block() {
  awk -v site="$SITE" -v nb="$2" '
    BEGIN { while ((getline l < nb) > 0) blk = blk l "\n"; close(nb) }
    !inb && $0 == site { inb = 1; depth = 0; printf "%s", blk; done = 1 }
    inb { t = $0; sub(/#.*/, "", t); o = gsub(/\{/, "{", t); c = gsub(/\}/, "}", t); depth += o - c; if (depth <= 0 && (o || c)) inb = 0; next }
    { print }
    END { if (!done) exit 3 }' "$1"
}

if [ "$MODE" = test ]; then
  command -v "$CADDY" >/dev/null || { echo "нет caddy (CADDY=<путь к бинарю>)"; exit 1; }
  R=$T/root; mkdir -p "$R/mvp/assets" "$R/mvp/models/v2/opt" "$R/mvp/voice/el" "$R/assets" "$R/lab/assets" "$R/models/opt" "$R/models/vosk-ru-small-0.22" "$R/test"
  echo '<html>root</html>' > "$R/index.html"; echo '<html>pilot</html>' > "$R/mvp/index.html"; echo '<html>lab</html>' > "$R/lab/index.html"; echo '<html>test</html>' > "$R/test/index.html"
  echo 'console.log(1)' > "$R/mvp/assets/main-ABCDEF12.js"; printf '\0asm\1\0\0\0' > "$R/mvp/assets/basis_transcoder-ABCDEF12.wasm"
  echo 'glb' > "$R/mvp/models/v2/opt/kind_v5.0123456789.glb"; echo '{"lines":{}}' > "$R/mvp/voice/el/manifest.json"; echo 'mp3' > "$R/mvp/voice/el/a.12345678.mp3"
  echo 'glb' > "$R/models/opt/cat.0123456789.glb"; echo 'tar' > "$R/models/vosk-ru-small-0.22/model.tar.gz"; echo '{"name":"x"}' > "$R/ar-status.json"
  PORT=${PORT:-18$((RANDOM % 900 + 100))}
  adapt "$BLOCK" "$R" | sed "s#^ar\.vershov\.com {#http://127.0.0.1:$PORT {#" > "$T/site"
  printf '{\n\tadmin off\n\tauto_https off\n\tpersist_config off\n}\n' > "$T/Caddyfile"; cat "$T/site" >> "$T/Caddyfile"
  "$CADDY" validate --adapter caddyfile --config "$T/Caddyfile" >"$T/v" 2>&1 || { echo "validate: ПЛОХО"; tail -5 "$T/v"; exit 1; }
  echo "validate: OK"
  "$CADDY" run --adapter caddyfile --config "$T/Caddyfile" >"$T/log" 2>&1 & CPID=$!
  for _ in $(seq 1 50); do curl -s -o /dev/null "http://127.0.0.1:$PORT/" && break; sleep 0.1; done
  H="http://127.0.0.1:$PORT"; fails=0
  t() { # путь  код  тип(regexp)  cache(regexp)  тело(regexp)
    local h b code type cc
    h=$(curl -s -D - -o "$T/body" "$H$1" | tr -d '\r'); b=$(head -c 200 "$T/body" | tr -d '\0')
    code=$(printf '%s' "$h" | awk 'NR==1{print $2}'); type=$(printf '%s' "$h" | awk -F': ' 'tolower($1)=="content-type"{print $2}'); cc=$(printf '%s' "$h" | awk -F': ' 'tolower($1)=="cache-control"{print $2}')
    if [ "$code" = "$2" ] && { [ "${3:-.}" = . ] || printf '%s' "$type" | grep -Eqi "$3"; } && { [ -z "${4:-}" ] || printf '%s' "$cc" | grep -Eq "$4"; } && { [ -z "${5:-}" ] || printf '%s' "$b" | grep -Eq "$5"; }; then echo "  ✓ $1 → $code ${type:-—} ${cc:-—}"
    else echo "  ✗ $1 → $code ${type:-—} ${cc:-—} «$(printf '%s' "$b" | head -c 40)» (ждём $2 ${3:-} ${4:-} ${5:-})"; fails=$((fails + 1)); fi
  }
  t / 200 html no-cache root; t /mvp/ 200 html no-cache pilot; t /mvp/x/y 200 html no-cache pilot; t /lab/deep 200 html no-cache lab; t /test 200 html no-cache test
  t /mvp/assets/main-ABCDEF12.js 200 javascript immutable; t /mvp/assets/basis_transcoder-ABCDEF12.wasm 200 'application/wasm' immutable
  t /mvp/models/v2/opt/kind_v5.0123456789.glb 200 . immutable; t /models/opt/cat.0123456789.glb 200 . immutable
  t /mvp/voice/el/manifest.json 200 json no-cache '"lines"'; t /mvp/voice/el/a.12345678.mp3 200 audio immutable
  t /models/vosk-ru-small-0.22/model.tar.gz 200 . 'max-age=86400'; t /ar-status.json 200 json no-cache
  t /mvp/assets/nope-00000000.js 404 . no-store; t /mvp/voice/el/nope.json 404 . no-store; t /mvp/models/nope.glb 404 . no-store; t /mvp/nope.json 404 . no-store
  t /models/vosk-nope/model.tar.gz 404 . no-store
  t /mvp 308
  H2=$(curl -s -D - -o /dev/null "$H/mvp/" | tr -d '\r')
  for k in 'strict-transport-security: max-age' 'x-content-type-options: nosniff' 'referrer-policy: strict-origin' 'permissions-policy: camera=\(self\), microphone=\(self\)' 'x-frame-options: deny' 'content-security-policy-report-only: default-src'; do
    printf '%s' "$H2" | grep -Eqi "^$k" && echo "  ✓ заголовок ${k%%:*}" || { echo "  ✗ нет заголовка ${k%%:*}"; fails=$((fails + 1)); }
  done
  printf '%s' "$H2" | grep -qi '^server:' && { echo "  ✗ заголовок Server не убран"; fails=$((fails + 1)); }
  [ "$fails" = 0 ] && { echo "ИТОГ: OK"; exit 0; } || { echo "ИТОГ: ПЛОХО ($fails)"; tail -5 "$T/log"; exit 1; }
fi

CF=${CF:-/etc/caddy/Caddyfile}
H=${H:-https://ar.vershov.com}
[ -f "$CF" ] || { echo "нет $CF"; exit 1; }
grep -qx "$SITE" "$CF" || { echo "в $CF нет строки «$SITE» — ничего не делаю"; exit 1; }
OLD=$(awk -v site="$SITE" '$0==site{p=1} p{print; t=$0; sub(/#.*/,"",t); d+=gsub(/\{/,"{",t)-gsub(/\}/,"}",t); if(d<=0) exit}' "$CF")
ROOT=${ROOT:-$(printf '%s\n' "$OLD" | awk '$1=="root" && $2=="*"{print $3; exit}')}
[ -n "$ROOT" ] || { echo "в текущем блоке нет «root * …» — задайте ROOT=/srv/ar/current"; exit 1; }
echo "корень сайта: $ROOT"
adapt "$BLOCK" "$ROOT" > "$T/site"
replace_block "$CF" "$T/site" > "$T/Caddyfile" || { echo "замена блока не удалась"; exit 1; }
echo "--- diff блока $SITE (было → станет) ---"
diff -u <(printf '%s\n' "$OLD") "$T/site" | head -400
if ! "$CADDY" validate --adapter caddyfile --config "$T/Caddyfile" >"$T/v" 2>&1; then echo "validate: ПЛОХО — ничего не меняю"; tail -8 "$T/v"; exit 1; fi
echo "validate: OK"
[ -n "${DRY_OUT:-}" ] && cp "$T/Caddyfile" "$DRY_OUT"
[ "$MODE" = apply ] || { echo "проверка без записи (dry; DRY_OUT=<файл> — сохранить новый Caddyfile). Записать: bash $0 --apply"; exit 0; }

BAK="$CF.bak.$(date +%s)"; cp -a "$CF" "$BAK"; echo "бэкап: $BAK"
rollback() { echo "ОТКАТ на $BAK: $1"; cp -a "$BAK" "$CF"; "$CADDY" validate --adapter caddyfile --config "$CF" >/dev/null 2>&1 && systemctl reload caddy && echo "откат: CADDY OK"; }
cat "$T/Caddyfile" > "$CF"
systemctl reload caddy || { rollback "reload не прошёл"; exit 1; }
sleep 3
bad=0
CUR=$ROOT bash "$HERE/http-smoke.sh" || bad=1
api=$(curl -s --max-time 10 "$H/api/progress/health"); echo "api health: $api"; printf '%s' "$api" | grep -q '"ok":true' || bad=1
HD=$(curl -sI "$H/mvp/" | tr -d '\r')
for k in strict-transport-security x-content-type-options referrer-policy permissions-policy; do printf '%s' "$HD" | grep -qi "^$k:" || { echo "  ✗ нет заголовка $k"; bad=1; }; done
[ "$bad" = 1 ] && { rollback "проверки не прошли"; exit 1; }
echo "ИТОГ: OK — блок $SITE из репозитория (бэкап $BAK)"
