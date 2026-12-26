#!/bin/bash
# endurance.sh <hours> <repo that stays> <repo>...: on the host, as root. One session stays in use, two more are
# created, stopped, archived, restored and deleted over and over. Results in /tmp/endurance.
set -u
hours=$1 stays=$2; shift 2
out=/tmp/endurance; mkdir -p $out; until=$(($(date +%s) + hours * 3600))
knecht=$(docker ps -q --filter label=com.docker.compose.service=knecht --filter label=com.docker.compose.project="${PROJECT:-boxes}")
session() { docker exec "$knecht" node test/boxes/session.mjs "$@" </dev/null; }

session "$stays" --hours="$hours" --life > $out/stays.log 2>&1 &
churn() { while [ "$(date +%s)" -lt $until ]; do for repo in "$@"; do session "$repo" --life; done; done; }
churn "$@" > $out/churn.log 2>&1 &
churn "${@:3}" "${@:1:2}" > $out/churn-2.log 2>&1 &
echo "time,free_mb,arc_mb,pool_used_bytes,disk_free_mb,boxes,state_files,knecht_mb,oom" > $out/host.csv
while [ "$(date +%s)" -lt $until ]; do
  echo "$(date +%FT%T),$(free -m | awk 'NR==2 {print $7}'),$(awk '$1 == "size" {print int($3 / 1048576)}' /proc/spl/kstat/zfs/arcstats),$(zfs list -Hpo used knecht),$(df -m / | awk 'NR==2 {print $4}'),$(incus list -f csv -c n status=running </dev/null | wc -l),$(ls /data/knecht/boxes | wc -l),$(docker stats --no-stream --format '{{.MemUsage}}' "$knecht" | cut -d/ -f1 | tr -d ' '),$(journalctl -k --since -5min | grep -c 'Killed process')" >> $out/host.csv
  sleep 300
done
wait; echo done >> $out/host.csv
