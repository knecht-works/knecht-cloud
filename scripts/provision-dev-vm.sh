#!/usr/bin/env bash
# Sets up a devbox (a Proxmox dev VM, see knecht-infra) for coding agents: tools,
# agent CLIs, a checkout of this repo and its .env. Run it as the ubuntu user in
# the VM; it is safe to run again.
#
#   scp scripts/provision-dev-vm.sh knecht-dev-a:
#   ssh -t knecht-dev-a 'KNECHT_DEV_PORT=3401 bash provision-dev-vm.sh'
#
# Asks for a GitHub token (fine-grained, this repo only, no workflows permission)
# unless GH_TOKEN is set. AGENTS picks the agent CLIs (default: claude opencode).
# Afterwards: log in to each agent CLI, add the dev GitHub App to .env, then start
# the instance with scripts/switch-branch.sh --reset main.
set -euo pipefail

PORT="${KNECHT_DEV_PORT:-3333}"
AGENTS="${AGENTS:-claude opencode}"
REPO="$HOME/knecht-cloud"
export PATH="$HOME/.local/bin:$HOME/.opencode/bin:$PATH"

echo "== packages"
sudo apt-get update -qq
sudo apt-get install -y -qq git acl jq sqlite3 curl ca-certificates ffmpeg >/dev/null
if ! command -v gh >/dev/null; then
  sudo install -d -m 755 /etc/apt/keyrings
  curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg | sudo tee /etc/apt/keyrings/githubcli-archive-keyring.gpg >/dev/null
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" \
    | sudo tee /etc/apt/sources.list.d/github-cli.list >/dev/null
  sudo apt-get update -qq && sudo apt-get install -y -qq gh >/dev/null
fi
if ! node --version 2>/dev/null | grep -q '^v24'; then
  curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash - >/dev/null
  sudo apt-get install -y -qq nodejs >/dev/null
fi
# The Go helpers in cmd/ build with golang:1.25 in the Dockerfile.
GO_VERSION=1.25.14
if ! go version 2>/dev/null | grep -q "go$GO_VERSION "; then
  sudo rm -rf /usr/local/go
  curl -fsSL "https://go.dev/dl/go$GO_VERSION.linux-$(dpkg --print-architecture).tar.gz" | sudo tar -C /usr/local -xz
  sudo ln -sf /usr/local/go/bin/go /usr/local/go/bin/gofmt /usr/local/bin/
fi
id -nG | grep -qw docker || sudo usermod -aG docker "$USER"
echo 'fs.inotify.max_user_watches = 1048576' | sudo tee /etc/sysctl.d/90-knecht.conf >/dev/null
sudo sysctl -q -p /etc/sysctl.d/90-knecht.conf

echo "== agent CLIs: $AGENTS"
for agent in $AGENTS; do
  case "$agent" in
    claude) command -v claude >/dev/null || curl -fsSL https://claude.ai/install.sh | bash ;;
    opencode)
      command -v opencode >/dev/null || curl -fsSL https://opencode.ai/install | bash
      # Without a terminal its installer leaves PATH alone; ~/.local/bin is on it already.
      mkdir -p "$HOME/.local/bin" && ln -sf "$HOME/.opencode/bin/opencode" "$HOME/.local/bin/opencode" ;;
    agy) command -v agy >/dev/null || curl -fsSL https://antigravity.google/cli/install.sh | bash ;;
    *) echo "unknown agent: $agent"; exit 1 ;;
  esac
done

echo "== T3 Code (connect it afterwards with: t3 connect)"
command -v t3 >/dev/null || npx -y t3 install
# Chrome's sandbox for the browser of T3 (Ubuntu 24.04 restricts user namespaces), its libraries and fonts.
t3 browser setup

echo "== browser for screenshots"
# The version the run sandboxes use (server/utils/agent-browser.ts).
if ! command -v playwright-mcp >/dev/null; then
  sudo npm install -g --silent @playwright/mcp@0.0.84
  pw="$(npm root -g)/@playwright/mcp/node_modules/.bin/playwright-core"
  sudo "$pw" install-deps chromium >/dev/null
  "$pw" install chromium >/dev/null
fi

echo "== GitHub"
if ! GH_TOKEN= gh auth status >/dev/null 2>&1; then
  token="${GH_TOKEN:-}"
  if [ -z "$token" ]; then read -rsp "GitHub token: " token; echo; fi
  printf '%s' "$token" | GH_TOKEN= gh auth login --with-token
fi
gh auth setup-git
login="$(gh api user --jq .login)"
git config --global user.name "$login"
git config --global user.email "$(gh api user --jq .id)+$login@users.noreply.github.com"

echo "== repo"
[ -d "$REPO/.git" ] || gh repo clone knecht-works/knecht-cloud "$REPO"
cd "$REPO"
if [ ! -f .env ]; then
  cat > .env <<EOF
KNECHT_DEV_PORT=$PORT
KNECHT_BASE_URL=http://lvh.me:$PORT
KNECHT_BASE_DOMAIN=lvh.me
NUXT_SESSION_PASSWORD=$(openssl rand -base64 32)
KNECHT_TEST_AUTH=$(openssl rand -hex 16)
KNECHT_TEST_GITHUB_TOKEN=$(gh auth token)
KNECHT_TEST_GITHUB_APP_ID=
KNECHT_TEST_GITHUB_APP_PRIVATE_KEY=
KNECHT_TEST_GITHUB_APP_WEBHOOK_SECRET=$(openssl rand -hex 32)
EOF
  chmod 600 .env
fi
# The dev container runs as uid 1000, the ubuntu user is 1001 (see knecht-infra template.sh).
setfacl -R -m u:1000:rwX -d -m u:1000:rwX "$REPO"
# For tests and lint on the VM itself; the dev container keeps its own node_modules.
npm ci --silent
npx nuxt prepare >/dev/null

echo "== done"
grep -q '^KNECHT_TEST_GITHUB_APP_ID=$' .env && echo "missing in $REPO/.env: KNECHT_TEST_GITHUB_APP_ID and KNECHT_TEST_GITHUB_APP_PRIVATE_KEY"
echo "next: log in to each agent CLI, then run scripts/switch-branch.sh --reset main (log in again first, for the docker group)"
