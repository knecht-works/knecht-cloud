#!/bin/bash
# bases.sh <repo> [<folder to leave out>...]: on the host, as root. A base is made from one session, the next one skips the boot commands and
# serves the same page, and a changed setting makes them run again.
set -uo pipefail
here=$(dirname "$(readlink -f "$0")") repo=$1 failed=0
knecht=$(docker ps -q --filter label=com.docker.compose.service=knecht --filter label=com.docker.compose.project="${PROJECT:-boxes}")
node() { docker exec -i "$knecht" node "$@"; }
session() { node test/boxes/session.mjs "$repo" --no-ai "$@" </dev/null; }
call() { node --input-type=module -e "import { api, page } from '/app/test/boxes/client.mjs'; $1" </dev/null; }
id() { sed -n 's/.* session \([0-9]*\)$/\1/p' <<< "$1"; }
page() { call "const p = await page($1); console.log(p.status, p.body.replaceAll('$1.preview', 'N.preview').replace(/dev-[0-9a-f]{32}--|[?]v=[0-9]+/g, ''))"; }
say() { [ "$1" = 0 ] && echo "ok   $2" || { echo "FAIL $2"; failed=1; }; }

rm -f "/data/knecht/boxes/base-$(printf %s "$repo" | sha256sum | cut -c1-12)"*
first=$(session --boot-only); echo "$first"; a=$(id "$first")
"$here/../../boxes/host/make-base.sh" "$a" "${@:2}" || exit 1
call "await api('/api/sessions/$a', 'DELETE')"
second=$(session --keep); echo "$second"; b=$(id "$second")
[[ "$second" == *"commands skipped"* && "$second" != *FAIL* ]]; say $? "session $b skips the boot commands and works"
project="const { id } = (await api('/api/projects')).find(p => p.fullName === '$repo'); const { envVars } = await api('/api/projects/' + id); if (!envVars) throw new Error('no settings');"
call "$project await api('/api/projects/' + id, 'PATCH', { envVars: [...envVars, { key: 'BOX_TEST', value: '1' }] })"
third=$(session --keep); echo "$third"; c=$(id "$third")
[[ "$third" == *"commands ran"* && "$third" != *FAIL* ]]; say $? "session $c runs them after a changed setting"
skipped=$(page "$b") ran=$(page "$c")
[[ "$skipped" == "200 "* && "$skipped" = "$ran" ]]; say $? "both serve the same page"
call "$project await api('/api/projects/' + id, 'PATCH', { envVars: envVars.filter(v => v.key !== 'BOX_TEST') }); for (const s of [$b, $c]) await api('/api/sessions/' + s, 'DELETE')"
exit $failed
