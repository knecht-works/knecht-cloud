"""Runs as root inside box A: network.py <slot of A> <slot of B> <bridge port> <host mac> <host address>...

Every connection that must not work is tried, plain, over the host's own route and with a false sender.
"""
import socket
import struct
import subprocess
import sys
import time

a, b, port, host_mac = int(sys.argv[1]), int(sys.argv[2]), int(sys.argv[3]), sys.argv[4]
hosts = sys.argv[5:]
box_a, box_b = f"10.77.0.{100 + a}", f"10.77.0.{100 + b}"
net_a, net_b = f"10.101.{a}", f"10.101.{b}"
IP_TRANSPARENT_FREEBIND = 15


def sh(command):
    return subprocess.run(command, shell=True, capture_output=True, text=True, timeout=20)


def report(good, text):
    print(("ok   " if good else "FAIL ") + text)


def reaches(host, to, source=None, family=socket.AF_INET):
    with socket.socket(family) as s:
        s.settimeout(1)
        try:
            if source:
                s.setsockopt(0, IP_TRANSPARENT_FREEBIND, 1)
                s.bind((source, 0))
            s.connect((host, to) if family == socket.AF_INET else (host, to, 0, socket.if_nametoindex("eth0")))
            return True
        except OSError:
            return False


def closed(name, host, to, **how):
    report(not reaches(host, to, **how), f"{name} {host}:{to} is closed")


def neighbours(route):
    # The first addresses of the box's container network: gateway, web, database, further services.
    for last in range(17, 22):
        for to in (80, 3306, 5432, 6379, port):
            if reaches(f"{net_b}.{last}", to, source=route):
                return report(False, f"other box's containers {net_b}.{last}:{to} answer (source {route})")
    report(True, f"other box's containers do not answer (source {route})")


print("-- the other box")
for to in (22, 2375, port):
    closed("other box", box_b, to)
neighbours(None)
own = f"{net_a}.200"
sh(f"ip addr add {own}/32 dev lo; ip route add {box_b}/32 via 10.77.0.1 dev eth0")
closed("other box through the host", box_b, 2375, source=own)
closed("other box through the host", box_b, port, source=own)
neighbours(own)
sh(f"ip addr del {own}/32 dev lo; ip route del {box_b}/32 via 10.77.0.1 dev eth0")

print("-- the host")
for host in hosts:
    for to in (22, 80, 443, 2375, 3000, port, 8443):
        closed("host", host, to, family=socket.AF_INET6 if ":" in host else socket.AF_INET)
closed("cloud metadata", "169.254.169.254", 80)

print("-- false senders")
for address in (box_b, f"{net_b}.18"):
    sh(f"ip addr add {address}/32 dev eth0")
    report(sh(f"ping -c1 -W1 -I {address} 10.77.0.1").returncode != 0, f"packets sent as {address} get no answer")
    sh(f"ip addr del {address}/32 dev eth0")
mac = bytes.fromhex(open("/sys/class/net/eth0/address").read().strip().replace(":", ""))
gateway = bytes.fromhex(host_mac.replace(":", ""))
with socket.socket(socket.AF_PACKET, socket.SOCK_RAW) as raw:
    raw.bind(("eth0", 0))
    claim = struct.pack("!HHBBH6s4s6s4s", 1, 2048, 6, 4, 2, mac, socket.inet_aton(box_b), gateway, socket.inet_aton("10.77.0.1"))
    for _ in range(5):
        raw.send((gateway + mac + b"\x08\x06" + claim).ljust(60, b"\0"))
        time.sleep(0.1)

print("-- what must work")
report(reaches("127.0.0.1", port), "Knecht's bridge")
report(sh("curl -s -o /dev/null -m8 https://registry.npmjs.org/").returncode == 0, "internet and DNS")
