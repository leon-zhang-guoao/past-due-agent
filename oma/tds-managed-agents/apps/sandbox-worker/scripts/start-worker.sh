#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="$(cd -- "$SCRIPT_DIR/.." && pwd)"
ENV_FILE="${1:-$APP_DIR/.env}"

if [[ "$ENV_FILE" != /* ]]; then
  ENV_FILE="$APP_DIR/$ENV_FILE"
fi

if [[ ! -f "$ENV_FILE" ]]; then
  echo "sandbox-worker env file not found: $ENV_FILE" >&2
  echo "Usage: pnpm --filter @open-managed-agents/sandbox-worker start:env -- <env-file>" >&2
  exit 64
fi

set -a
# shellcheck disable=SC1090
source "$ENV_FILE"
set +a

if [[ -z "${OMA_WORKER_NAME:-}" ]]; then
  echo "OMA_WORKER_NAME is required for sandbox-worker. OMA_WORKER_ID is generated automatically unless explicitly set." >&2
  exit 64
fi

cd "$APP_DIR"
exec pnpm --filter @open-managed-agents/sandbox-worker start
