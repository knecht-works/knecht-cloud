# Sourced by the docker and ddev shims, which stand before the real ones in Knecht's PATH.
STATE=/data/knecht/boxes
PROJECTS=${KNECHT_PROJECTS:-/data/knecht/projects}
TOOLS=${KNECHT_DATA_DIR:-/data/knecht/data}/tools
incus() { LD_LIBRARY_PATH=/opt/incus/lib HOME=/tmp INCUS_CONF=/tmp/incus /opt/incus/bin/incus "$@"; }
port=${NITRO_PORT:-${PORT:-3000}}
box_slot() { cat "$STATE/$1.slot"; }
box_ip() { echo "10.77.0.$((100 + $(box_slot "$1")))"; }
box_up() { [ -e "$STATE/$1.ready" ]; }

box_delete() {
  # The first attempt fails in a full box, but it stops the box, and then the second one works.
  if incus info "kn-$1" >/dev/null 2>&1 </dev/null; then
    incus delete -f "kn-$1" </dev/null >/dev/null 2>&1 || incus delete -f "kn-$1" </dev/null >/dev/null || return 1
  fi
  rm -f "$STATE/$1".*
}

# The lowest number no other box holds: it is part of the box's addresses.
take_slot() {
  exec 8>"$STATE/slots.lock"; flock 8
  [ -e "$STATE/$1.slot" ] || seq 1 150 | grep -vxF "$(cat "$STATE"/*.slot 2>/dev/null)" | head -1 > "$STATE/$1.slot"
  exec 8>&-; [ -s "$STATE/$1.slot" ] || { rm -f "$STATE/$1.slot"; echo "all 150 boxes are taken" >&2; return 1; }
}

box_create() {
  local n=$1 box=kn-$1 slot checkout=$PROJECTS/run-$1 shared
  box_up "$n" && return 0
  exec 9>"$STATE/$n.lock"; flock 9; box_up "$n" && return 0
  take_slot "$n" || return 1
  slot=$(box_slot "$n"); mkdir -p "$checkout"
  # Left by an attempt that did not get as far as being ready.
  incus delete -f "$box" >/dev/null 2>&1 </dev/null
  { incus copy knecht-template "$box" --instance-only &&
    incus config device override "$box" eth0 ipv4.address="$(box_ip "$n")" ipv4.routes="10.101.$slot.0/24" \
      security.port_isolation=true security.mac_filtering=true security.ipv4_filtering=true security.ipv6_filtering=true &&
    incus config device override "$box" root size="${KNECHT_BOX_DISK:-20GiB}" &&
    incus config set "$box" limits.memory="${KNECHT_BOX_MEMORY:-3GiB}" limits.cpu="${KNECHT_BOX_CPUS:-3}" limits.processes=4000 &&
    incus config device add "$box" checkout disk source="$checkout" path="$checkout" shift=true &&
    incus config device add "$box" tools disk source="$TOOLS" path="$TOOLS" readonly=true shift=true &&
    incus config device add "$box" bridge proxy bind=instance listen="tcp:0.0.0.0:$port" connect="tcp:127.0.0.1:$port" &&
    printf '{"default-address-pools":[{"base":"10.101.%s.0/24","size":28}],"allow-direct-routing":true}' "$slot" | incus file push - "$box/etc/docker/daemon.json" &&
    incus start "$box"; } >"$STATE/$n.log" 2>&1 </dev/null || { cat "$STATE/$n.log" >&2; return 1; }
  local until=$((SECONDS + 90))
  while [ $SECONDS -lt $until ]; do
    if DOCKER_HOST=tcp://$(box_ip "$n"):2375 timeout 2 /usr/bin/docker info >/dev/null 2>&1; then
      # A copy, not a mount: no box can write what another one reads.
      shared=$(cat "$STATE/$n.shared" 2>/dev/null)
      if [ -d "$shared" ]; then
        tar -C / -cf - "${shared#/}" | incus exec "$box" -T -- tar -C / -xf - || return 1
      fi
      touch "$STATE/$n.ready"; return 0
    fi
    sleep 0.1
  done
  echo "box $box: docker did not start" >&2; return 1
}
