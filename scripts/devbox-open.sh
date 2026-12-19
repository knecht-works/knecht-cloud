#!/usr/bin/env bash
# Opens the dashboard of a devbox on the Mac, logged in: starts the ssh tunnel to
# its dev port (once) and logs in through /_test/login.
# Usage: npm run devbox <name>   (needs the Host knecht-dev-<name> in ~/.ssh/config)
set -euo pipefail

HOST="knecht-dev-${1:?usage: npm run devbox <name>}"
ENV_FILE='~/knecht-cloud/.env'
read -r PORT SECRET < <(ssh "$HOST" "echo \$(sed -n 's/^KNECHT_DEV_PORT=//p' $ENV_FILE) \$(sed -n 's/^KNECHT_TEST_AUTH=//p' $ENV_FILE)")
[ -n "$PORT" ] && [ -n "$SECRET" ] || { echo "KNECHT_DEV_PORT or KNECHT_TEST_AUTH missing in $HOST:$ENV_FILE"; exit 1; }

if ! nc -z localhost "$PORT" 2>/dev/null; then
  ssh -f -N -o ExitOnForwardFailure=yes -L "$PORT:localhost:$PORT" "$HOST"
fi

open "http://lvh.me:$PORT/_test/login?secret=$SECRET&redirect"
echo "dashboard: http://lvh.me:$PORT (tunnel stays open; close it with: pkill -f 'ssh -f -N .*$HOST')"
