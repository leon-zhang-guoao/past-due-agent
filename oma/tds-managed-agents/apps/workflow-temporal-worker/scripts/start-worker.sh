#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="$(cd -- "$SCRIPT_DIR/.." && pwd)"
ENV_FILE="${1:-$APP_DIR/.env}"

if [[ "$ENV_FILE" != /* ]]; then
  ENV_FILE="$APP_DIR/$ENV_FILE"
fi
if [[ ! -f "$ENV_FILE" ]]; then
  echo "workflow-temporal-worker env file not found: $ENV_FILE" >&2
  echo "Usage: pnpm --filter @open-managed-agents/workflow-temporal-worker start:env -- <env-file>" >&2
  exit 64
fi

set -a
# shellcheck disable=SC1090
source "$ENV_FILE"
set +a

required=(TEMPORAL_ADDRESS OMA_BASE_URL OMA_API_KEY OMA_WORKFLOW_ENVIRONMENT_ID OMA_WORKFLOW_AGENT_BINDINGS)
for name in "${required[@]}"; do
  if [[ -z "${!name:-}" ]]; then
    echo "$name is required for workflow-temporal-worker" >&2
    exit 64
  fi
done

cd "$APP_DIR/../.."
exec pnpm --filter @open-managed-agents/workflow-temporal-worker start
