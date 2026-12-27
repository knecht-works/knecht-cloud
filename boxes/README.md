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

## Project bases

`sudo boxes/host/make-base.sh <session>` turns a session that only ran its boot commands into the project's base. New boxes are clones of it and start with packages and database in place. A session whose commit, boot commands, project settings and database equal those of the base skips the boot commands. Any difference runs all of them.

## What a box may reach

The internet, the host's DNS and Knecht's bridge through its own port. Not the host, not private networks, not other boxes (`host/firewall.nft`).

## Known gaps

- Sessions that exist when boxes are turned on have no box and are refused. Archive them first.
- A box gets a copy of the project's persistent folders. What a session writes there stays in its box.
- The checkout is still a host folder mounted into the box, and Knecht reads files from it.
- Whoever runs code in a session can read that session's AI key and MCP credentials.
- A box shares the host's kernel. A kernel exploit is not stopped by it, a virtual machine would be.
- At most 150 boxes per host, stopped ones included.
- When the pool is full, no box can write until a session is deleted. Nothing watches it yet.
- The host's kernel (6.8 and 7.0) keeps about 0.1 MB of every box that was ever started, until the host restarts.

## Tests

`test/boxes`: `session.mjs` drives one session through every feature, `probe.sh` tries the ways out of a box. Both need a host set up as above and Knecht with `test-server.patch`, which replaces GitHub and the model with local ones. Never apply it to a server people use.
