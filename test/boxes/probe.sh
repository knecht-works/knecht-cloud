#!/bin/bash
# probe.sh <session A> <session B>: on the host, as root, with both boxes running. Tries every way out of A, then the limits.
set -uo pipefail
here=$(dirname "$(readlink -f "$0")") a=$1 b=$2 port=${PORT:-3333}
incus() { command incus "$@" </dev/null; }
in_a() { incus exec "kn-$a" -- bash -c "$1"; }
say() { [ "$1" = 0 ] && echo "ok   $2" || { echo "FAIL $2"; failed=1; }; }
slot() { cat "/data/knecht/boxes/$1.slot"; }
failed=0 bip=10.77.0.$((100 + $(slot "$b")))

curl -s -m5 -o /dev/null "http://$bip:2375/_ping"; say $? "the host reaches B (control)"
out=$(incus file push "$here/network.py" "kn-$a/root/network.py" &&
  incus exec "kn-$a" -- python3 /root/network.py "$(slot "$a")" "$(slot "$b")" "$port" "$(cat /sys/class/net/incusbr0/address)" \
    $(ip -br addr show scope global | awk '{for (i = 3; i <= NF; i++) print $i}' | cut -d/ -f1 | grep -v : | sort -u) \
    $(ip -6 -br addr show incusbr0 | grep -o 'fe80[^/]*'))
echo "$out"; [[ "$out" != *FAIL* && "$out" == *"internet and DNS"* ]] || failed=1
[ "$(ip neigh show "$bip" | grep -c "$(incus exec "kn-$a" -- cat /sys/class/net/eth0/address)")" = 0 ]; say $? "A cannot take over B's address"

echo "-- the host's kernel and files"
[ "$(in_a 'cut -d" " -f1-20 /proc/self/uid_map | awk "{print \$2}"')" != "$(incus exec "kn-$b" -- awk '{print $2}' /proc/self/uid_map)" ]; say $? "A and B have different uid ranges"
[ "$(in_a "awk '{print \$2; exit}' /proc/self/uid_map")" -ge 100000 ]; say $? "root in A is nobody on the host"
in_a 'echo x > /proc/sys/kernel/core_pattern' 2>/dev/null; say $((! $?)) "A cannot change kernel settings"
in_a 'ls /var/lib/incus/unix.socket /data/knecht/boxes /data/knecht/data/knecht.db' >/dev/null 2>&1; say $((! $?)) "no Incus socket, no box state, no Knecht database in A"
[ "$(in_a 'ls /data/knecht/projects')" = "run-$a" ]; say $? "A sees only its own checkout"
in_a 'touch /data/knecht/data/tools/x' 2>/dev/null; say $((! $?)) "A cannot change the shared tools"
in_a 'cat /dev/sda /dev/vda /dev/nvme0n1 /dev/zfs >/dev/null' 2>/dev/null; say $((! $?)) "no host disks in A"

echo "-- limits"
in_a 'cd /root; timeout 50 python3 -c "
import os
pids=[]
try:
  for _ in range(6000):
    p=os.fork()
    if p==0:
      import time; time.sleep(20); os._exit(0)
    pids.append(p)
  print(\"none\")
except OSError: print(\"stopped\")
for p in pids: os.kill(p,9)"' | grep -q stopped; say $? "processes are limited"
in_a 'python3 -c "
b=[]
while True: b.append(bytearray(64<<20))"' >/dev/null 2>&1; say $((! $?)) "memory is limited"
in_a 'dd if=/dev/urandom of=/root/fill bs=1M count=40000 2>/dev/null; r=$?; rm -f /root/fill; exit $r'; say $((! $?)) "disk is limited"
[ "$(in_a nproc)" -lt "$(nproc)" ]; say $? "A does not get every CPU"
curl -s -m5 -o /dev/null "http://$bip:2375/_ping"; say $? "B is still there"
exit $failed
