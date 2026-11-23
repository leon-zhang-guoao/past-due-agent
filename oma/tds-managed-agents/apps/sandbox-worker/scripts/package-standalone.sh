#!/usr/bin/env bash
set -euo pipefail

# Creates a Linux-oriented release artifact.  Run it from a checked-out OMA
# repository or CI; the destination host needs only Node 22 and its provider.
SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="$(cd -- "$SCRIPT_DIR/.." && pwd)"
ROOT_DIR="$(cd -- "$APP_DIR/../.." && pwd)"
VERSION="$(node -p "require('$APP_DIR/package.json').version")"
TARGET_DIR="${1:-$ROOT_DIR/release}"
STAGE_DIR="$TARGET_DIR/oma-sandbox-worker-$VERSION"
ARCHIVE="$TARGET_DIR/oma-sandbox-worker-$VERSION-linux-x64.tar.gz"

node "$SCRIPT_DIR/build-standalone.mjs"
rm -rf "$STAGE_DIR"
mkdir -p "$STAGE_DIR/bin" "$STAGE_DIR/dist" "$STAGE_DIR/systemd" "$STAGE_DIR/examples"

cp "$APP_DIR/dist/oma-sandbox-worker.mjs" \
  "$APP_DIR/dist/oma-sandbox-worker.mjs.LEGAL.txt" "$STAGE_DIR/dist/"
cp "$APP_DIR/scripts/standalone-launcher.sh" "$STAGE_DIR/bin/oma-sandbox-worker"
cp "$APP_DIR/systemd/sandbox-worker-standalone@.service" "$STAGE_DIR/systemd/"
cp "$APP_DIR/worker-openshell.env.example" "$APP_DIR/worker-openshell-sdk.env.example" \
  "$APP_DIR/worker-opensandbox.env.example" "$STAGE_DIR/examples/"
cp "$APP_DIR/STANDALONE.md" "$STAGE_DIR/README.md"
printf '%s\n' "$VERSION" > "$STAGE_DIR/VERSION"
chmod 0755 "$STAGE_DIR/bin/oma-sandbox-worker"

tar -C "$TARGET_DIR" -czf "$ARCHIVE" "oma-sandbox-worker-$VERSION"
sha256sum "$ARCHIVE" > "$ARCHIVE.sha256"
printf 'Created %s\nChecksum: %s.sha256\n' "$ARCHIVE" "$ARCHIVE"
