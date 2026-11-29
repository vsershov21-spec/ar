#!/usr/bin/env bash
# Мониторинг ar.vershov.com (OPS-09, ревью 30.11): /usr/local/bin/ar-monitor.sh, таймер ar-monitor.timer раз в 5 мин
# (server/systemd/), пользователь vershov-commander. Только чтение сайта и журналов; секреты — только в
# /etc/ar/monitor.env (EnvironmentFile юнита), в репозитории — пустые места под них.
#
# Проверяет: страницы /, /lab, /mvp и их ассеты (scripts/deploy/http-smoke.sh из рабочей копии main: метки ar-build,
# main.js, wasm, модель, озвучка, Vosk ≥ 40 МБ, 404 без HTML), /api/progress/health, новые «ВНИМАНИЕ» в
# /srv/ar/update.log, свободное место (< 2 ГБ), сервисы caddy / ar-progress / ar-update.timer, срок TLS (< 14 дней),
# HOLD дольше суток (забыли снять).
# Алерт — при появлении проблемы, повтор раз в ALERT_REPEAT_MIN (60), и «всё снова хорошо», когда прошло.
# Каналы (любой набор, ничего не задано — только журнал /srv/ar/monitor.log):
#   TG_BOT_TOKEN + TG_CHAT_ID   — Telegram-бот;   MAIL_TO — почта через `mail` (если стоит);
#   ALERT_CMD                    — своя команда, текст алерта на stdin;
#   HEARTBEAT_URL                — «пульс» после каждой проверки (healthchecks.io и т. п.: молчание = сервер лёг).
# Ручной запуск: sudo -u vershov-commander /usr/local/bin/ar-monitor.sh; DRY=1 — без отправки, текст в stdout.
set -u
H=${H:-https://ar.vershov.com}
BASE=${AR_BASE:-/srv/ar}
REPO=${AR_REPO:-$BASE/repo}
STATE=${MON_STATE:-$BASE/.monitor-state}
LOGF=${MON_LOG:-$BASE/monitor.log}
REPEAT=$(( ${ALERT_REPEAT_MIN:-60} * 60 ))
NOW=$(date +%s)
P=()   # проблемы
add() { P+=("$1"); }

# 1) сайт и ассеты
HS=$REPO/scripts/deploy/http-smoke.sh
if [ -f "$HS" ]; then
  OUT=$(H="$H" RESOLVE="${AR_SMOKE_RESOLVE:-}" CUR="$BASE/current" bash "$HS" 2>&1); rc=$?
  [ "$rc" = 0 ] || add "сайт: http-smoke код $rc — $(printf '%s\n' "$OUT" | grep '✗' | head -4 | tr '\n' ' ')"
else
  c=$(curl -s -o /dev/null --max-time 20 -w '%{http_code}' "$H/mvp/"); [ "$c" = 200 ] || add "/mvp/ → $c"
fi
# 2) API
api=$(curl -s --max-time 10 "$H/api/progress/health" || true)
printf '%s' "$api" | grep -q '"ok":true' || add "API прогресса: ${api:-нет ответа}"
# 3) журнал сборок: новые ВНИМАНИЕ с прошлого раза
OFF=$(awk -F= '$1=="log_off"{print $2}' "$STATE" 2>/dev/null); OFF=${OFF:-0}
SIZE=$(stat -c %s "$BASE/update.log" 2>/dev/null || echo 0)
[ "$SIZE" -lt "$OFF" ] && OFF=0   # ротация
if [ "$SIZE" -gt "$OFF" ]; then
  W=$(tail -c +"$((OFF + 1))" "$BASE/update.log" | grep 'ВНИМАНИЕ' | tail -3 | cut -c1-220)
  [ -n "$W" ] && add "update.log: $W"
fi
# 4) диск
AV=$(df -Pk "$BASE" | awk 'NR==2{print $4}')
[ "${AV:-0}" -lt 2097152 ] && add "диск: свободно $(( ${AV:-0} / 1024 )) МБ (< 2 ГБ)"
# 5) сервисы
if command -v systemctl >/dev/null; then
  for u in caddy ar-progress ar-update.timer; do
    s=$(systemctl is-active "$u" 2>/dev/null); [ "$s" = active ] || add "сервис $u: ${s:-?}"
  done
  [ "$(systemctl is-failed ar-update.service 2>/dev/null)" = failed ] && add "ar-update.service: failed (см. update.log)"
fi
# 6) TLS
HOST=${H#https://}; HOST=${HOST%%/*}
if command -v openssl >/dev/null && [ "${H#https://}" != "$H" ]; then
  END=$(echo | timeout 15 openssl s_client -connect "$HOST:443" -servername "$HOST" 2>/dev/null | openssl x509 -noout -enddate 2>/dev/null | cut -d= -f2)
  if [ -n "$END" ]; then
    LEFT=$(( ($(date -d "$END" +%s) - NOW) / 86400 )); [ "$LEFT" -lt 14 ] && add "TLS $HOST: осталось $LEFT дн."
  else add "TLS $HOST: сертификат не прочитан"; fi
fi
# 7) HOLD забыли
if [ -f "$BASE/HOLD" ]; then
  AGE=$(( (NOW - $(stat -c %Y "$BASE/HOLD")) / 3600 ))
  [ "$AGE" -ge 24 ] && add "HOLD стоит $AGE ч ($(head -c 60 "$BASE/HOLD" | tr -d '\n')) — сайт не обновляется"
fi

# ── итог, дедупликация, отправка ──
MSG=$(printf '%s\n' "${P[@]}")
KEY=$(printf '%s' "$MSG" | sed 's/[0-9]\+ \(МБ\|дн\.\|ч\)//g' | md5sum | cut -c1-12)
LAST_KEY=$(awk -F= '$1=="key"{print $2}' "$STATE" 2>/dev/null)
LAST_AT=$(awk -F= '$1=="sent"{print $2}' "$STATE" 2>/dev/null); LAST_AT=${LAST_AT:-0}
send() {
  local text="[ar.vershov.com] $1"
  [ "${DRY:-0}" = 1 ] && { echo "DRY: $text"; return; }
  if [ -n "${TG_BOT_TOKEN:-}" ] && [ -n "${TG_CHAT_ID:-}" ]; then
    curl -s --max-time 15 -o /dev/null "https://api.telegram.org/bot$TG_BOT_TOKEN/sendMessage" --data-urlencode "chat_id=$TG_CHAT_ID" --data-urlencode "text=$text" || true
  fi
  [ -n "${MAIL_TO:-}" ] && command -v mail >/dev/null && printf '%s\n' "$text" | mail -s "ar.vershov.com: алерт" "$MAIL_TO" || true
  [ -n "${ALERT_CMD:-}" ] && printf '%s\n' "$text" | bash -c "$ALERT_CMD" || true
}
SENT=$LAST_AT
if [ ${#P[@]} -gt 0 ]; then
  if [ "$KEY" != "$LAST_KEY" ] || [ $((NOW - LAST_AT)) -ge "$REPEAT" ]; then send "ПРОБЛЕМА:
$MSG"; SENT=$NOW; fi
  echo "$(date -Is) ПРОБЛЕМА: $(printf '%s' "$MSG" | tr '\n' ';' | cut -c1-400)" >> "$LOGF"
else
  [ -n "$LAST_KEY" ] && [ "$LAST_KEY" != ok ] && send "всё снова хорошо"
  KEY=ok
  echo "$(date -Is) ok" >> "$LOGF"
fi
[ "${DRY:-0}" = 1 ] || printf 'key=%s\nsent=%s\nlog_off=%s\n' "$KEY" "$SENT" "$SIZE" > "$STATE"
# пульс: внешний сервис ждёт его каждые 5 мин; нет — сервер или таймер лёг
[ -n "${HEARTBEAT_URL:-}" ] && curl -s --max-time 10 -o /dev/null "$HEARTBEAT_URL$( [ ${#P[@]} -gt 0 ] && echo /fail)" || true
[ ${#P[@]} -eq 0 ]
