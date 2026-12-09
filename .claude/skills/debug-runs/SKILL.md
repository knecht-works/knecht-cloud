---
name: debug-runs
description: Inspect what actually happened during a Knecht run or follow-up in dev. Use whenever a run/step/follow-up behaved unexpectedly (wrong result, "success" but nothing happened, SQLITE_ERROR, agent did nothing) and you need to read the live dev DB, step logs, the run's ddev containers, or the opencode session state.
---

# Debug a Knecht run (dev)

Dev runs inside the Lima VM `knecht-dev`. Everything below is one layer deeper
than the repo, so go straight to the right layer instead of rediscovering it.

## Layer 1: the live dev database (NOT the repo's .data/)

The repo's `.data/knecht.db` on the Mac is stale. The live dev DB is VM-local:
`~/.knecht-dev/.data/knecht.db`, the `KNECHT_DATA_DIR` that
`scripts/dev-compose.sh` mounts into the dev container.

```bash
limactl shell knecht-dev -- bash -c 'sqlite3 "$HOME/.knecht-dev/.data/knecht.db" "<SQL>"'
```

Gotcha: quote the path via `$HOME` inside `bash -c`. A literal `~/...` after
`limactl shell --` gets expanded by the LOCAL zsh to `/Users/...` and fails.

Useful queries:
- Run overview: `SELECT id, status, branch, env_state FROM runs WHERE id=<id>;`
- Steps + logs: `SELECT id, step_id, type, origin, status, error FROM run_steps WHERE run_id=<id> ORDER BY id;`
  then `SELECT log FROM run_steps WHERE id=<stepId>;` (per-step log, capped 256K).
  `origin` is `workflow` or `followup`.
- Follow-ups: `SELECT * FROM followups WHERE run_id=<id>;`
- Applied migrations: `SELECT created_at FROM __drizzle_migrations ORDER BY created_at DESC LIMIT 3;`
  Compare against `when` in `server/db/migrations/meta/_journal.json`. Drizzle
  only applies entries with `when` GREATER than the last applied `created_at`,
  so a renumbered/rebased migration with an old timestamp is SILENTLY SKIPPED
  (symptom: runtime SQLITE_ERROR "no such table/column"). Fix: bump its `when`.

Timestamps are unix seconds: `datetime(started_at, 'unixepoch')`.

## Layer 2: the run's environment (a ddev project on the host daemon)

Since the DooD rebuild there is NO per-run sandbox container and no inner
Docker. Each run is a ddev project named `knecht-run-<runId>` directly on the
VM's docker daemon: containers `ddev-knecht-run-<id>-web` and
`ddev-knecht-run-<id>-db` (no router, no ssh-agent; they are omitted
globally). Project-facing exec targets the web container as uid 1000; ddev
CLI commands run in the dev container (`knecht` service) with the worktree as
cwd, never with a ddev on the VM itself.

```bash
limactl shell knecht-dev -- docker ps
limactl shell knecht-dev -- docker exec -u 1000 ddev-knecht-run-<id>-web bash -c '<cmd>'
limactl shell knecht-dev -- bash scripts/dev-compose.sh exec -w /data/knecht/projects/run-<id> knecht ddev describe
```

The checkout is mounted at `/var/www/html` in the web container and lives
host-side at `/data/knecht/projects/run-<id>`, so most inspection works on
the host path directly. The ai step's prompt files are
`/tmp/knecht-ai-<runId>-<timestamp>.txt` inside the web container; structured
output goes to `/tmp/knecht-ai-out-<runId>.json`. Both die with the container
on `ddev stop`.

The preview proxy targets the web container's IP on the run's own network
`ddev-knecht-run-<id>_default` with the project's real hostname in the Host
header (the web nginx is a catch-all vhost). Runs share no network, so one
run cannot reach another. Inside the web container Knecht itself is
`knecht-bridge` (a network alias, or an /etc/hosts entry when Knecht runs as
a host process like here in the VM).

## Layer 3: what the agent (opencode) actually did

opencode state lives ON THE WORKTREE (it survives `ddev stop`): the exec seam
sets `XDG_CONFIG_HOME=/var/www/html/.knecht` and
`XDG_DATA_HOME=/var/www/html/.knecht/data`, so host-side:

- Config the run used: `/data/knecht/projects/run-<id>/.knecht/opencode/`
  (AGENTS.md, opencode.json, workflow.md = the step's system prompt).
- Session state: `/data/knecht/projects/run-<id>/.knecht/data/opencode/`:
  - `log/opencode.log`: logfmt, one line per event (`message="mcp connected"`,
    `message="mcp connect failed"`, `level=ERROR ... cause=...`). Provider
    errors such as a bad key show up here as `level=ERROR`.
  - `shell/`: the full output of shell calls whose output was cut off in the
    transcript.
  - `opencode.db` (sqlite, opencode 2.x schema; the files are owned by the
    container user, so read them with `sudo` on the VM):

```bash
limactl shell knecht-dev -- sudo sqlite3 -json /data/knecht/projects/run-<id>/.knecht/data/opencode/opencode.db \
  "SELECT seq, type, data FROM session_message WHERE session_id='<ses_...>' ORDER BY seq;"
```

`session_v2` holds the sessions (compare its `id` with `sessions.agent_session_id`
in Knecht's DB: a different id means the resume failed and a new session
started). `session_message.type` is `user`, `assistant`, `system` or `idle`;
an assistant row's `data` has `model`, `tokens`, `cost`, `finish` and `error`.
`session_part` has the tool calls and text per message (`data.state` holds a
tool's `input` and `content`). An MCP call shows as one `execute` tool whose
input is JavaScript calling `tools["<server>"].<tool>(...)`.
A 1.x store (tables `message`/`part`) is migrated on the first 2.x start;
`SELECT value FROM kv WHERE key='migration.v1-v2'` says how far it got.

## Reading step logs

A step whose log is only the banner (`> build · claude-opus-4-8`) with no
response text did nothing, whatever its status says. Compare with a known-good
ai step log, which continues with the agent's prose.
