#!/bin/bash
set -euo pipefail

mode="${1:?usage: oma-engineering-smoke node|python|rust|clojure|multilang}"
case "$mode" in
  node|python|rust|clojure|multilang) ;;
  *) echo "Unknown language profile: $mode" >&2; exit 2 ;;
esac

test "$(id -u)" -ne 0
test -w /sandbox
test -w /workspace
tmp_dir="$(mktemp -d /sandbox/oma-smoke.XXXXXX)"
trap 'rm -rf "$tmp_dir"' EXIT
cd "$tmp_dir"

# Verify real archive round-trip, not just whether the binaries exist.
printf 'oma-smoke\n' > input.txt
zip -q sample.zip input.txt
mkdir extracted
unzip -q sample.zip -d extracted
cmp input.txt extracted/input.txt
for tool in file tar gzip bzip2 xz sha256sum git curl jq rg fd ssh sftp scp rsync; do
  command -v "$tool" >/dev/null
done
ssh -V

if [[ "$mode" == node || "$mode" == multilang ]]; then
  node --version
  npm --version
  node -e 'if (2 + 3 !== 5) process.exit(1)'
fi
if [[ "$mode" == python || "$mode" == multilang ]]; then
  python --version
  python -m venv .venv
  .venv/bin/python -m pip --version
  .venv/bin/python -c 'import bz2, ctypes, lzma, sqlite3, ssl, zlib; assert 2 + 3 == 5'
  python -c 'import os, sys; assert sys.prefix == "/opt/venv"; assert os.access(sys.prefix, os.W_OK)'
  python3 -c 'import sys, numpy, pandas, openpyxl; assert sys.prefix == "/opt/venv"'
  pip --version
  python /opt/oma-python-business-smoke.py
fi
if [[ "$mode" == rust || "$mode" == multilang ]]; then
  rustc --version
  cargo --version
  cargo fmt --version
  cargo clippy --version
  cp -R /opt/oma-rust-baseline sample-rust
  cargo test --locked --offline --manifest-path sample-rust/Cargo.toml
fi
if [[ "$mode" == clojure || "$mode" == multilang ]]; then
  java -version
  clojure -Sdescribe
  lein version
  test -w "$HOME/.lein"
  bb --version
  bb /opt/oma-babashka-smoke.clj
  # Needs Maven access on first run if runtime dependencies were not cached.
  clojure -M -e '(assert (= 5 (+ 2 3)))'
fi
printf 'OMA engineering smoke passed: %s\n' "$mode"
