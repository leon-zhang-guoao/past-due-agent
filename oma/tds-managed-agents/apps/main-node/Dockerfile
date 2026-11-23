#
# Self-host OMA — Node-side single-process image.
#
# Build:
#   docker build --secret id=nvidia_packages_read_token,env=NODE_AUTH_TOKEN \
#     -f apps/main-node/Dockerfile -t openma/main-node:dev .
# Run (standalone):
#   docker run --rm -p 8787:8787 \
#     -v $(pwd)/data:/app/data \
#     -e ANTHROPIC_API_KEY=sk-... \
#     openma/main-node:dev
# Run (compose): see docker-compose.yml at repo root.
#
# What's intentionally NOT here yet (Phase G+ work):
#   - Compiled JS bundle. We run via tsx in the container too — same toolchain
#     as `pnpm --filter main-node start`. Adds ~30MB tsx + slows cold start
#     by ~150ms vs a pre-bundled dist; trivial relative to LLM round-trips.
#   - Distroless / scratch base. node:22-slim is ~150MB, fine for a self-host
#     audience. Switch to distroless when packaging matters.

# ─── Stage 1: deps (and native compile) ────────────────────────────────────
FROM node:22-slim AS deps

# better-sqlite3 ships a prebuilt binary for common targets but on
# arm64-glibc-Linux it falls back to compiling from source. python3 +
# build-essential cover both.
RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 build-essential \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Workspace metadata. Copy first so a code-only change doesn't bust the
# pnpm install cache.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .pnpm-approve-builds.json ./
COPY apps/main-node/package.json apps/main-node/
COPY apps/main/package.json apps/main/
COPY apps/agent/package.json apps/agent/
COPY apps/integrations/package.json apps/integrations/
COPY apps/console/package.json apps/console/
COPY apps/docs/package.json apps/docs/
COPY apps/web/package.json apps/web/
COPY packages packages

# Install workspace deps, including devDependencies needed in this image
# build path (`vite` for the console build and `tsx` for the runtime entry).
# `--prod=false` avoids CI / environment defaults silently pruning them.
# --frozen-lockfile fails fast on lockfile drift. Build approval list at
# .pnpm-approve-builds.json covers better-sqlite3 + esbuild + workerd +
# the anthropic tokeniser.
COPY scripts/docker/install-workspace-deps.sh /usr/local/bin/oma-install-workspace-deps
RUN --mount=type=secret,id=nvidia_packages_read_token,required=true \
  corepack enable \
  && sh /usr/local/bin/oma-install-workspace-deps \
      --filter open-managed-agents \
      --filter @open-managed-agents/main-node... \
      --filter managed-agents-console... \
      --filter @open-managed-agents/web...

# Now bring in the source code (cache-busts only on src changes, not deps).
COPY apps/main-node apps/main-node
COPY apps/main apps/main
COPY apps/agent apps/agent
COPY apps/console apps/console
COPY apps/web apps/web
COPY docs/on-prem-oma-user-guide.html docs/on-prem-oma-user-guide.html
COPY docs/on-prem-oma-sdk-reference.html docs/on-prem-oma-sdk-reference.html
COPY tsconfig.json ./

# Build console SPA. Vite produces /app/apps/console/dist; the runtime
# stage sets CONSOLE_DIR to that path and main-node's serveStatic
# middleware picks it up. Skip with --build-arg SKIP_CONSOLE=1 if you
# want a smaller API-only image (e.g. for SDK-only deploys).
ARG OMA_RELEASE_TAG=
ENV VITE_OMA_RELEASE_TAG=$OMA_RELEASE_TAG
ARG SKIP_CONSOLE=0
RUN if [ "$SKIP_CONSOLE" != "1" ]; then \
      pnpm --filter managed-agents-console build; \
    else \
      mkdir -p apps/console/dist; \
    fi

# Build the static Showcase with the route prefix used by main-node. The
# default local Astro build remains rooted at / for standalone site work.
ARG SHOWCASE_BASE_PATH=/showcase
ENV PUBLIC_BASE_PATH=$SHOWCASE_BASE_PATH
RUN pnpm --filter @open-managed-agents/web build

# Pin the scanner so all production images use a reviewable Gitleaks release.
# Build it in a separate stage; the runtime image receives only the binary.
FROM golang:1.25.4-bookworm AS gitleaks
ARG GITLEAKS_VERSION=v8.30.0
RUN CGO_ENABLED=0 GOBIN=/out go install github.com/zricethezav/gitleaks/v8@${GITLEAKS_VERSION}

# ─── Stage 2: runtime ──────────────────────────────────────────────────────
FROM node:22-slim AS runtime

# Tools the agent's bash subprocess relies on. node:22-slim ships almost
# nothing — `curl`, `git`, `ca-certificates` are the bare minimum for the
# harness's bash + read/write/web_fetch tools to do anything useful.
# `python3` is here so build-tooling that shells out to `python` (mostly
# memory store demos + agent-written scripts) doesn't immediately die.
# tsx + better-sqlite3 native module also need basic runtime libs only.
# corepack is needed at runtime so `pnpm start` resolves; alternatively we
# could invoke tsx directly via node_modules/.bin but corepack matches the
# dev workflow exactly.
RUN apt-get update \
  && apt-get install -y --no-install-recommends \
       curl ca-certificates git python3 chromium fonts-noto-cjk \
  && rm -rf /var/lib/apt/lists/* \
  && corepack enable
WORKDIR /app

# Copy the whole monorepo from deps (includes node_modules, source, schemas
# and the freshly-built Console + Showcase assets).
# An optimisation pass would `pnpm deploy --prod` to a slim subtree; for the
# PoC this is the simplest correct copy.
COPY --from=deps /app /app
COPY --from=gitleaks /out/gitleaks /usr/local/bin/gitleaks

# /app/data holds the sqlite db + per-session sandbox workdirs. Mount a
# volume here in production so state survives container restarts.
RUN mkdir -p /app/data && chown -R node:node /app/data

ENV NODE_ENV=production
ENV PORT=8787
ENV HOST=0.0.0.0
ENV DATABASE_PATH=/app/data/oma.db
ENV SANDBOX_WORKDIR=/app/data/sandboxes
ENV OMA_GITLEAKS_ENABLED=1
ENV BROWSER_EXECUTABLE_PATH=/usr/bin/chromium
ENV OMA_PDF_CHROMIUM_NO_SANDBOX=1
ENV SHOWCASE_DIR=/app/apps/web/dist
# Console SPA is at /app/apps/console/dist (built in the deps stage).
# main-node's serveStatic middleware mounts it at "/*" with index.html
# fallback. Unset CONSOLE_DIR (or build with --build-arg SKIP_CONSOLE=1)
# to ship an API-only image.
ENV CONSOLE_DIR=/app/apps/console/dist

EXPOSE 8787
RUN chown -R node:node /home/node
USER node
WORKDIR /app/apps/main-node

# tsx is the entry. SIGTERM is handled by main-node/src/index.ts for
# graceful shutdown.
CMD ["pnpm", "start"]
