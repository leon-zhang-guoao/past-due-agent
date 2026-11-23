FROM node:22-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates tini \
  && rm -rf /var/lib/apt/lists/* \
  && corepack enable

WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .pnpm-approve-builds.json tsconfig.json ./
COPY packages packages
COPY apps/sandbox-worker apps/sandbox-worker
RUN pnpm install --frozen-lockfile --prod=false

USER node
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["pnpm", "--filter", "@open-managed-agents/sandbox-worker", "start"]
