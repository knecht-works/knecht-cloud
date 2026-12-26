#!/usr/bin/env bash
# Install Knecht on a fresh Ubuntu 22.04/24.04/26.04 or Debian 12/13 host
# (amd64 or arm64; a VPS or the Lima VM from scripts/lima-server.yaml on a
# Mac). Idempotent: re-run it to repair or resume a broken install. Run as root:
#
#   curl -fsSL https://raw.githubusercontent.com/knecht-works/knecht-cloud/main/scripts/install.sh | sudo bash
#
# Non-interactive: KNECHT_DOMAIN=knecht.example.com bash install.sh
# Settings preset: any further KNECHT_* var (e.g. KNECHT_AUTO_UPDATE_CRON=
# "0 3 * * *", KNECHT_AI_KEY=oc_sk_...) is carried into the generated .env; it
# pins that dashboard setting and locks its field in the UI (see .env.example).
# Testing only: KNECHT_REF=<branch/tag> checks out that ref instead of the
# latest release. A v-tag (e.g. a pre-release like v0.3.0-rc.1) also pins the
# image to that tag; any other ref (branch, sha) pins `latest`.
#
# What it does:
#   1. Reserves a uid (the `knecht` user, 8659 or the next free one): the
#      control-plane container runs as it, each run's web container gets a user
#      baked to match (ddev does that itself), and both own the shared state dirs.
#   2. Clones the repo to /opt/knecht at the newest release tag (compose file,
#      Caddyfile, scripts live there; the app itself runs from the GHCR image).
#   3. Installs Docker, raises the inotify watch limit for parallel dev
#      servers, adds swap if the server has none and creates the state dirs.
#      ddev comes with the Knecht image.
#   4. Writes /opt/knecht/.env (asks one question: your domain).
#   5. Pulls and starts the app + the caddy TLS entry point.
set -euo pipefail

INSTALL_DIR="/opt/knecht"
DATA_DIR="/data/knecht/data"
PROJECTS_DIR="/data/knecht/projects"
REPO_URL="https://github.com/knecht-works/knecht-cloud"

say() { echo "▶ $*"; }
ok()  { echo "✓ $*"; }
die() { echo "✗ $*" >&2; exit 1; }

# ── 0. Guards ─────────────────────────────────────────────────────────────────
[ "$(id -u)" = 0 ] || die "Run as root, e.g. via sudo (the script installs Docker and creates a system user)"
[ "$(uname -s)" = "Linux" ] || die "Knecht runs on Linux servers only"
[ -r /etc/os-release ] || die "No /etc/os-release, cannot tell which distribution this is"
. /etc/os-release
case "${ID:-}:${VERSION_ID:-}" in
  ubuntu:22.04|ubuntu:24.04|ubuntu:26.04|debian:12|debian:13) ;;
  ubuntu:*|debian:*) echo "⚠ Tested on Ubuntu 22.04/24.04/26.04 and Debian 12/13, found ${PRETTY_NAME:-$ID $VERSION_ID}. Continuing anyway." ;;
  *) die "This installer targets Ubuntu and Debian (found: ${PRETTY_NAME:-${ID:-unknown}})" ;;
esac
case "$(dpkg --print-architecture)" in
  amd64|arm64) ;;
  *) die "Release images are built for amd64 and arm64 only (found: $(dpkg --print-architecture))" ;;
esac

say "Installing base packages"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq git curl ca-certificates openssl >/dev/null

# ── 1. uid ────────────────────────────────────────────────────────────────────
# The control-plane container runs as KNECHT_UID (.env) and ddev bakes the
# same uid into each run's web image (it mirrors the invoking user). It is
# picked once, since the state dirs belong to it; instances installed before
# KNECHT_UID existed run as 1000. The host-side `knecht` user reserves it.
if [ -f "$INSTALL_DIR/.env" ]; then
  KNECHT_UID="$(sed -n 's/^KNECHT_UID=//p' "$INSTALL_DIR/.env")"
  KNECHT_UID="${KNECHT_UID:-1000}"
elif id -u knecht >/dev/null 2>&1; then
  KNECHT_UID="$(id -u knecht)"
else
  KNECHT_UID=8659
  while getent passwd "$KNECHT_UID" >/dev/null || getent group "$KNECHT_UID" >/dev/null; do
    KNECHT_UID=$((KNECHT_UID + 1))
  done
  [ "$KNECHT_UID" = 8659 ] || say "uid 8659 is taken by '$(getent passwd 8659 | cut -d: -f1)', using $KNECHT_UID"
  say "Creating user knecht (uid $KNECHT_UID)"
  groupadd --gid "$KNECHT_UID" knecht
  useradd --uid "$KNECHT_UID" --gid "$KNECHT_UID" --create-home --shell /usr/sbin/nologin knecht
fi
ok "Knecht runs as uid $KNECHT_UID"

# ── 2. The repo checkout ──────────────────────────────────────────────────────
if [ -d "$INSTALL_DIR/.git" ]; then
  say "Updating existing checkout in $INSTALL_DIR"
  git -C "$INSTALL_DIR" fetch --tags origin
else
  say "Cloning $REPO_URL to $INSTALL_DIR"
  git clone "$REPO_URL" "$INSTALL_DIR"
fi

if [ -n "${KNECHT_REF:-}" ]; then
  TAG="$KNECHT_REF"
  case "$KNECHT_REF" in
    v*) IMAGE_TAG="$KNECHT_REF" ;;
    *) IMAGE_TAG="latest" ;;
  esac
  echo "⚠ KNECHT_REF=$KNECHT_REF (testing mode, image tag: $IMAGE_TAG)"
  # A clone lacks a commit whose branch was deleted, as after a merge.
  git -C "$INSTALL_DIR" fetch -q origin "$KNECHT_REF"
else
  # The newest STABLE release: hyphenated tags are pre-releases (built and
  # published by CI, but only ever installed via an explicit KNECHT_REF).
  TAG="$(git -C "$INSTALL_DIR" tag --list 'v*.*.*' | grep -v -- - | sort -V | tail -n1)"
  [ -n "$TAG" ] || die "No release tag found. There is no published Knecht release yet."
  IMAGE_TAG="$TAG"
fi
say "Checking out $TAG"
git -C "$INSTALL_DIR" checkout -qf "$TAG"

# ── 3. Docker + state dirs ────────────────────────────────────────────────────
if command -v docker >/dev/null; then
  DOCKER_MAJOR="$(docker version -f '{{.Server.Version}}' 2>/dev/null | cut -d. -f1)"
  [ "${DOCKER_MAJOR:-0}" -ge 28 ] 2>/dev/null \
    || die "Docker $(docker --version | sed 's/^Docker version //') is installed, Knecht needs Docker 28 or newer. Upgrade Docker, then re-run the installer."
  ok "Docker already installed ($(docker --version))"
else
  say "Installing Docker"
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL "https://download.docker.com/linux/$ID/gpg" -o /etc/apt/keyrings/docker.asc
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/$ID $VERSION_CODENAME stable" \
    > /etc/apt/sources.list.d/docker.list
  apt-get update -qq
  apt-get install -y -qq docker-ce docker-ce-cli containerd.io docker-compose-plugin
fi

# Every run's web container shares the knecht uid, and one Nuxt/Vite dev server
# alone holds ~30k watches, so the kernel default (~60k on 8 GB) fits two runs.
say "Raising the inotify watch limit"
echo 'fs.inotify.max_user_watches = 1048576' > /etc/sysctl.d/90-knecht.conf
sysctl -q -p /etc/sysctl.d/90-knecht.conf

MEM_MB="$(awk '/^MemTotal:/ { print int($2 / 1024) }' /proc/meminfo)"
[ "$MEM_MB" -ge 3800 ] || echo "⚠ This server has $MEM_MB MB of memory. Knecht needs 4 GB or more to run a preview with an agent in it."

# Without swap a server that runs out of memory freezes instead of slowing down. A swapfile, not
# zram: the kernels of the Ubuntu cloud images ship without the zram module.
if [ -n "$(swapon --show --noheadings)" ]; then
  ok "Swap is already set up"
else
  SWAP_MB=$((MEM_MB / 2))
  [ "$SWAP_MB" -le 4096 ] || SWAP_MB=4096
  say "Adding $SWAP_MB MB of swap"
  if dd if=/dev/zero of=/swapfile bs=1M count="$SWAP_MB" status=none \
    && chmod 600 /swapfile && mkswap -q /swapfile && swapon /swapfile; then
    grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
  else
    rm -f /swapfile
    echo "⚠ Could not add swap. Knecht runs without it, but a server that runs out of memory can freeze."
  fi
fi

say "Creating $PROJECTS_DIR and $DATA_DIR"
mkdir -p "$PROJECTS_DIR" "$DATA_DIR/.ddev"
chown "$KNECHT_UID:$KNECHT_UID" "$PROJECTS_DIR"
chown -R "$KNECHT_UID:$KNECHT_UID" "$DATA_DIR"

# ── 4. .env ───────────────────────────────────────────────────────────────────
if [ -f "$INSTALL_DIR/.env" ]; then
  ok ".env exists, keeping it"
else
  DOMAIN="${KNECHT_DOMAIN:-}"
  if [ -z "$DOMAIN" ]; then
    printf "Domain for this instance (e.g. knecht.example.com): "
    read -r DOMAIN < /dev/tty
  fi
  [ -n "$DOMAIN" ] || die "A domain is required (GitHub login and previews depend on it)"

  say "Writing $INSTALL_DIR/.env"
  cat > "$INSTALL_DIR/.env" <<EOF
# Written by scripts/install.sh. Keys are documented in .env.example.
KNECHT_BASE_DOMAIN=$DOMAIN
NUXT_SESSION_PASSWORD=$(openssl rand -base64 32)
DOCKER_GID=$(stat -c '%g' /var/run/docker.sock)
KNECHT_PROJECTS=$PROJECTS_DIR
KNECHT_DATA_DIR=$DATA_DIR
KNECHT_DB_PATH=$DATA_DIR/knecht.db
KNECHT_INSTALL_DIR=$INSTALL_DIR
KNECHT_VERSION=$IMAGE_TAG
KNECHT_UID=$KNECHT_UID
COMPOSE_PROFILES=prod
EOF

  # Settings preset: any other KNECHT_* var in the installer's environment is
  # carried into .env. Each maps to a settings column (KNECHT_AUTO_UPDATE ->
  # autoUpdate, ...): the value overrides the dashboard setting and its field
  # is locked in the UI. Installer control vars and keys written above are
  # excluded, so this stays additive.
  env | grep '^KNECHT_' \
    | grep -vE '^KNECHT_(DOMAIN|REF|BASE_DOMAIN|PROJECTS|DATA_DIR|DB_PATH|INSTALL_DIR|VERSION|UID)=' \
    | sort >> "$INSTALL_DIR/.env" || true

  chmod 600 "$INSTALL_DIR/.env"
fi

# ── 5. Pull + start ───────────────────────────────────────────────────────────
say "Starting Knecht"
cd "$INSTALL_DIR"   # project name `knecht` derives from this dir; the updater relies on it
docker compose pull -q || { say "Pulling the images failed, trying once more"; sleep 15; docker compose pull -q; }
docker compose up -d

DOMAIN="$(grep '^KNECHT_BASE_DOMAIN=' "$INSTALL_DIR/.env" | cut -d= -f2)"
IP="$(curl -fsS -4 --max-time 5 https://ifconfig.me 2>/dev/null || echo '<server-ip>')"
echo
ok "Knecht is running."
echo
echo "Next steps:"
echo "  1. DNS records (both pointing at this server):"
echo "       A  $DOMAIN            -> $IP"
echo "       A  *.preview.$DOMAIN  -> $IP"
echo "  2. Ports 80 and 443 must be reachable (check your cloud firewall)."
echo "  3. Open https://$DOMAIN and complete the GitHub App setup."
echo
echo "Useful: docker compose -f $INSTALL_DIR/docker-compose.yml logs -f knecht"
