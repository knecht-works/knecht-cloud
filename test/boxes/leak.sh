#!/bin/bash
# leak.sh <boxes>: on the host, as root. Starts and deletes empty boxes, four at a time, and prints after every tenth of
# them what the kernel kept. A day of real use is about 50 boxes.
set -u
total=${1:-1000} step=$((${1:-1000} / 10)); incus() { command incus "$@" </dev/null >/dev/null 2>&1; }
kernel_kb() {
  sync; echo 3 > /proc/sys/vm/drop_caches; sleep 3
  echo $(($(awk '/SUnreclaim/ {print $2}' /proc/meminfo) - $(awk '$1 == "size" {print int($3 / 1024)}' /proc/spl/kstat/zfs/arcstats)))
}
cycle() {
  incus copy knecht-template "leak-$1" --instance-only && incus start "leak-$1" || echo "FAIL box $1 did not start"
  local i; for i in $(seq 100); do incus exec "leak-$1" -- docker info && break; [ "$i" -lt 100 ] || echo "FAIL box $1 has no docker"; sleep 0.3; done
  incus delete -f "leak-$1" || echo "FAIL box $1 is not deleted"
}
start=$(kernel_kb); echo "start $start KB"
for done in $(seq "$step" "$step" "$total"); do
  for lane in 0 1 2 3; do (for ((n = done - step + lane; n < done; n += 4)); do cycle "$n"; done) & done; wait
  now=$(kernel_kb); echo "$done boxes: $now KB, $(((now - start) / done)) KB per box, zombies $(ps -eo stat | grep -c '^Z'), left over $(command incus list -c n -f csv </dev/null | grep -c '^leak-')"
done
