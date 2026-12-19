#!/usr/bin/env bash
# Puts the dev instance of a devbox on another branch. The database stays: the server runs the
# migrations of the branch when it starts. --reset starts over with a fresh database and the test projects.
# Usage: scripts/switch-branch.sh [--reset] <branch> [base]
# A branch that exists neither here nor on origin starts from base (default origin/main).
set -euo pipefail
cd "$(dirname "$0")/.."

RESET=0
[ "${1:-}" = --reset ] && { RESET=1; shift; }
BRANCH="${1:?usage: scripts/switch-branch.sh [--reset] <branch> [base]}"
BASE="${2:-origin/main}"
PORT="$(sed -n 's/^KNECHT_DEV_PORT=//p' .env)"
PORT="${PORT:-3333}"

[ -z "$(git status --porcelain)" ] || { echo "Uncommitted changes: commit or discard them first"; exit 1; }

git fetch -q origin
if git show-ref -q --verify "refs/heads/$BRANCH"; then
  git switch -q "$BRANCH"
elif git show-ref -q --verify "refs/remotes/origin/$BRANCH"; then
  git switch -q --track "origin/$BRANCH"
else
  git switch -q -c "$BRANCH" "$BASE"
fi

wait_for_server() {
  for _ in $(seq 1 150); do
    code="$(curl -s -o /dev/null -w '%{http_code}' "http://localhost:$PORT" || true)"
    [ "$code" != 000 ] && [ "$code" -lt 500 ] && return
    sleep 2
  done
  echo "dev server not up after 5 min: scripts/dev-compose.sh logs knecht"
  exit 1
}

# db:reset only empties the database: new sessions would get the old ids and reuse their checkouts
# and ddev environments. Disconnecting a project removes them.
disconnect_projects() {
  local base="http://lvh.me:$PORT" jar
  jar="$(mktemp)"
  curl -sSf -c "$jar" -o /dev/null "$base/_test/login?secret=$(sed -n 's/^KNECHT_TEST_AUTH=//p' .env)"
  for id in $(curl -sSf -b "$jar" "$base/api/projects" | jq -r '.[].id'); do
    curl -sSf -o /dev/null -b "$jar" -X DELETE -H "origin: $base" "$base/api/projects/$id"
  done
  rm -f "$jar"
  for _ in $(seq 1 90); do
    [ -z "$(ls -A /data/knecht/projects)" ] && return
    sleep 2
  done
  echo "old checkouts are still in /data/knecht/projects, new sessions may reuse them"
}

bash scripts/dev-compose.sh up -d --build
bash scripts/dev-compose.sh restart knecht
# The container runs npm ci first when the lockfile changed.
wait_for_server

if [ "$RESET" = 1 ]; then
  disconnect_projects
  bash scripts/dev-compose.sh exec -T knecht npm run db:reset
  bash scripts/dev-compose.sh restart knecht
  wait_for_server
  bash scripts/seed-test-projects.sh
else
  # Migrations only run forward: a database with migrations this branch does not know needs --reset.
  applied="$(bash scripts/dev-compose.sh exec -T knecht node -e 'console.log(new (require("better-sqlite3"))(process.env.KNECHT_DB_PATH, { readonly: true }).prepare("select count(*) n from __drizzle_migrations").get().n)')"
  known="$(jq '.entries | length' server/db/migrations/meta/_journal.json)"
  [ "$applied" -le "$known" ] || echo "The database has $((applied - known)) migration(s) of another branch: run again with --reset if the dashboard breaks"
fi

echo "on $BRANCH: http://lvh.me:$PORT"
