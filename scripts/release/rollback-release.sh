#!/usr/bin/env bash
# Откат пилота /mvp через git (OPS-02, docs/RUNBOOK.md): ветка release → прошлый выпущенный коммит.
#
#   npm run release:rollback                 — на предыдущий выпуск (тег pilot-* до текущего release)
#   npm run release:rollback -- <sha>        — на этот коммит (должен быть выпуском: тег pilot-*; иначе --any)
#   npm run release:rollback -- --list       — выпуски (теги pilot-*), что сейчас в release и на сервере
#   npm run release:rollback -- --dry        — показать план, без push
#   npm run release:rollback -- <sha> --any  — коммит, который не выпускался (только из истории main)
#
# Push — `--force-with-lease` ровно на текущую голову release (если кто-то успел выпустить — отказ). Без проверок:
# этот коммит уже проходил их при выпуске. Сервер (ar-update) берёт сборку из кэша release-dist/<sha> за 1 опрос
# (≤ 2 мин), если она там есть (видно в https://ar.vershov.com/ar-status.json → cache); нет — собирает 5–15 мин.
# Быстрее (секунды, нужен доступ vershov-commander на сервере): ar-rollback prev (server/ar-update/ar-rollback.sh).
# Вперёд после исправления — обычный npm run release:promote (release снова догоняет main).
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
H=${H:-https://ar.vershov.com}
DRY=0; ANY=0; LIST=0; TARGET=""
for a in "$@"; do
  case "$a" in
    --dry) DRY=1 ;; --any) ANY=1 ;; --list) LIST=1 ;;
    -h|--help) sed -n 2,15p "$0"; exit 0 ;;
    -*) echo "неизвестный флаг $a"; exit 2 ;;
    *) TARGET=$a ;;
  esac
done
RB=release
git fetch -q origin main "+refs/heads/$RB:refs/remotes/origin/$RB" --tags
CUR=$(git rev-parse -q --verify "refs/remotes/origin/$RB" || true)
[ -n "$CUR" ] || { echo "ветки release нет — откатывать нечего"; exit 1; }
CS=$(git rev-parse --short=7 "$CUR")
# выпуски: теги pilot-<UTC> (ставит promote-release.sh и этот скрипт), новые сверху
releases() { git for-each-ref --sort=-creatordate --format='%(objectname:short=7) %(refname:short) %(creatordate:iso8601)' 'refs/tags/pilot-*' | while read -r s t d; do echo "$(git rev-parse --short=7 "$t^{commit}") $t $d"; done; }
STATUS=$(curl -s --max-time 10 "$H/ar-status.json" || true)
echo "release сейчас: $CS   сервер: ${STATUS:-нет ответа}"
if [ "$LIST" = 1 ]; then echo "выпуски (pilot-*):"; releases | sed 's/^/  /'; exit 0; fi

if [ -z "$TARGET" ]; then
  SHA=$(releases | awk -v c="$CS" '$1 != c {print $1; exit}')
  [ -n "$SHA" ] || { echo "нет прошлого выпуска (тегов pilot-* кроме текущего) — укажите sha: npm run release:rollback -- <sha> --any"; exit 1; }
else
  SHA=$(git rev-parse --short=7 "$(git rev-parse --verify "$TARGET^{commit}")")
fi
FULL=$(git rev-parse "$SHA^{commit}")
[ "$SHA" = "$CS" ] && { echo "release уже на $SHA"; exit 0; }
git merge-base --is-ancestor "$FULL" origin/main || { echo "СТОП: $SHA не в истории main"; exit 1; }
if [ "$ANY" = 0 ] && ! releases | awk '{print $1}' | grep -qx "$SHA"; then
  echo "СТОП: $SHA не выпускался (нет тега pilot-*). Если уверены: --any"; exit 1
fi
echo "откат release: $CS → $SHA"
git log --oneline --no-decorate -1 "$FULL"
if printf '%s' "$STATUS" | grep -q "\"$SHA\""; then echo "сборка $SHA есть в кэше сервера — /mvp переключится за ≤ 2 мин"
else echo "ВНИМАНИЕ: сборки $SHA в кэше сервера не видно — ar-update будет собирать (5–15 мин)"; fi
printf '%s' "$STATUS" | grep -q '"hold":"mvp=' && echo "ВНИМАНИЕ: на сервере стоит HOLD — /mvp закреплён вручную, git-откат подействует после ar-rollback --release"
TAG="pilot-$(date -u +%Y%m%dT%H%M%S)"
if [ "$DRY" = 1 ]; then echo "--dry: git push --force-with-lease=refs/heads/$RB:$CUR origin $FULL:refs/heads/$RB; тег $TAG"; exit 0; fi
git push --force-with-lease="refs/heads/$RB:$CUR" origin "$FULL:refs/heads/$RB"
git tag -a "$TAG" -m "rollback $CS → $SHA" "$FULL" && git push -q origin "refs/tags/$TAG" || echo "тег $TAG не запушен (не страшно)"
echo "release → $SHA (откат). Проверка: bash scripts/deploy/release-check.sh release=$SHA"
