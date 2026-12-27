#!/bin/bash
# make-base.sh <session> [<folder>...]: the project's base from a session that ran its boot commands and nothing else.
# Name the folders the app fills again by itself, for Craft storage/runtime and storage/logs: they hold the session's URL.
# Delete the session afterwards.
set -euo pipefail
STATE=/data/knecht/boxes PROJECTS=${KNECHT_PROJECTS:-/data/knecht/projects}
n=$1 box=kn-$1 key=$(cat "$STATE/$1.key"); base=kb-$key
[ -f "$STATE/$n.boot" ] || { echo "session $n did not run its boot commands to the end"; exit 1; }
{ read -r fingerprint; read -r db || true; } < "$STATE/$n.boot"
incus() { command incus "$@" </dev/null; }
in_box() { incus exec "$box" -T --user 1000 --group 1000 --cwd "$PROJECTS/run-$n" --env HOME=/home/dev --env USER=dev -- bash -c "$1"; }

echo "== files"
in_box 'set -e; rm -rf ~/base; mkdir -p ~/base/tree; git ls-files -d > ~/base/deleted
  for f in * .[!.]*; do case "$f" in .git|.ddev|.knecht) ;; *) [ ! -e "$f" ] || cp -a --reflink=auto "$f" ~/base/tree/ ;; esac; done'
for folder in "${@:2}"; do in_box "rm -rf -- ~/base/tree/$(printf %q "$folder")"; done

# A base with one session's address in it would send every later session to that one.
echo "== what the boot commands left of session $n"
mine="(^|[^0-9])$n\.preview\.|knecht-run-$n([^0-9]|\$)"
why=$(in_box "cd ~/base/tree; { grep -rlEa --exclude-dir=node_modules '$mine' . || true; find . -name '*.gz' -not -path '*/node_modules/*' -exec zgrep -lEa '$mine' {} + || true; } | head -5")
if in_box "docker inspect ddev-knecht-run-$n-db" >/dev/null 2>&1; then
  if [ -z "$db" ]; then why="$why database without a project dump"
  elif ! in_box "set -o pipefail; ddev export-db --gzip=false 2>/dev/null > ~/base/dump.sql && ! grep -qEa '$mine' ~/base/dump.sql"; then why="$why database"; fi
  in_box 'rm -f ~/base/dump.sql'
fi
extra=$(in_box "docker volume ls -q --filter label=com.docker.compose.project=ddev-knecht-run-$n" | grep -vE "^(ddev-)?knecht-run-$n-(mariadb|mysql|postgres|snapshots|db-cache|web-cache)$|ddev-config$" || true)
[ -z "$extra" ] || why="$why volumes $extra"
why=$(tr '\n' ' ' <<< "$why" | sed 's/^ *$//')

echo "== database"
in_box 'ddev stop' >/dev/null 2>&1
if [ -n "$db" ]; then
  web=$(cat "$STATE/webimage"); run="docker run --rm -i -u 0"
  mine_db=$(in_box 'docker volume ls -q' | grep -E "^knecht-run-$n-(mariadb|mysql|postgres)$")
  in_box "docker volume rm -f db-booted-$db db-imported-$db >/dev/null; $run -v $mine_db:/from:ro -v db-booted-$db:/to --entrypoint cp $web -a --reflink=auto /from/. /to/"
  docker run --rm -u 0 -v "$db:/from:ro" --entrypoint tar "$web" -C /from -cf - . |
    command incus exec "$box" -T -- $run -v "db-imported-$db:/to" --entrypoint tar "$web" -C /to -xf -
fi

echo "== base"
incus stop "$box"
incus delete -f "$base-new" 2>/dev/null || true
incus copy "$box" "$base-new" --instance-only
for d in checkout tools bridge eth0 root; do incus config device remove "$base-new" $d >/dev/null; done
rm -f "$STATE/base-$key" "$STATE/base-$key.fingerprint"
incus delete "$base" 2>/dev/null || true
incus rename "$base-new" "$base"
touch "$STATE/base-$key"
if [ -z "$why" ]; then echo "$fingerprint" > "$STATE/base-$key.fingerprint"; echo "$base is ready: matching sessions skip the boot commands"
else echo "$base is ready with packages and database, the boot commands still run, because of: $why"; fi
chmod 644 "$STATE"/base-"$key"*
incus start "$box"
