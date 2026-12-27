#!/bin/bash
# The host rules around the boxes. Runs at every boot (knecht-boxes.service), after Docker has written its own.
set -e
wan=$(ip -o route show default | awk '{print $5; exit}')
sed "s/@WAN@/$wan/" "$(dirname "$(readlink -f "$0")")/firewall.nft" | nft -f -
for d in -i -o; do iptables -C DOCKER-USER $d incusbr0 -j ACCEPT 2>/dev/null || iptables -I DOCKER-USER $d incusbr0 -j ACCEPT; done
