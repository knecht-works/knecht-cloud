#!/bin/bash
# Runs once inside the template: Docker and ddev for the user the sessions run as.
set -e; export DEBIAN_FRONTEND=noninteractive
userdel -r ubuntu 2>/dev/null || true
# Both load AppArmor profiles no box needs, and the host's kernel keeps parts of them after the box is gone.
systemctl mask -q --now apparmor rsyslog syslog.socket
apt-get update -q; apt-get install -y -q ca-certificates curl gnupg iptables
curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
curl -fsSL https://pkg.ddev.com/apt/gpg.key | gpg --dearmor --yes -o /etc/apt/keyrings/ddev.gpg
echo "deb [signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $(. /etc/os-release; echo "$VERSION_CODENAME") stable" > /etc/apt/sources.list.d/docker.list
echo "deb [signed-by=/etc/apt/keyrings/ddev.gpg] https://pkg.ddev.com/apt/ * *" > /etc/apt/sources.list.d/ddev.list
apt-get update -q; apt-get install -y -q docker-ce docker-ce-cli containerd.io docker-compose-plugin docker-buildx-plugin "ddev=$1"
useradd -m -u 1000 -s /bin/bash -G docker dev
su dev -c 'ddev config global --omit-containers=ddev-router,ddev-ssh-agent --instrumentation-opt-in=false' >/dev/null

# Knecht reaches the daemon over the network, the box's own containers do not.
# incus exec sets no supplementary groups, so the socket belongs to the user's own.
mkdir -p /etc/systemd/system/docker.socket.d
printf '[Socket]\nListenStream=0.0.0.0:2375\nSocketGroup=dev\n' > /etc/systemd/system/docker.socket.d/knecht.conf
cat > /etc/systemd/system/knecht-net.service <<'U'
[Unit]
After=docker.service
Requires=docker.service
[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/usr/sbin/iptables -I INPUT -p tcp --dport 2375 -j DROP
ExecStart=/usr/sbin/iptables -I INPUT -i eth0 -s 10.77.0.1 -p tcp --dport 2375 -j ACCEPT
ExecStart=/usr/sbin/iptables -I DOCKER-USER -i eth0 -s 10.77.0.1 -j ACCEPT
[Install]
WantedBy=multi-user.target
U
systemctl daemon-reload; systemctl enable -q knecht-net; systemctl stop docker; systemctl restart docker.socket; systemctl start docker knecht-net
