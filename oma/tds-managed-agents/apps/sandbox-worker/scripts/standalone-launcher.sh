#!/usr/bin/env bash
set -euo pipefail

APP_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="${1:-$APP_DIR/worker.env}"

if [[ ! -f "$ENV_FILE" ]]; then
  echo "sandbox-worker env file not found: $ENV_FILE" >&2
  echo "Usage: oma-sandbox-worker /etc/oma/sandbox-worker/<instance>.env" >&2
  exit 64
fi

set -a
# shellcheck disable=SC1090
source "$ENV_FILE"
set +a

if [[ -z "${OMA_WORKER_NAME:-}" ]]; then
  echo "OMA_WORKER_NAME is required for sandbox-worker." >&2
  exit 64
fi

NODE_BIN="${OMA_NODE_BIN:-node}"
NODE_MAJOR="$($NODE_BIN --version | sed -E 's/^v([0-9]+).*/\1/')"
if [[ ! "$NODE_MAJOR" =~ ^[0-9]+$ ]] || (( NODE_MAJOR < 22 )); then
  echo "Node.js 22 or later is required (found $($NODE_BIN --version 2>/dev/null || echo unavailable))." >&2
  exit 78
fi

exec "$NODE_BIN" "$APP_DIR/dist/oma-sandbox-worker.mjs"
