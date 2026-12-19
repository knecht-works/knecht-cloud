#!/usr/bin/env bash
# Connects the knecht-works/test-* repos to the running dev instance of a devbox and applies
# their project settings from scripts/test-projects.json (boot commands, dev server, env vars).
# Only these: the dev GitHub App also reaches client repos, which do not belong on a devbox.
# Then uploads their dumps from ~/.knecht-devbox/dumps/<repo>/ and connects the integrations
# from ~/.knecht-devbox/integrations.json, where they exist.
set -euo pipefail
cd "$(dirname "$0")/.."

PORT="$(sed -n 's/^KNECHT_DEV_PORT=//p' .env)"
BASE="http://lvh.me:${PORT:-3333}"
JAR="$(mktemp)"
trap 'rm -f "$JAR"' EXIT
# Credentials and database dumps of the test projects, outside the checkout so agents do not commit them.
DUMPS="$HOME/.knecht-devbox/dumps"
INTEGRATIONS="$HOME/.knecht-devbox/integrations.json"

curl -sSf -c "$JAR" -o /dev/null "$BASE/_test/login?secret=$(sed -n 's/^KNECHT_TEST_AUTH=//p' .env)"
curl -sSf -b "$JAR" "$BASE/api/github/repos" \
  | jq -c '.[] | select(.fullName | startswith("knecht-works/test-")) | {repoProvider, repoId, owner, name, fullName, defaultBranch, private}' \
  | while read -r repo; do
      name="$(jq -r .fullName <<<"$repo")"
      id="$(curl -s -b "$JAR" -H 'content-type: application/json' -H "origin: $BASE" -d "$repo" "$BASE/api/projects" | jq -r '.id // empty')"
      [ -n "$id" ] || { echo "$name: not connected"; continue; }
      status="connected"
      config="$(jq -c --arg name "$name" '.[$name] // empty' scripts/test-projects.json)"
      if [ -n "$config" ]; then
        code="$(curl -s -b "$JAR" -o /dev/null -w '%{http_code}' -X PATCH -H 'content-type: application/json' -H "origin: $BASE" -d "$config" "$BASE/api/projects/$id")"
        status="$status, settings $code"
      fi
      uploaded=""
      for dump in "$DUMPS/${name#*/}"/*; do
        [ -f "$dump" ] || continue
        code="$(curl -s -b "$JAR" -o /dev/null -w '%{http_code}' -H 'content-type: application/octet-stream' -H "origin: $BASE" --data-binary "@$dump" "$BASE/api/projects/$id/dump?name=$(basename "$dump")")"
        status="$status, dump $code"
        [ "$code" = 200 ] && uploaded=1
      done
      if [ -n "$uploaded" ]; then
        # An upload waits until its import is asked for, and that only once Knecht has read the dump.
        while [ "$(curl -s -b "$JAR" "$BASE/api/projects/$id/dump/upload" | jq -r .reading)" = true ]; do sleep 1; done
        code="$(curl -s -b "$JAR" -o /dev/null -w '%{http_code}' -H 'content-type: application/json' -H "origin: $BASE" -d '{"tables":[]}' "$BASE/api/projects/$id/dump/import")"
        status="$status, import $code"
      fi
      echo "$name: $status"
    done

[ -s "$INTEGRATIONS" ] || exit 0
jq -r 'keys[]' "$INTEGRATIONS" | while read -r integration; do
  code="$(jq -c --arg i "$integration" '.[$i]' "$INTEGRATIONS" \
    | curl -s -b "$JAR" -o /dev/null -w '%{http_code}' -H 'content-type: application/json' -H "origin: $BASE" -d @- "$BASE/api/integrations/$integration/connection")"
  echo "integration $integration: $code"
done
