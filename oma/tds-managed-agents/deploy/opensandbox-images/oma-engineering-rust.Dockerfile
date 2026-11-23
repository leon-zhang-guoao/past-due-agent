ARG RUST_IMAGE=rust:1.99.0-slim-bookworm
ARG BASE_IMAGE=debian:bookworm-slim
FROM ${RUST_IMAGE} AS rust-toolchain
RUN rustup component add rustfmt clippy \
  && chmod -R go-w /usr/local/cargo /usr/local/rustup

FROM ${BASE_IMAGE}
USER root
COPY deploy/opensandbox-images/common/install-engineering-tools.sh /tmp/oma-install-tools.sh
RUN sh /tmp/oma-install-tools.sh libssl-dev pkg-config \
  && rm /tmp/oma-install-tools.sh \
  && useradd --create-home --uid 1000 --user-group --shell /bin/bash oma \
  && install -d -o oma -g oma /sandbox /workspace /home/oma/.cargo

# Copy only the toolchain from the source image; omit its OS layers. Cargo
# downloads/installations use the session user's cache, not a root-owned cache.
COPY --from=rust-toolchain --chown=oma:oma /usr/local/cargo /usr/local/cargo
COPY --from=rust-toolchain --chown=oma:oma /usr/local/rustup /usr/local/rustup
ENV HOME=/home/oma \
    RUSTUP_HOME=/usr/local/rustup \
    CARGO_HOME=/home/oma/.cargo \
    PATH="/home/oma/.cargo/bin:/usr/local/cargo/bin:${PATH}"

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
CMD ["bash"]
