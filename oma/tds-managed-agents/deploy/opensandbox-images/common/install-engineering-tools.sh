#!/bin/sh
set -eu

# Run as root at build time. Additional arguments are language-specific apt
# packages; language runtimes come from their official base/source images.
export DEBIAN_FRONTEND=noninteractive
apt-get update
apt-get install -y --no-install-recommends \
  bash build-essential bzip2 ca-certificates curl fd-find file git gzip \
  jq less openssh-client ripgrep rsync shellcheck tar tree unzip zip xz-utils "$@"
ln -sfn "$(command -v fdfind)" /usr/local/bin/fd
rm -rf /var/lib/apt/lists/*
