# Async sandbox split-topology Linux runbook

This runbook is the shortest path to validating the `main-node` control plane
and an external `sandbox-worker` on Linux.

Use it when you want to prove:

- `main-node` can run in `OMA_EXECUTION_MODE=external`
- a worker can authenticate with an environment-scoped key
- `poll -> ack -> heartbeat -> stop` works end to end
- session creation really enqueues work for that environment

Use something stronger before production sign-off to prove:

- the real provider-specific `on-work` program can execute sessions inside the
  isolated sandbox
- user messages complete successfully in split mode
- process loss, network splits, and provider restarts recover cleanly

## Quick smoke

The repo now ships a control-plane smoke path:

```bash
pnpm install
bash scripts/smoke-external-worker.sh
```

That script boots Postgres, starts `main-node` in `external` mode, mints an
environment worker key, starts `apps/sandbox-worker` with
`scripts/mock-on-work.mjs`, creates an agent + session, and verifies the work
row reaches `stopped`.

`mock-on-work.mjs` is intentionally minimal. It proves worker launch and lease
flow, not real sandbox execution.

## Manual split deployment

### 1. Start main-node

Control-plane essentials:

```bash
export DATABASE_URL=postgres://oma:oma@127.0.0.1:5432/oma
export ANTHROPIC_API_KEY=sk-...
export BETTER_AUTH_SECRET=...
export PLATFORM_ROOT_SECRET=...
export OMA_EXECUTION_MODE=external

pnpm --filter @open-managed-agents/main-node start
```

Notes:

- Postgres is strongly preferred for split deployment.
- `PLATFORM_ROOT_SECRET` or `BETTER_AUTH_SECRET` must be stable in production.
- `legacy` is only a rollback switch; do not treat it as the target topology.

### 2. Create an environment

```bash
ENV_ID=$(curl -s -X POST http://127.0.0.1:8787/v1/environments \
  -H 'content-type: application/json' \
  -d '{"name":"General Linux","config":{"type":"cloud"}}' | jq -r .id)
```

### 3. Mint a worker key

```bash
ENV_KEY=$(curl -s -X POST http://127.0.0.1:8787/v1/environments/$ENV_ID/worker_keys \
  -H 'content-type: application/json' \
  -d '{"name":"general-pool"}' | jq -r .key)
```

The raw key is returned once. After that only its hash stays in the database.

### 4. Start sandbox-worker

#### Standalone release artifact (recommended for worker hosts)

The worker host does not need an OMA repository or `pnpm`. Build the artifact
from CI or a release checkout, then install the resulting tarball on the
worker host. See [the standalone worker guide](../apps/sandbox-worker/STANDALONE.md)
for checksum verification, the `/opt/openma/sandbox-worker` layout, and the
`sandbox-worker-standalone@<instance>` systemd service.

The host still needs Node.js 22+ and its provider prerequisite: the OpenShell
CLI for OpenShell, or network access to an OpenSandbox Server for OpenSandbox.

#### Source-tree development mode

Use [apps/sandbox-worker/.env.example](../apps/sandbox-worker/.env.example) as the template.
For the split topology, run this process directly on the Linux sandbox host;
the host must have `openshell` on `PATH`, access to the configured gateway,
and read access to `OPENSHELL_POLICY`. The main-node container needs none of
those capabilities.

Minimal example:

```bash
export OMA_BASE_URL=http://127.0.0.1:8787
export OMA_ENVIRONMENT_ID="$ENV_ID"
export OMA_ENVIRONMENT_KEY="$ENV_KEY"
export OMA_WORKER_NAME=sandbox-linux-01
export OMA_WORKER_RUNNER=openshell
export SANDBOX_PROVIDER=openshell
export OPENSHELL_GATEWAY=local
export OPENSHELL_IMAGE=ant-worker:1.9.2
export OPENSHELL_POLICY=/webapp/git/tds-managed-agents/sandbox_policy/base-policy.yaml

pnpm --filter @open-managed-agents/sandbox-worker start
```

Set these variables on the Linux worker host or its service unit. They should
not come from the `main-node` Docker Compose `.env`. The worker key is minted
from `POST /v1/environments/:environmentId/worker_keys` and is narrower than a
tenant/operator `OMA_API_KEY`. This worker flow does not use a separate
`OPENMA_API_KEY`.

This native path provisions or reconnects the OpenShell sandbox. To start a
session command from the image, additionally set:

```bash
export OMA_SANDBOX_COMMAND_JSON='["/opt/openma/bin/session-run","--once"]'
```

That command runs inside the sandbox and receives:

- `OMA_WORK_ID`, `OMA_WORK_SECRET`, `OMA_SESSION_ID`, `OMA_ENVIRONMENT_ID`,
  and `OMA_WORKER_ID` are exported
- `OMA_WORK_JSON_BASE64` contains the assignment JSON

### 4a. OpenSandbox worker (Docker runtime)

When a self-hosted `opensandbox-server` is running on the sandbox host, the
worker uses the official JavaScript SDK rather than an OpenShell CLI. Set
main-node to `OMA_EXECUTION_MODE=external` and `SANDBOX_PROVIDER=opensandbox`,
then run one worker per OMA Environment:

```bash
export OMA_BASE_URL=http://127.0.0.1:8787
export OMA_ENVIRONMENT_ID="$ENV_ID"
export OMA_ENVIRONMENT_KEY="$ENV_KEY"
export OMA_WORKER_NAME=opensandbox-linux-01
export OMA_WORKER_RUNNER=opensandbox
export SANDBOX_PROVIDER=opensandbox
export OPENSANDBOX_URL=http://127.0.0.1:8080
export OPENSANDBOX_API_KEY='the-api-key-from-.sandbox.toml'
export OPENSANDBOX_IMAGE=oma-worker:latest
export OPENSANDBOX_HOME_DIR=/sandbox
export OPENSANDBOX_USE_SERVER_PROXY=true

pnpm --filter @open-managed-agents/sandbox-worker start
```

`OPENSANDBOX_API_KEY` authenticates only to OpenSandbox Server. It is not the
OMA environment worker key and must remain on the sandbox host. The worker
creates non-expiring OpenSandbox instances; OMA destroys them on session idle
or session deletion. `OPENSANDBOX_USE_SERVER_PROXY=true` is the safe default
for a worker that cannot directly reach each sandbox container's injected
`execd` endpoint. The initial Docker-runtime integration does **not** yet map
an OMA Environment's network/resource policy into `Sandbox.create`; with a
Docker `bridge` runtime, treat it as a controlled POC or apply Docker/network
policy at the OpenSandbox host until runtime profiles are implemented.

Do not expose the server's port `8080` as plaintext access across a network.
For this colocated worker use `OPENSANDBOX_URL=http://127.0.0.1:8080`; for a
remote worker, put the server behind HTTPS and restrict access to the worker
hosts with a network ACL (and use mutual TLS where available). Its API key can
create, execute in, and delete sandboxes.

For a control-plane-only smoke test, set
`OMA_WORKER_RUNNER=host-command` and
`OMA_ON_WORK_JSON='["node","scripts/mock-on-work.mjs"]'` instead. That legacy
hook runs on the worker host and must not be used for untrusted execution.

### 5. Create an agent and session

```bash
AID=$(curl -s -X POST http://127.0.0.1:8787/v1/agents \
  -H 'content-type: application/json' \
  -d '{
    "name":"split-smoke",
    "model":"claude-sonnet-4-6",
    "system":"Split deployment smoke test.",
    "tools":[{"type":"agent_toolset_20260401","default_config":{"enabled":false}}]
  }' | jq -r .id)

SID=$(curl -s -X POST http://127.0.0.1:8787/v1/sessions \
  -H 'content-type: application/json' \
  -d "{\"agent\":\"$AID\",\"environment_id\":\"$ENV_ID\"}" | jq -r .id)
```

Use `agent`, not `agent_id`, in the session-create payload.

### 6. Verify success

For the smoke stub, success means:

- sandbox-worker logs that it started
- `mock-on-work.mjs` logs the session assignment
- the latest `environment_work_items` row for the session reaches `stopped`

For the real provider-specific runner, add:

- session event stream reaches `session.status_idle`
- no orphaned claimed inputs remain
- sandbox lease records are healthy across restart and reclaim drills

## On-demand Session output collection

OpenShell and OpenSandbox workers can collect one regular binary file from
their configured work directory's `outputs` subdirectory (or home directory's
`outputs` subdirectory when no workdir is set). Verify Python 3 is present in
the sandbox image and enable
`OMA_SESSION_OUTPUT_COLLECTION=1` on that worker. Leave it unset for workers
whose image has not been verified; those workers continue to report outputs as
unsupported.

Upgrade main-node before enabling the worker capability. If `OMA_WORK_TYPES`
is set explicitly, include `sandbox.collect_output`. A changed capability
fingerprint may require an authorized runtime-binding reset for the
Environment before it can bind the upgraded worker. Use the Session outputs
panel or `oma.sessions.outputs.collect(sessionId, { relative_path })`; paths
are relative to the declared output directory. The worker sends at most 64 KiB
per chunk to the authenticated Node endpoint; Node verifies the complete
SHA-256 before listing or allowing download. The default file limit is 32 MiB,
configurable with `OMA_SESSION_ARTIFACT_MAX_BYTES` on both Node and worker.
Node bounds a collection request to ten minutes by default (configure
`OMA_SESSION_ARTIFACT_TIMEOUT_MS` between 1,000 and 600,000 ms). Completed
artifacts expire from list and download after 24 hours and are removed with
their OMA Session. Physical cleanup of expired staging files is tracked in
the follow-up output-directory/retention ticket.

## OpenSandbox batch-write pilot

The OpenSandbox SDK runner supports `sandbox.write_files` for attachment and
skill preparation. OpenShell and workers without that advertised work type
continue using `sandbox.write_file`. The pilot changes file transport only;
it does not change sandbox lifetime, attachment selection, or skill selection.

Upgrade `main-node` **before** the sandbox workers: an older server does not
recognize the new worker work type. The OpenSandbox SDK worker advertises it
by default. If `OMA_WORK_TYPES` is explicitly configured, add
`sandbox.write_files` to that list to enable the pilot. Do not add it to
OpenShell or host-command workers. Main-node checks online workers' advertised
types before enqueueing a batch; existing workers keep their single-file path.
After a batch is queued, ordinary operation timeout/retry rules apply if the
capable worker disappears. Attachment mounting propagates a failed batch;
it does not immediately resubmit that operation as single-file work.

To disable new batch submissions, set `OMA_OPENSANDBOX_BATCH_WRITES=0` on
main-node and restart it. Keep a capable worker running until already queued
batches finish before rolling workers back.

Batches contain at most 32 files and 4 MiB of decoded content. Larger files
use the existing single-file transport. Duplicate destination paths split
batches to preserve write order. Attachment mounted state advances only after
a successful batch; a failed batch may have written some files, and retry
rewrites those files. Best-effort skill mounting retries failed batches per
file so one failure does not hide all other skill files.

Each batch uses one OMA work item and sandbox connection, deduplicates parent
directories, and calls SDK `writeFiles` once. **The locked OpenSandbox SDK
0.1.11 still uploads entries sequentially internally**, so this is not a
single HTTP upload. Attachment alias cleanup also retains its existing
per-file operations. Do not infer production latency savings from task counts.

Worker success logs use `op=sandbox.write_files.completed` with
`operation_id`, `sandbox_id`, `file_count`, `size_bytes`, and `duration_ms`
(directory creation plus SDK writes, excluding queue/connection time).
Compare the same attachments and skills with the main-node flag on and off:
record preparation spans, `running → model_request_start`, queue wait,
connection time, and batch logs. Check contents and error recovery as well as
latency. The local integration fixture verifies 4 attachments plus one skill
with 20 files use 2 write work items instead of 24; it does not measure a real
OpenSandbox server.

## Current boundary

This repo now gives you a reproducible Linux validation path for the async
control plane. What it still does not ship as a turnkey binary is the final
provider-specific `on-work` implementation for production split mode.

That gap is intentional in the architecture: `main-node` owns durable work
assignment, while the worker-side `on-work` program owns actual sandbox
execution inside the isolated environment.
