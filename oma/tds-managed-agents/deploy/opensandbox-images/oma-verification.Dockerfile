ARG BASE_IMAGE=opensandbox/playwright:latest
ARG NODE_IMAGE=node:22-bookworm-slim
FROM ${NODE_IMAGE} AS node-runtime
FROM ${BASE_IMAGE}

ARG PLAYWRIGHT_TEST_VERSION=1.59.1

USER root
# Current Agent CLI dependencies require Node >=20; the Debian base may have 18.
COPY --from=node-runtime /usr/local/bin/node /usr/local/bin/node
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright

# Common archive/file inspection utilities. Antivirus engines and signature
# database maintenance require a separately implemented security workflow;
# installing these utilities does not provide malware scanning or safe extraction.
RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    bash \
    bzip2 \
    ca-certificates \
    curl \
    file \
    git \
    gzip \
    jq \
    openssh-client \
    ripgrep \
    rsync \
    sshpass \
    tar \
    unzip \
    zip \
    xz-utils \
  && rm -rf /var/lib/apt/lists/*

# Install the test runner and its matching Chromium revision. Keep the runner
# under /opt, and expose its packages through /node_modules so test files
# mounted anywhere below / can resolve @playwright/test as a normal dependency.
RUN mkdir -p /opt/oma-verification /node_modules/@playwright \
  && npm install --prefix /opt/oma-verification --no-audit --no-fund \
    "@playwright/test@${PLAYWRIGHT_TEST_VERSION}" \
  && ln -sfn /opt/oma-verification/node_modules/@playwright/test /node_modules/@playwright/test \
  && ln -sfn /opt/oma-verification/node_modules/playwright /node_modules/playwright \
  && ln -sfn /opt/oma-verification/node_modules/playwright-core /node_modules/playwright-core \
  && /opt/oma-verification/node_modules/.bin/playwright install --with-deps chromium \
  && rm -rf /root/.npm /var/lib/apt/lists/*

# Agent CLI has its own Playwright dependency/browser revision. Keep it
# isolated so it cannot replace the pinned deterministic test runner.
COPY deploy/opensandbox-images/common/playwright-cli/package.json deploy/opensandbox-images/common/playwright-cli/package-lock.json /opt/oma-playwright-cli/
RUN npm ci --prefix /opt/oma-playwright-cli --no-audit --no-fund \
  && /opt/oma-playwright-cli/node_modules/.bin/playwright install --with-deps --no-shell chromium \
  && install -d -o playwright -g playwright /home/playwright/.playwright \
  && node -e 'const fs = require("fs"); const { chromium } = require("/opt/oma-playwright-cli/node_modules/playwright"); fs.writeFileSync("/home/playwright/.playwright/cli.config.json", JSON.stringify({browser: {browserName: "chromium", launchOptions: {executablePath: chromium.executablePath(), headless: true}}}));' \
  && chown playwright:playwright /home/playwright/.playwright/cli.config.json \
  && rm -rf /root/.npm /var/lib/apt/lists/*
# Expose only the Agent CLI from this prefix, preserving the existing
# `playwright` command supplied by @playwright/test.
RUN ln -s /opt/oma-playwright-cli/node_modules/.bin/playwright-cli /usr/local/bin/playwright-cli
ENV HOME=/home/playwright \
    NO_UPDATE_NOTIFIER=1
COPY deploy/opensandbox-images/common/verification-cli-smoke.sh /usr/local/bin/oma-verification-cli-smoke
RUN chmod 755 /usr/local/bin/oma-verification-cli-smoke

ENV PATH="/opt/oma-verification/node_modules/.bin:${PATH}"

# Match the worker's default working directory without changing the existing
# browser home. Volumes/custom working directories need runtime permission checks.
RUN install -d -o playwright -g playwright /sandbox

# Preserve the upstream non-root browser user.
USER playwright
WORKDIR /sandbox

# Verify CLI browser launch and artifacts as the runtime user during build.
RUN oma-verification-cli-smoke
