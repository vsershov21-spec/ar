#!/usr/bin/env bash
# Проверка сайта по HTTP сразу после переключения релиза (OPS-05, server/ar-update/ar-update.sh) и для мониторинга.
# Только чтение, секретов не читает. Можно с любого компьютера:
#   H=https://ar.vershov.com bash scripts/deploy/http-smoke.sh
# Переменные: H — адрес сайта; RESOLVE=ar.vershov.com:443:127.0.0.1 — ходить на этот же сервер мимо DNS;
#   WANT_MAIN / WANT_MVP — ожидаемые коммиты в метке ar-build корня и /mvp; CUR — папка релиза на диске (тогда
#   проверяются и файлы, которые в ней точно есть: wasm, озвучка, Vosk, сжатая модель).
# Код выхода — битовая маска: 1 — корень или /lab не в порядке, 2 — /mvp не в порядке (0 — всё хорошо).
set -u
H=${H:-https://ar.vershov.com}
CUR=${CUR:-}
C=(curl -s --max-time 25 -H 'Cache-Control: no-cache')
[ -n "${RESOLVE:-}" ] && C+=(--resolve "$RESOLVE")
rootbad=0; mvpbad=0
head_of() { "${C[@]}" -o /dev/null -w '%{http_code} %{content_type} %{size_download}' "$@"; }
hdr() { "${C[@]}" -I "$1" | tr -d '\r'; }
check() { # url  ожидаемый-тип(regexp)  мин-байт  метка  → 0/1
  local r code type
  r=$(head_of "$1"); code=${r%% *}; type=$(printf '%s' "$r" | cut -d' ' -f2)
  if [ "$code" != 200 ] || ! printf '%s' "$type" | grep -Eqi "$2"; then echo "  ✗ $4: $code ${type:-—} $1"; return 1; fi
  echo "  ✓ $4: $code $type"
}
mark() { "${C[@]}" "$H$1" | grep -o '<meta name="ar-build" content="[^"]*"' | head -1 | sed 's/.*content="//; s/"$//'; }

echo "--- http-smoke $H ---"
M_ROOT=$(mark /); M_LAB=$(mark /lab/); M_MVP=$(mark /mvp/)
echo "ar-build: / «$M_ROOT»  /lab/ «$M_LAB»  /mvp/ «$M_MVP»"
case "$M_ROOT" in *" mvp") ;; *) echo "  ✗ корень без метки mvp"; rootbad=1 ;; esac
case "$M_LAB" in *" lab") ;; *) echo "  ✗ /lab без метки lab"; rootbad=1 ;; esac
[ -n "${WANT_MAIN:-}" ] && case "$M_ROOT" in "$WANT_MAIN"*) ;; *) echo "  ✗ корень не из main $WANT_MAIN"; rootbad=1 ;; esac
case "$M_MVP" in *" pilot") ;; *) echo "  ✗ /mvp без метки pilot"; mvpbad=1 ;; esac
[ -n "${WANT_MVP:-}" ] && case "$M_MVP" in "$WANT_MVP"*) ;; *) echo "  ✗ /mvp не из release $WANT_MVP"; mvpbad=1 ;; esac

for p in / /lab/ /mvp/; do check "$H$p" 'text/html' 0 "страница $p" || { [ "$p" = /mvp/ ] && mvpbad=1 || rootbad=1; }; done
JS=$("${C[@]}" "$H/mvp/" | grep -o '/mvp/assets/main-[^"]*\.js' | head -1)
if [ -n "$JS" ]; then check "$H$JS" 'javascript' 1000 "main.js /mvp" || mvpbad=1; else echo "  ✗ в /mvp/ нет main-*.js"; mvpbad=1; fi
LJS=$("${C[@]}" "$H/lab/" | grep -o '/lab/assets/main-[^"]*\.js' | head -1)
if [ -n "$LJS" ]; then check "$H$LJS" 'javascript' 1000 "main.js /lab" || rootbad=1; else echo "  ✗ в /lab/ нет main-*.js"; rootbad=1; fi

if [ -n "$CUR" ] && [ -d "$CUR/mvp" ]; then
  W=$(cd "$CUR/mvp" && ls assets/*.wasm 2>/dev/null | head -1)
  [ -n "$W" ] && { check "$H/mvp/$W" 'application/wasm' 1000 "wasm /mvp" || mvpbad=1; }
  G=$(cd "$CUR/mvp" && ls models/v2/opt/*.glb models/opt/*.glb 2>/dev/null | head -1)
  [ -n "$G" ] && { check "$H/mvp/$G" 'gltf|octet-stream' 1000 "модель /mvp" || mvpbad=1; }
  [ -f "$CUR/mvp/voice/el/manifest.json" ] && { check "$H/mvp/voice/el/manifest.json" 'json' 10 "озвучка /mvp" || mvpbad=1; }
  [ -f "$CUR/mvp/ar-release.json" ] && { check "$H/mvp/ar-release.json" 'json' 10 "ar-release.json" || mvpbad=1; }
  if [ -f "$CUR/mvp/models/vosk-ru-small-0.22/model.tar.gz" ]; then
    V=$(hdr "$H/mvp/models/vosk-ru-small-0.22/model.tar.gz")
    VC=$(printf '%s' "$V" | awk 'NR==1{print $2}'); VL=$(printf '%s' "$V" | awk -F': ' 'tolower($1)=="content-length"{print $2}')
    VT=$(printf '%s' "$V" | awk -F': ' 'tolower($1)=="content-type"{print $2}')
    if [ "$VC" = 200 ] && [ "${VL:-0}" -ge 41943040 ] && ! printf '%s' "$VT" | grep -qi html; then echo "  ✓ Vosk /mvp: $VC ${VT:-?} $((VL / 1048576)) МБ"
    else echo "  ✗ Vosk /mvp: ${VC:-?} ${VT:-?} ${VL:-0} байт"; mvpbad=1; fi
  fi
  # нет файла → 404, а не HTML (статика терминальная, caddy-static.sh)
  NOPE=$(head_of "$H/mvp/assets/nope-00000000.js"); case "$NOPE" in 404*) ;; *) echo "  ✗ /mvp/assets/nope → $NOPE (ждём 404)"; mvpbad=1 ;; esac
fi
rc=$((rootbad + 2 * mvpbad))
[ "$rc" = 0 ] && echo "http-smoke: OK" || echo "http-smoke: ПЛОХО (корень/lab: $rootbad, /mvp: $mvpbad)"
exit "$rc"
