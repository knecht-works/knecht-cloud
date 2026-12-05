#!/usr/bin/env bash
# Seeds a real dashboard session through the dev-only /_test/login route and
# writes its cookie to a curl jar. Never prints the secrets from .env.
#   bash scripts/dev-login.sh [jar]   then   curl -b <jar> "http://$HOST/api/projects"
set -euo pipefail
jar="${1:-${TMPDIR:-/tmp}/knecht-jar.txt}"
set -a; . ./.env 2>/dev/null; set +a
host="${KNECHT_BASE_DOMAIN:-localhost}:3333"
code=$(curl -s -o "$jar.body" -w '%{http_code}' -c "$jar" "http://$host/_test/login?secret=${KNECHT_TEST_AUTH:-}" || echo 000)
case "$code" in
  200) echo "HOST=$host JAR=$jar $(cat "$jar.body")" ;;
  401) echo "401: KNECHT_TEST_AUTH in .env does not match the running server" >&2; exit 1 ;;
  404) echo "404: dev login disabled (KNECHT_TEST_AUTH unset) or a production build" >&2; exit 1 ;;
  000) echo "No server on $host: start it with npm run dev:vm" >&2; exit 1 ;;
  *) echo "$code: $(cat "$jar.body")" >&2; exit 1 ;;
esac
