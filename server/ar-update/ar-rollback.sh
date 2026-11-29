#!/usr/bin/env bash
# Быстрый откат /mvp на сервере (OPS-02, цель < 2 мин): /usr/local/bin/ar-rollback, пользователь vershov-commander
# (Desktop Commander) — root не нужен. Сборки release лежат в /srv/ar/release-dist/<sha> (.ok — прошла проверки).
#
#   ar-rollback --list          — что на сайте, какие сборки release в кэше (новые сверху), HOLD
#   ar-rollback prev            — /mvp на предыдущую сборку из кэша (не ту, что сейчас)
#   ar-rollback <sha>           — /mvp на эту сборку (7 символов; нет в кэше — соберёт, это 5–15 мин)
#   ar-rollback --freeze        — заморозить сайт целиком как есть (HOLD без содержимого)
#   ar-rollback --release       — снять HOLD: ar-update снова берёт ветку release и main как обычно
#
# Как работает: пишет /srv/ar/HOLD «mvp=<sha>» и сразу запускает ar-update с AR_FAST=1 (корень и /lab — из текущего
# релиза, без пересборки main) — переключение за секунды. HOLD держит /mvp, пока его не снимут: таймер ничего не
# перезапишет. Ветку release на GitHub при этом стоит тоже вернуть (npm run release:rollback), иначе после
# --release /mvp снова станет головой release.
set -u
BASE=${AR_BASE:-/srv/ar}
UPD=${AR_UPDATE:-/usr/local/bin/ar-update.sh}
RC=$BASE/release-dist
cur() { readlink "$BASE/current" 2>/dev/null | xargs -r basename; }
mvp_of() { local c; c=$(cur); case "$c" in *-r*) echo "${c##*-r}" ;; esac; }
cached() { ls -1dt "$RC"/*/ 2>/dev/null | while read -r d; do [ -f "$d.ok" ] && basename "$d"; done; }
mark() { grep -o '<meta name="ar-build" content="[^"]*"' "$BASE/current/mvp/index.html" 2>/dev/null | sed 's/.*content="//; s/"$//'; }
show() {
  echo "сейчас: $(cur)   /mvp: «$(mark)»"
  if [ -f "$BASE/HOLD" ]; then echo "HOLD: «$(head -c 80 "$BASE/HOLD" | tr -d '\n')» с $(date -r "$BASE/HOLD" -Is)"; else echo "HOLD: нет"; fi
  echo "сборки release в кэше (новые сверху):"
  for s in $(cached); do
    printf '  %s  %s%s\n' "$s" "$(date -r "$RC/$s/.ok" '+%F %H:%M')" "$( [ "$s" = "$(mvp_of)" ] && echo '  ← сейчас на /mvp')"
  done
  ls "$RC"/*.failed >/dev/null 2>&1 && echo "не собрались: $(cd "$RC" && ls *.failed | sed 's/\.failed//' | tr '\n' ' ')"
}
run_update() {
  local t0=$SECONDS
  echo "ar-update (AR_FAST=1)…"
  AR_FAST=1 AR_LOCK_WAIT=${AR_LOCK_WAIT:-900} bash "$UPD"; local rc=$?
  tail -n 8 "$BASE/update.log" | grep -v '^npm WARN'
  echo "за $((SECONDS - t0)) с, код $rc"
  return $rc
}
case "${1:-}" in
  --list|-l|"") show ;;
  --freeze) : > "$BASE/HOLD"; echo "HOLD: сайт заморожен (ar-update ничего не меняет). Снять: ar-rollback --release"; show ;;
  --release)
    rm -f "$BASE/HOLD"; echo "HOLD снят"
    AR_LOCK_WAIT=900 bash "$UPD"; tail -n 6 "$BASE/update.log" | grep -v '^npm WARN'; show ;;
  -h|--help) sed -n 2,16p "$0" ;;
  *)
    T=$1
    if [ "$T" = prev ]; then
      NOWR=$(mvp_of)
      T=$(cached | grep -vx "${NOWR:-none}" | head -1)
      [ -n "$T" ] || { echo "в кэше нет другой сборки release (кроме ${NOWR:-—}) — откат через git: npm run release:rollback"; show; exit 1; }
    fi
    [[ "$T" =~ ^[0-9a-f]{7,40}$ ]] || { echo "ожидаю sha (7+ символов [0-9a-f]) или prev"; exit 2; }
    T=${T:0:7}
    [ -f "$RC/$T/.ok" ] || echo "ВНИМАНИЕ: сборки $T нет в кэше — ar-update соберёт этот коммит (5–15 мин)"
    rm -f "$RC/$T.failed"
    printf 'mvp=%s\n' "$T" > "$BASE/HOLD"
    echo "HOLD: /mvp = $T"
    run_update
    M=$(mark)
    if [ "$(mvp_of)" = "$T" ]; then echo "ИТОГ: OK — /mvp = $T «$M» ($(cur)). HOLD стоит; снять после исправления: ar-rollback --release"
    else echo "ИТОГ: ПЛОХО — на сайте $(cur) «$M», ждали /mvp $T (см. $BASE/update.log)"; exit 1; fi
    ;;
esac
