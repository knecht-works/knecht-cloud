# syntax=docker/dockerfile:1

# ─── Knecht image (the control plane) ─────────────────────────────────────────
# Stages:
#   build    compiles the Nuxt app → .output (devDeps stay here, never shipped)
#   forward  compiles knecht-forward and knecht-run, the static sandbox binaries
#   tooling  shared runtime base: git, docker CLI, ddev CLI, the node user
#   prod     tooling + built app; runs Nitro. The default/shipped image.
# (Local dev doesn't use this image: it runs `npm run dev:vm` in the dev VM.)
#
# This image never runs the project stacks or the agent itself: the ddev CLI
# in here drives the HOST daemon (mounted socket) to boot one uniquely-named
# ddev project per run, and everything project-facing execs inside those runs'
# web containers (server/daemon/sandbox.ts).
# ──────────────────────────────────────────────────────────────────────────────

ARG NPM_VERSION=11.9.0


# ═══ build: compile the Nuxt app ══════════════════════════════════════════════
FROM node:24-bookworm-slim AS build
ARG NPM_VERSION
WORKDIR /app
# Pin npm to the lockfile's generator so `npm ci` is deterministic: the base
# image ships an older npm that resolves the lock differently. Keep NPM_VERSION
# in step with the dev machine's npm.
COPY . .
RUN npm i -g npm@${NPM_VERSION} && npm ci && npm run build
# Result: /app/.output (a self-contained Nitro node server)


# ═══ forward: the sandbox port forwarder and process supervisor ═══════════════
# Static, so they run in any project's web image. The image's own arch is the
# sandboxes' arch: they run on the same daemon. Pinned to the patch: other bytes restart every running preview at the update.
FROM golang:1.25.14-bookworm AS forward
WORKDIR /src/knecht-forward
COPY cmd/knecht-forward/ .
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /knecht-forward .
WORKDIR /src/knecht-run
COPY cmd/knecht-run/ .
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /knecht-run .


# ═══ tooling: shared runtime base ═════════════════════════════════════════════
FROM node:24-bookworm-slim AS tooling
ARG NPM_VERSION

# 1) Base system dependencies + git (clone/fetch project repos); gnupg
#    dearmors the ddev apt key below.
RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates curl git gnupg \
 && install -m 0755 -d /etc/apt/keyrings \
 && rm -rf /var/lib/apt/lists/*

# 2) Docker CLI (client only: there is no daemon in here; it talks to the
#    mounted host socket to boot the per-run envs). Verify the repo URL
#    against current Docker docs.
RUN curl -fsSL https://download.docker.com/linux/debian/gpg -o /etc/apt/keyrings/docker.asc \
 && chmod a+r /etc/apt/keyrings/docker.asc \
 && echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/debian bookworm stable" \
      > /etc/apt/sources.list.d/docker.list \
 && apt-get update && apt-get install -y --no-install-recommends \
      docker-ce-cli docker-buildx-plugin docker-compose-plugin \
 && rm -rf /var/lib/apt/lists/*

# 2b) ddev CLI, PINNED (runs are only as reproducible as this version; the
#     app warms up its images on the first boot after a bump). It drives the
#     host daemon through the same mounted socket.
ARG DDEV_VERSION=1.25.6
RUN curl -fsSL https://pkg.ddev.com/apt/gpg.key | gpg --dearmor -o /etc/apt/keyrings/ddev.gpg \
 && echo "deb [signed-by=/etc/apt/keyrings/ddev.gpg] https://pkg.ddev.com/apt/ * *" \
      > /etc/apt/sources.list.d/ddev.list \
 && apt-get update && apt-get install -y --no-install-recommends "ddev=${DDEV_VERSION}" \
 && rm -rf /var/lib/apt/lists/*

# 3) Pin npm (as root, before dropping privileges) so both dev and prod resolve
#    the lockfile the same way the dev machine does. See the build stage note.
RUN npm i -g npm@${NPM_VERSION}

# 3b) Staged into the tools dir at boot (server/plugins/agent-tools.ts).
COPY --from=forward /knecht-forward /usr/local/lib/knecht/knecht-forward
COPY --from=forward /knecht-run /usr/local/lib/knecht/knecht-run

# 4) Run as non-root: node's built-in `node` user, whose uid compose replaces
#    with KNECHT_UID (the sandbox image bakes its inner user to the same uid so
#    the mounted worktrees stay writable on both sides). That uid has no passwd
#    entry in here, so HOME must be writable for any uid. Socket access is
#    granted at RUNTIME via `group_add` in compose, which keeps the image
#    GID-agnostic (one image per host).
RUN mkdir -p /app && chown node:node /app && chmod 1777 /home/node
USER node
ENV KNECHT_CONTAINER=1

WORKDIR /app


# ═══ dev: nuxt dev on the prod tooling (dev VM and e2e CI) ════════════════════
# The source is bind-mounted over /app (docker-compose.dev.yml). These dirs
# become named volumes, which inherit the node ownership created here.
FROM tooling AS dev
RUN mkdir -p /app/node_modules /app/.nuxt
CMD ["bash", "scripts/dev-entrypoint.sh"]


# ═══ prod: built app on Nitro (the shipped image, default target) ═════════════
FROM tooling AS prod
# The release tag this image was built from (CI passes it; see
# .github/workflows/release.yml). The app reads it to show its version and
# offer updates.
ARG KNECHT_VERSION=dev
ENV KNECHT_VERSION=${KNECHT_VERSION}
# The built app, copied from the build stage. Nothing else from stage 1 ships.
COPY --from=build --chown=node:node /app/.output ./.output
# Boot-time migrations (server/plugins/migrate.ts) read this folder from disk,
# resolved against the cwd /app, so it must ship alongside the bundle.
COPY --from=build --chown=node:node /app/server/db/migrations ./server/db/migrations
# The emergency password reset, run with `docker compose exec knecht node scripts/reset-password.mjs <username>`.
COPY --from=build --chown=node:node /app/scripts/reset-password.mjs ./scripts/reset-password.mjs

# Nitro listens here; the daemon checks out worktrees at /data/knecht/projects
# (mounted) and boots one sandbox per run off them.
ENV NITRO_HOST=0.0.0.0 \
    NITRO_PORT=3000
# Externalized packages such as vue pick their build from it at runtime.
ENV NODE_ENV=production
EXPOSE 3000

CMD ["node", ".output/server/index.mjs"]
