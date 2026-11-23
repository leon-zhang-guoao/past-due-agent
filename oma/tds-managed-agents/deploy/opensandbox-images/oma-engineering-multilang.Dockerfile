ARG NODE_IMAGE=node:22-bookworm-slim
ARG PYTHON_IMAGE=python:3.12-slim-bookworm
ARG RUST_IMAGE=rust:1.99.0-slim-bookworm
ARG BASE_IMAGE=clojure:temurin-21-tools-deps-1.12.6.1673-bookworm-slim
ARG LEIN_IMAGE=clojure:temurin-21-lein-2.13.0-bookworm-slim

FROM ${NODE_IMAGE} AS node-runtime
FROM ${PYTHON_IMAGE} AS python-runtime
FROM ${LEIN_IMAGE} AS lein-toolchain
FROM ${RUST_IMAGE} AS rust-toolchain
RUN rustup component add rustfmt clippy \
  && chmod -R go-w /usr/local/cargo /usr/local/rustup

# All source images use Debian Bookworm and the target architecture. This is
# a four-language execution image, without browser/notebook/IDE services.
FROM ${BASE_IMAGE}
USER root
COPY deploy/opensandbox-images/common/install-engineering-tools.sh /tmp/oma-install-tools.sh
RUN sh /tmp/oma-install-tools.sh \
    libffi-dev libssl-dev pkg-config rlwrap \
    libbluetooth3 libbz2-1.0 libdb5.3 libexpat1 libgdbm6 libgdbm-compat4 \
    liblzma5 libncursesw6 libreadline8 libsqlite3-0 libtcl8.6 libtk8.6 \
    libuuid1 zlib1g \
  && rm /tmp/oma-install-tools.sh \
  && useradd --create-home --uid 1000 --user-group --shell /bin/bash oma \
  && install -d -o oma -g oma /sandbox /workspace \
    /home/oma/.cargo /home/oma/.m2 /home/oma/.clojure /home/oma/.lein

# Python's /usr/local prefix contains its runtime, standard library and pip.
# It merges with (and does not replace) the base's Clojure installation.
COPY --from=python-runtime /usr/local/ /usr/local/
COPY --from=node-runtime /usr/local/bin/node /usr/local/bin/node
COPY --from=node-runtime /usr/local/lib/node_modules/ /usr/local/lib/node_modules/
COPY --from=rust-toolchain --chown=oma:oma /usr/local/cargo /usr/local/cargo
COPY --from=rust-toolchain --chown=oma:oma /usr/local/rustup /usr/local/rustup
COPY --from=lein-toolchain /usr/local/bin/lein /usr/local/bin/lein
COPY --from=lein-toolchain /usr/share/java/leiningen-2.13.0-standalone.jar /usr/share/java/leiningen-2.13.0-standalone.jar
RUN ln -sfn ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
  && ln -sfn ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx \
  && ldconfig

ENV HOME=/home/oma \
    RUSTUP_HOME=/usr/local/rustup \
    CARGO_HOME=/home/oma/.cargo \
    PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    PATH="/home/oma/.local/bin:/home/oma/.cargo/bin:/usr/local/cargo/bin:${PATH}"

COPY deploy/opensandbox-images/common/python-business.lock /opt/oma-python-business.lock
COPY deploy/opensandbox-images/common/python-business-smoke.py /opt/oma-python-business-smoke.py
COPY deploy/opensandbox-images/common/install-python-business.sh /tmp/oma-install-business.sh
RUN sh /tmp/oma-install-business.sh \
  && rm /tmp/oma-install-business.sh \
  && chown -R oma:oma /opt/venv

# Keep normal python/python3/pip behavior consistent with the Python image.
ENV VIRTUAL_ENV=/opt/venv
ENV PATH="/opt/venv/bin:${PATH}"

COPY deploy/opensandbox-images/common/babashka-smoke.clj /opt/oma-babashka-smoke.clj
COPY deploy/opensandbox-images/common/install-babashka.sh /tmp/oma-install-babashka.sh
RUN sh /tmp/oma-install-babashka.sh && rm /tmp/oma-install-babashka.sh

COPY deploy/opensandbox-images/common/engineering-smoke.sh /usr/local/bin/oma-engineering-smoke
RUN chmod 755 /usr/local/bin/oma-engineering-smoke
COPY --chown=oma:oma deploy/opensandbox-images/common/rust-baseline/Cargo.toml deploy/opensandbox-images/common/rust-baseline/Cargo.lock /opt/oma-rust-baseline/
COPY --chown=oma:oma deploy/opensandbox-images/common/rust-baseline/src/lib.rs /opt/oma-rust-baseline/src/lib.rs
USER oma
WORKDIR /sandbox
# Preserve source cache; discard platform-specific build artifacts in this layer.
RUN cargo fetch --locked --manifest-path /opt/oma-rust-baseline/Cargo.toml \
  && CARGO_TARGET_DIR=/tmp/oma-rust-target cargo test --locked --offline --manifest-path /opt/oma-rust-baseline/Cargo.toml \
  && rm -rf /tmp/oma-rust-target
# Catch basic multi-stage path/library mistakes during a real image build.
RUN node --version && npm --version \
  && python -c 'import bz2, ctypes, lzma, sqlite3, ssl, zlib' \
  && rustc --version && cargo --version \
  && java -version && clojure -Sdescribe && lein version \
  && bb /opt/oma-babashka-smoke.clj
CMD ["bash"]
