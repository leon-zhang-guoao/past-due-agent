#!/usr/bin/env bash
# Split-topology smoke test for the async sandbox execution plane.
#
# Boots:
#   - postgres
#   - main-node in OMA_EXECUTION_MODE=external
#   - sandbox-worker pointed at the main-node control plane
#
# Then it:
#   1. creates an environment
#   2. mints an environment worker key
#   3. starts the worker with scripts/mock-on-work.mjs
#   4. creates an agent + session
#   5. verifies the worker received the assignment
#   6. verifies environment_work_items reaches state=stopped
#
# What this proves:
#   - control-plane auth and worker key scoping
#   - poll/ack/heartbeat/stop lifecycle
#   - session-ready enqueue -> worker launch wiring
#
# What this does NOT prove:
#   - real provider-specific sandbox execution inside the worker
#   - full user.message processing in split mode
#
# Requires: docker, jq, curl, pnpm (or a populated ./node_modules/.bin/tsx).
set -euo pipefail

cd "$(dirname "$0")/.."

PG_PORT="${PG_PORT:-55434}"
MAIN_PORT="${MAIN_PORT:-18793}"
DB_NAME="${DB_NAME:-oma_external_smoke}"
PG_CT_NAME="${PG_CT_NAME:-oma-external-smoke-pg}"
DATA_DIR="$(mktemp -d -t oma-external-smoke-XXXXXX)"
MOCK_LOG="$DATA_DIR/mock-on-work.jsonl"

cleanup() {
  local rc=$?
  set +e
  if [[ $rc -ne 0 ]]; then
    echo "--- main-node.log (tail) ---"
    tail -40 "$DATA_DIR/main-node.log" 2>/dev/null
    echo "--- sandbox-worker.log (tail) ---"
    tail -40 "$DATA_DIR/sandbox-worker.log" 2>/dev/null
    echo "--- mock-on-work.jsonl ---"
    cat "$MOCK_LOG" 2>/dev/null
  fi
  if [[ -n "${MAIN_PID:-}" ]]; then kill "$MAIN_PID" 2>/dev/null; fi
  if [[ -n "${WORKER_PID:-}" ]]; then kill "$WORKER_PID" 2>/dev/null; fi
  docker rm -f "$PG_CT_NAME" >/dev/null 2>&1
  rm -rf "$DATA_DIR"
}
trap cleanup EXIT

run_tsx() {
  if [[ -x "./node_modules/.bin/tsx" ]]; then
    ./node_modules/.bin/tsx "$@"
    return
  fi
  pnpm exec tsx "$@"
}

docker rm -f "$PG_CT_NAME" >/dev/null 2>&1 || true

echo "[smoke] booting postgres on :$PG_PORT (db=$DB_NAME, container=$PG_CT_NAME)..."
docker run -d --name "$PG_CT_NAME" \
  -e POSTGRES_USER=oma -e POSTGRES_PASSWORD=oma -e POSTGRES_DB="$DB_NAME" \
  -p "$PG_PORT:5432" postgres:16-alpine >/dev/null
for _ in $(seq 1 30); do
  if docker exec "$PG_CT_NAME" pg_isready -U oma -d "$DB_NAME" >/dev/null 2>&1; then break; fi
  sleep 0.5
done

DATABASE_URL="postgres://oma:oma@localhost:$PG_PORT/$DB_NAME"
mkdir -p "$DATA_DIR/memory-blobs" "$DATA_DIR/sandboxes" "$DATA_DIR/outputs"

echo "[smoke] starting main-node on :$MAIN_PORT in external mode..."
DATABASE_URL="$DATABASE_URL" \
MEMORY_BLOB_DIR="$DATA_DIR/memory-blobs" \
SANDBOX_WORKDIR="$DATA_DIR/sandboxes" \
SESSION_OUTPUTS_DIR="$DATA_DIR/outputs" \
AUTH_DATABASE_PATH="$DATA_DIR/auth.db" \
AUTH_DISABLED=1 \
HOST=127.0.0.1 PORT="$MAIN_PORT" \
ANTHROPIC_API_KEY="sk-smoke-not-used" \
BETTER_AUTH_SECRET="smoke-better-auth-secret" \
PLATFORM_ROOT_SECRET="smoke-platform-root-secret" \
OMA_EXECUTION_MODE=external \
run_tsx apps/main-node/src/index.ts >"$DATA_DIR/main-node.log" 2>&1 &
MAIN_PID=$!

for _ in $(seq 1 60); do
  if curl -sf "http://localhost:$MAIN_PORT/health" >/dev/null 2>&1; then break; fi
  sleep 0.5
done
curl -sf "http://localhost:$MAIN_PORT/health" >/dev/null

ENV_ID=$(curl -sf -X POST "http://localhost:$MAIN_PORT/v1/environments" \
  -H 'content-type: application/json' \
  -d '{"name":"External Worker Smoke","config":{"type":"cloud"}}' | jq -r .id)
echo "[smoke] created environment: $ENV_ID"

ENV_KEY=$(curl -sf -X POST "http://localhost:$MAIN_PORT/v1/environments/$ENV_ID/worker_keys" \
  -H 'content-type: application/json' \
  -d '{"name":"smoke-worker"}' | jq -r .key)
echo "[smoke] minted environment worker key for $ENV_ID"

echo "[smoke] starting sandbox-worker..."
OMA_BASE_URL="http://localhost:$MAIN_PORT" \
OMA_ENVIRONMENT_ID="$ENV_ID" \
OMA_ENVIRONMENT_KEY="$ENV_KEY" \
OMA_WORKER_NAME="sandbox-smoke" \
OMA_WORKER_RUNNER="host-command" \
OMA_ON_WORK_JSON='["node","scripts/mock-on-work.mjs"]' \
OMA_WORK_HEARTBEAT_INTERVAL_MS=1000 \
OMA_WORK_LEASE_TTL_SECONDS=30 \
MOCK_ON_WORK_LOG="$MOCK_LOG" \
run_tsx apps/sandbox-worker/src/index.ts >"$DATA_DIR/sandbox-worker.log" 2>&1 &
WORKER_PID=$!

AGENT_ID=$(curl -sf -X POST "http://localhost:$MAIN_PORT/v1/agents" \
  -H 'content-type: application/json' \
  -d '{
    "name":"external-worker-smoke",
    "model":"claude-sonnet-4-6",
    "system":"External worker smoke test.",
    "tools":[{"type":"agent_toolset_20260401","default_config":{"enabled":false}}]
  }' | jq -r .id)
echo "[smoke] created agent: $AGENT_ID"

SESSION_ID=$(curl -sf -X POST "http://localhost:$MAIN_PORT/v1/sessions" \
  -H 'content-type: application/json' \
  -d "{\"agent\":\"$AGENT_ID\",\"environment_id\":\"$ENV_ID\"}" | jq -r .id)
echo "[smoke] created session: $SESSION_ID"

for _ in $(seq 1 80); do
  if grep -q "\"session_id\":\"$SESSION_ID\"" "$MOCK_LOG" 2>/dev/null; then
    break
  fi
  sleep 0.25
done
if ! grep -q "\"session_id\":\"$SESSION_ID\"" "$MOCK_LOG" 2>/dev/null; then
  echo "[smoke] FAIL: sandbox worker never launched mock on-work for session $SESSION_ID"
  exit 1
fi

STATE=""
for _ in $(seq 1 40); do
  STATE=$(docker exec "$PG_CT_NAME" psql -U oma -d "$DB_NAME" -Atc \
    "SELECT state FROM environment_work_items WHERE session_id = '$SESSION_ID' ORDER BY created_at DESC LIMIT 1")
  if [[ "$STATE" == "stopped" ]]; then
    break
  fi
  sleep 0.25
done

if [[ "$STATE" != "stopped" ]]; then
  echo "[smoke] FAIL: expected environment_work_items.state=stopped, got '${STATE:-<empty>}'"
  exit 1
fi

echo "[smoke] PASS: worker received assignment and work row stopped cleanly"
cat "$MOCK_LOG"
