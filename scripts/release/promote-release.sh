#!/usr/bin/env bash
# Выпуск пилота (docs/RELEASE.md): fast-forward ветки release до проверенного коммита main → ar-update публикует /mvp.
#
#   npm run release:promote                      — последний origin/main: полные проверки → push release
#   npm run release:promote -- <коммит>          — конкретный коммит из истории main
#   npm run release:promote -- --dry             — только проверки и план, без push
#   npm run release:promote -- --skip-checks     — без проверок (только если этот коммит уже проверен — сказать продакту)
#
# Проверки — в отдельном git worktree на этом коммите (локальные правки не влияют), node_modules — симлинком на
# корневой: tsc → полный vitest последовательно → npm run build → дымовой тест сборки /mvp (release-smoke) →
# npm run e2e:pilot. Любая красная — стоп, без push. После push — тег pilot-<UTC> (по нему release:rollback находит
# прошлые выпуски) с хэшем кода /mvp: сервер собирает тот же коммит сам, release-check.sh code=<хэш> сверяет, что на
# сайте тот же код (index.html + assets/), что проверили здесь (OPS-05).
# Push — обычный (без --force): release может только догонять main. Release ушёл вбок (hotfix прямо в release) —
# скрипт откажет: сначала влить этот коммит в main.
# Запускать на машине разработчика / в песочнице Claude (нужен push в GitHub). На сервере не запускается: в
# scripts/deploy/ его нет — ar-auto его не выполнит.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
DRY=0; SKIP=0; TARGET=""; CODE=""
for a in "$@"; do
  case "$a" in
    --dry) DRY=1 ;;
    --skip-checks) SKIP=1 ;;
    -h|--help) sed -n 2,14p "$0"; exit 0 ;;
    -*) echo "неизвестный флаг $a"; exit 2 ;;
    *) TARGET=$a ;;
  esac
done
RB=release
git fetch -q origin main
git fetch -q origin "+refs/heads/$RB:refs/remotes/origin/$RB" 2>/dev/null || true
SHA=$(git rev-parse --verify "${TARGET:-origin/main}^{commit}")
SHORT=$(git rev-parse --short=7 "$SHA")
git merge-base --is-ancestor "$SHA" origin/main || { echo "СТОП: $SHORT не в истории origin/main — выпускать можно только коммиты main"; exit 1; }
if git rev-parse -q --verify "refs/remotes/origin/$RB" >/dev/null; then
  CUR=$(git rev-parse "refs/remotes/origin/$RB")
  if [ "$CUR" = "$SHA" ]; then echo "release уже на $SHORT — выпускать нечего"; exit 0; fi
  git merge-base --is-ancestor "$CUR" "$SHA" || { echo "СТОП: release ($(git rev-parse --short=7 "$CUR")) не предок $SHORT — fast-forward невозможен (hotfix в release? влейте его в main)"; exit 1; }
  echo "release: $(git rev-parse --short=7 "$CUR") → $SHORT ($(git rev-list --count "$CUR..$SHA") коммитов)"
  git log --oneline --no-decorate "$CUR..$SHA" | head -40
else
  echo "ветки release ещё нет — создаю на $SHORT"
fi

if [ "$SKIP" = 0 ]; then
  WT=$(mktemp -d "${TMPDIR:-/tmp}/ar-release-XXXX")
  cleanup() { git worktree remove --force "$WT" >/dev/null 2>&1 || rm -rf "$WT"; git worktree prune; }
  trap cleanup EXIT
  git worktree add -q --detach "$WT" "$SHA"
  [ -d node_modules ] && ln -s "$(pwd)/node_modules" "$WT/node_modules"
  (
    cd "$WT"
    echo "=== tsc ===" && npx tsc --noEmit
    echo "=== vitest (последовательно) ===" && npx vitest run --no-file-parallelism
    echo "=== build ===" && npm run build
    echo "=== release-smoke ===" && node scripts/build/release-smoke.mjs --dist dist --sha "$SHORT" && node scripts/build/release-smoke.mjs --dist dist --json > "$WT.smoke.json"
    echo "=== e2e:pilot ===" && npm run e2e:pilot
  ) || { echo "СТОП: проверки красные — release не трогаю"; exit 1; }
  CODE=$(node -e 'try{console.log(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).info.code||"")}catch{console.log("")}' "$WT.smoke.json" 2>/dev/null || true)
  rm -f "$WT.smoke.json"
  echo "проверки зелёные на $SHORT"
fi

if [ "$DRY" = 1 ]; then echo "--dry: push не делаю (git push origin $SHA:refs/heads/$RB)"; exit 0; fi
git push origin "$SHA:refs/heads/$RB"
TAG="pilot-$(date -u +%Y%m%dT%H%M%S)"
git tag -a "$TAG" -m "pilot $SHORT${CODE:+ code=$CODE}" "$SHA" && git push -q origin "refs/tags/$TAG" || echo "тег $TAG не запушен — release:rollback его не увидит"
echo "release → $SHORT (тег $TAG). Через 2–15 мин /mvp соберётся из release (первая сборка нового коммита — дольше)."
echo "Проверка: bash scripts/deploy/release-check.sh release=$SHORT${CODE:+ code=${CODE:0:16}}"
echo "  (или задачей ar-auto: node scripts/automation/enqueue.mjs script scripts/deploy/release-check.sh -- release=$SHORT)"
