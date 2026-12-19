#!/usr/bin/env bash
# Puts the app code of the checkout the dev server serves into the state of the base (before) or
# back to HEAD (after), and waits until the server answers again. Only the working tree changes:
# HEAD and the index stay. Dependencies and migrations are never swapped, they cannot go back.
# Usage: swap.sh before <base-ref> <app-url> | swap.sh after <base-ref> <app-url>
set -euo pipefail

MODE="${1:?usage: swap.sh before|after <base-ref> <app-url>}"
BASE="${2:?base ref missing}"
URL="${3:?app url missing}"
cd "$(git rev-parse --show-toplevel)"

MB="$(git merge-base "$BASE" HEAD)"
PATHS=(app shared server public nuxt.config.ts)
FILES=()
while IFS= read -r f; do FILES+=("$f"); done < <(git diff --name-only --no-renames "$MB" HEAD -- "${PATHS[@]}" ':!server/db/migrations')
[ "${#FILES[@]}" -gt 0 ] || { echo "no app files differ from $BASE"; exit 0; }

in_rev() { git cat-file -e "$1:$2" 2>/dev/null; }

case "$MODE" in
  before)
    [ -z "$(git status --porcelain -- "${PATHS[@]}")" ] || { echo "app files have uncommitted changes, refusing to swap"; exit 1; }
    for f in "${FILES[@]}"; do
      if in_rev "$MB" "$f"; then git restore --source="$MB" --worktree -- "$f"; else rm -f "$f"; fi
    done
    ;;
  after)
    for f in "${FILES[@]}"; do
      if in_rev HEAD "$f"; then git restore --source=HEAD --worktree -- "$f"; else rm -f "$f"; fi
    done
    ;;
  *) echo "mode must be before or after"; exit 2 ;;
esac

# The dev server needs a moment to notice the files before it starts rebuilding.
sleep 4
ok=0
for _ in $(seq 1 90); do
  code="$(curl -s -o /dev/null -w '%{http_code}' "$URL/api/_setup/status" || true)"
  if [ "$code" = 200 ]; then ok=$((ok + 1)); [ "$ok" -ge 2 ] && break; else ok=0; fi
  sleep 2
done
[ "$ok" -ge 2 ] || { echo "server at $URL not back after the swap (last HTTP $code)"; exit 1; }
echo "swapped to $MODE (${#FILES[@]} files)"
