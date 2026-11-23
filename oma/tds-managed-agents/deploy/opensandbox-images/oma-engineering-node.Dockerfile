ARG BASE_IMAGE=node:22-bookworm-slim
FROM ${BASE_IMAGE}

USER root

# Python and native build tools are included only for common node-gyp/npm
# dependencies; this is not a general-purpose multi-language notebook image.
COPY deploy/opensandbox-images/common/install-engineering-tools.sh /tmp/oma-install-tools.sh
RUN sh /tmp/oma-install-tools.sh python3 \
  && rm /tmp/oma-install-tools.sh

# Match the worker's default OPENSANDBOX_WORKDIR; retain /workspace for projects
# that explicitly select that path. WORKDIR alone does not assign ownership.
RUN install -d -o node -g node /sandbox /workspace

COPY deploy/opensandbox-images/common/engineering-smoke.sh /usr/local/bin/oma-engineering-smoke
RUN chmod 755 /usr/local/bin/oma-engineering-smoke

# The official Node image provides this non-root user (UID 1000).
USER node
WORKDIR /sandbox
