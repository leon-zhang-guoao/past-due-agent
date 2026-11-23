# Independent OMA Builder MCP image. It intentionally contains no OMA Server
# code or storage configuration: it reaches the control plane through the
# authenticated OMA public API only.
FROM node:22-slim

WORKDIR /app

# Install only this workspace and its portable-package dependency. The server
# runs TypeScript with tsx, so retain dev dependencies in the runtime image.
COPY package.json pnpm-workspace.yaml .pnpm-approve-builds.json ./
COPY apps/builder-mcp/package.json apps/builder-mcp/
COPY packages/agent-packages/package.json packages/agent-packages/
RUN corepack enable \
  && pnpm install --lockfile=false --prod=false --filter @open-managed-agents/builder-mcp...

COPY tsconfig.json ./
COPY apps/builder-mcp apps/builder-mcp
COPY packages/agent-packages packages/agent-packages

ENV NODE_ENV=production
ENV PORT=3008
ENV HOST=0.0.0.0

EXPOSE 3008
USER node

CMD ["pnpm", "--filter", "@open-managed-agents/builder-mcp", "start"]
