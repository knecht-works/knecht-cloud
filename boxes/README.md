# Session boxes (experimental, off by default)

Every session gets its own unprivileged Incus system container, the box. It has its own Docker daemon, ddev, network, uid range and limits. An agent, a repo or a package that breaks out of its web container is still inside the box, not on the host and not in another session.

`bin/docker` and `bin/ddev` stand before the real ones in Knecht's PATH and send every call about session N to box `kn-N`. Without `KNECHT_BOXES=1` nothing changes.

## Setup

On an Ubuntu 24.04 host that already runs Knecht:

```sh
sudo KNECHT_BOX_POOL=100GiB boxes/host/setup.sh   # or KNECHT_BOX_DEVICE=/dev/sdb for a disk of its own
```

It installs Incus and ZFS, creates the pool, the network, the firewall rules and the box template, and prints the two lines for Knecht's `.env`. Run it again after every Knecht update: the template needs the new images.

`KNECHT_BOX_MEMORY` (3GiB), `KNECHT_BOX_CPUS` (3) and `KNECHT_BOX_DISK` (20GiB) limit one box.

## What a box may reach

The internet, the host's DNS and Knecht's bridge through its own port. Not the host, not private networks, not other boxes (`host/firewall.nft`).
