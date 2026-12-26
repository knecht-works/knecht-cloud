#!/bin/bash
# Prepares an Ubuntu host that already runs Knecht. Run as root, again after every Knecht update:
# it refreshes the images in the template and drops the project bases built from the old ones.
set -euo pipefail
here=$(dirname "$(readlink -f "$0")"); state=/data/knecht/boxes
[ "$(id -u)" = 0 ] || { echo "run as root"; exit 1; }
incus() { command incus "$@" </dev/null; }
web=$(docker images --format '{{.Repository}}:{{.Tag}}' knecht-web | grep -v -- '-built' | head -1)
ddev=$(docker exec "$(docker ps -q --filter label=com.docker.compose.service=knecht | head -1)" ddev --version | awk '{print $3}' | tr -d v)
[ -n "$web" ] && [ -n "$ddev" ] || { echo "start Knecht first: it builds the knecht-web image"; exit 1; }

if ! [ -x /opt/incus/bin/incus ]; then
  . /etc/os-release
  mkdir -p /etc/apt/keyrings; curl -fsSL https://pkgs.zabbly.com/key.asc -o /etc/apt/keyrings/zabbly.asc
  printf 'Types: deb\nURIs: https://pkgs.zabbly.com/incus/stable\nSuites: %s\nComponents: main\nArchitectures: %s\nSigned-By: /etc/apt/keyrings/zabbly.asc\n' \
    "$VERSION_CODENAME" "$(dpkg --print-architecture)" > /etc/apt/sources.list.d/zabbly-incus-stable.sources
  apt-get update -q; DEBIAN_FRONTEND=noninteractive apt-get install -y -q incus zfsutils-linux nftables
fi
# Every box gets a uid range of its own.
grep -q '^root:' /etc/subuid || { echo root:1000000:1000000000 | tee -a /etc/subuid >> /etc/subgid; systemctl restart incus; }

printf 'options zfs zfs_arc_max=1073741824 zfs_bclone_enabled=1\n' > /etc/modprobe.d/knecht-zfs.conf
modprobe zfs; echo 1073741824 > /sys/module/zfs/parameters/zfs_arc_max; echo 1 > /sys/module/zfs/parameters/zfs_bclone_enabled
incus storage show knecht >/dev/null 2>&1 || incus storage create knecht zfs ${KNECHT_BOX_DEVICE:+source=$KNECHT_BOX_DEVICE} ${KNECHT_BOX_DEVICE:-size=${KNECHT_BOX_POOL:-60GiB}} volume.zfs.use_refquota=true
# A power cut costs the last seconds of a session, every database write is faster for it.
zfs set sync=disabled atime=off knecht

incus network show incusbr0 >/dev/null 2>&1 || incus network create incusbr0 ipv4.address=10.77.0.1/24 ipv4.nat=true ipv6.address=none
if ! incus profile show knecht >/dev/null 2>&1; then
  incus profile create knecht
  incus profile device add knecht root disk path=/ pool=knecht
  incus profile device add knecht eth0 nic network=incusbr0 name=eth0
fi
cat > /etc/systemd/system/knecht-boxes.service <<U
[Unit]
Description=Network rules around the Knecht session boxes
After=docker.service incus.service
Requires=docker.service
PartOf=docker.service
[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=$here/network.sh
[Install]
WantedBy=multi-user.target
U
systemctl daemon-reload; systemctl enable -q knecht-boxes; systemctl restart knecht-boxes

if ! incus info knecht-template >/dev/null 2>&1; then
  incus launch images:ubuntu/24.04 knecht-template-new -p knecht -c security.nesting=true -c security.idmap.isolated=true \
    -c security.syscalls.intercept.mknod=true -c security.syscalls.intercept.setxattr=true
  until incus exec knecht-template-new -- getent hosts download.docker.com >/dev/null; do sleep 1; done
  command incus file push "$here/template.sh" knecht-template-new/root/template.sh
  incus exec knecht-template-new -- bash /root/template.sh "$ddev"
  incus stop knecht-template-new; incus rename knecht-template-new knecht-template
fi

incus start knecht-template; until incus exec knecht-template -- docker info >/dev/null 2>&1; do sleep 1; done
docker images --format '{{.Repository}}:{{.Tag}}' | grep -E '^(knecht-web|knecht-workspace|ddev/ddev-(dbserver|utilities|xhgui)|postgres|redis)' | grep -v -- '-built' | while read -r image; do
  docker save "$image" | command incus exec knecht-template -T -- docker load -q
done
incus exec knecht-template -- sh -c "docker volume create knecht-package-cache >/dev/null; docker run --rm -u 0 --entrypoint chmod -v knecht-package-cache:/cache $web 1777 /cache; docker image prune -f >/dev/null"
incus stop knecht-template

install -d -o "${KNECHT_UID:-1000}" -g "${KNECHT_UID:-1000}" -m 700 "$state"
rm -f "$state"/base-*; echo "$web" > "$state/webimage"; chmod 644 "$state/webimage"
echo "ready. In Knecht's .env: INCUS_GID=$(getent group incus-admin | cut -d: -f3) and COMPOSE_FILE=docker-compose.yml:docker-compose.boxes.yml"
