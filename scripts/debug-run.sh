#!/usr/bin/env bash
# What a dev run actually did: its rows in the live VM database (the .data/ on
# the Mac is stale), the step logs, its containers and the opencode session.
#   bash scripts/debug-run.sh <runId> [stepId]
set -euo pipefail
run="${1:?usage: debug-run.sh <runId> [stepId]}"
vm() { limactl shell knecht-dev -- bash -c "$1"; }
q() { vm "sqlite3 ${2:-} \"\$HOME/.knecht-dev/.data/knecht.db\" \"$1\""; }

q "SELECT id, session_id, status, branch, datetime(started_at,'unixepoch') started, substr(failure_diagnosis,1,80) diagnosis FROM runs WHERE id=$run;" '-header -column'
session=$(q "SELECT session_id FROM runs WHERE id=$run;")
echo; q "SELECT id, step_id, type, origin, status, substr(error,1,100) error, log_start FROM run_steps WHERE run_id=$run ORDER BY id;" '-header -column'
echo; q "SELECT id, status, origin, substr(prompt,1,60) prompt, substr(error,1,80) error FROM followups WHERE run_id=$run;" '-header -column'
if [[ -n "${2:-}" ]]; then
  echo; echo "Log of step $2 (a log that is only the '> build' banner means the agent did nothing):"
  q "SELECT substr(r.log, s.log_start + 1, coalesce((SELECT min(n.log_start) FROM run_steps n WHERE n.run_id = s.run_id AND n.log_start > s.log_start), length(r.log)) - s.log_start) FROM run_steps s JOIN runs r ON r.id = s.run_id WHERE s.id=$2;"
fi

echo; echo "Last applied migration vs last journal entry (an entry whose 'when' is older than the applied one is silently skipped):"
q "SELECT created_at FROM __drizzle_migrations ORDER BY created_at DESC LIMIT 1;"
node -e "const j=require('./server/db/migrations/meta/_journal.json').entries.at(-1); console.log(j.tag, j.when)"

echo; echo "Containers of session $session (ddev project knecht-run-$session; exec as uid 1000 into the -web one):"
vm "docker ps -a --filter name=knecht-run-$session- --format '{{.Names}}\t{{.Status}}'"

oc="/data/knecht/projects/run-$session/.knecht/data/opencode"
echo; echo "opencode log ($oc/log, 'created id=ses_' means a new session, so --continue had nothing to continue):"
vm "tail -n 15 $oc/log/opencode.log 2>/dev/null || echo '(none)'"
echo; echo "Assistant turns with zero output tokens (the provider sent an empty stream, the step still counts as success):"
vm "sqlite3 $oc/opencode.db \"SELECT id FROM message WHERE json_extract(data,'\\\$.role')='assistant' AND json_extract(data,'\\\$.tokens.output')=0;\" 2>/dev/null || true"
