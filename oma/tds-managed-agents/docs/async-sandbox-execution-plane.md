# Async sandbox execution plane (main-node)

This is the on-prem execution architecture for Managed Agents. `main-node`
is the control plane and isolated sandbox workers are the execution plane.
They may run on one server for development, but production should place them
on separately managed hosts or clusters.

## Topologies

### Embedded development

```text
client -> main-node -> Environment Work queue -> embedded worker
                                                -> managed sandbox provider
```

Set:

```bash
OMA_EXECUTION_MODE=embedded
SANDBOX_PROVIDER=subprocess       # trusted local development only
OMA_ALLOW_UNSAFE_SANDBOX=1        # explicit opt-in when NODE_ENV=production
```

The embedded worker uses the same poll, ack, heartbeat, stop and fencing code
as an external worker. The difference is deployment, not session semantics.

### Split production

```text
                              environment-scoped HTTPS
client -> main-node/Postgres <--------------------------- sandbox worker fleet
           control plane       poll/ack/heartbeat/stop       | general pool
                                                           | dedicated pool
                                                           v
                                                    isolated sandboxes
```

Set `OMA_EXECUTION_MODE=external` on every main-node replica. A sandbox fleet
runs `apps/sandbox-worker` with an environment-scoped key. In the native
OpenShell path, that worker directly owns create/attach/checkpoint calls and
is the only OMA process that needs the OpenShell CLI or Podman access.

Repository assets for Linux validation:

- [async-sandbox-linux-runbook.md](./async-sandbox-linux-runbook.md)
- [apps/sandbox-worker/.env.example](../apps/sandbox-worker/.env.example)
- [scripts/smoke-external-worker.sh](../scripts/smoke-external-worker.sh)
- [scripts/mock-on-work.mjs](../scripts/mock-on-work.mjs)

Production requirements:

- Postgres shared by all main-node replicas.
- TLS between sandbox workers and main-node.
- One environment worker key per pool; revoke it when a pool is retired.
- An isolated provider with durable attach. `subprocess` is rejected in
  production embedded mode unless the unsafe override is explicit.
- A stable `PLATFORM_ROOT_SECRET` or `BETTER_AUTH_SECRET`; work capability
  secrets are AES-GCM encrypted at rest with a dedicated derivation label.
  Production fails closed when neither is set, unless
  `OMA_ALLOW_UNSAFE_SANDBOX=1` is explicitly set for local-only demos.
- Shared/object-backed workspace and memory storage where a worker can move
  between hosts.

## Session assignment lifecycle

1. Session creation becomes durable, including initial resources.
2. main-node idempotently enqueues one active session work item.
3. A worker polls its environment and receives the work plus a scoped secret.
4. The worker acknowledges the assignment and receives the next
   `lease_epoch`.
5. The worker sends a conditional initial heartbeat using `NO_HEARTBEAT`.
6. The worker opens the session sandbox and processes durable inputs.
7. Background heartbeats extend the lease while model/tool work is running.
8. On idle, the worker checkpoints and releases the sandbox owner.
9. main-node stops the work item. A later user event creates a new assignment
   and attaches the same durable sandbox handle where supported.

Conditional heartbeat updates use the previous heartbeat timestamp plus
`lease_epoch` as CAS preconditions. The sandbox owner fencing token is
`work_id:lease_epoch:worker_id`, so a stale worker cannot checkpoint, release,
or force-stop a replacement sandbox after the work row is reclaimed.

## Worker API

Worker endpoints are outside tenant/operator authentication and accept only a
hashed, environment-scoped key:

```text
GET  /v1/environments/:environmentId/work/poll
POST /v1/environments/:environmentId/work/:workId/ack
POST /v1/environments/:environmentId/work/:workId/heartbeat
POST /v1/environments/:environmentId/work/:workId/stop
```

Required headers are `x-api-key`, `anthropic-worker-id`, and the
managed-agents beta header used by the client. Operator-authenticated
endpoints mint/list/revoke worker keys and request work stop under
`/v1/environments/:environmentId`.
Heartbeat requests include `lease_epoch` in the query string; worker stop
requests include `lease_epoch` in the JSON body.

Example external worker configuration:

```bash
OMA_BASE_URL=https://oma-control.internal
OMA_ENVIRONMENT_ID=env_general_linux
OMA_ENVIRONMENT_KEY=oma_env_...
# Compatibility alias only:
# OPENMA_ENVIRONMENT_KEY=oma_env_...
OMA_WORKER_NAME=sandbox-node-07
OMA_WORKER_RUNNER=openshell
SANDBOX_PROVIDER=openshell
OPENSHELL_GATEWAY=local
OPENSHELL_IMAGE=ant-worker:1.9.2
OPENSHELL_POLICY=/opt/openma/policies/base-policy.yaml
# Optional, runs inside the sandbox image:
OMA_SANDBOX_COMMAND_JSON='["/opt/openma/bin/session-run","--once"]'
OMA_WORK_HEARTBEAT_INTERVAL_MS=15000
OMA_WORK_LEASE_TTL_SECONDS=60
OMA_ASYNC_RECONCILE_INTERVAL_MS=5000
```

This configuration belongs to the sandbox worker host or worker service
definition, not the shared `main-node` container environment. The worker
authenticates with an environment-scoped worker key, not the tenant/operator
`OMA_API_KEY` (and there is no worker-side `OPENMA_API_KEY` in this flow).
`OPENMA_ENVIRONMENT_KEY` is accepted as a compatibility alias,
but `OMA_ENVIRONMENT_KEY` remains the canonical name.

`OMA_SANDBOX_COMMAND_JSON` is a JSON argv array, not a shell command. It runs
inside the OpenShell sandbox with these variables:
`OMA_WORK_ID`, `OMA_WORK_SECRET`, `OMA_SESSION_ID`, `OMA_ENVIRONMENT_ID`, and
`OMA_WORKER_ID`; `OMA_WORK_JSON_BASE64` contains the complete assignment.

When `OMA_SANDBOX_COMMAND_JSON` is omitted, session creation still provisions
the durable OpenShell sandbox. This is the current prepare-only seam. Moving
the model/harness turn loop to a remote Brain Worker requires the separate
HarnessRuntimeClient RPC milestone; it must not be confused with sandbox
provisioning. `OMA_ON_WORK_JSON` remains only as a legacy host-command smoke
hook and does not provide isolation.
Selecting that hook requires the explicit
`OMA_WORKER_RUNNER=host-command` unsafe mode.

The repo ships `scripts/mock-on-work.mjs` for control-plane smoke tests. It is
not a real session runner; use it only to validate worker auth and lease flow.

## Managed sandbox provider contract

Providers implement:

```text
create -> serialized handle
attach(handle) -> executor
health(handle)
checkpoint(handle)
restore(checkpoint, next generation)
destroy(handle)
```

The handle, checkpoint and current owner token live in
`managed_sandbox_leases` with revision-based CAS. `OpenShell` is the first
durable-attach adapter. Existing factory adapters use a compatibility provider
that is suitable for embedded development but declares `durableAttach=false`.
This capability declaration is enforced by the production safety gate.

Workspace backup remains a provider-independent orchestration layer. A
provider may support durable attach without a native checkpoint API; OpenShell
currently has this shape.

## Failure behavior

| Failure | Result |
|---|---|
| Worker dies before ack | `starting` assignment is reclaimed after timeout |
| Worker dies after heartbeat | assignment is reclaimed after lease expiry |
| Two workers ack the same item | one atomic update wins; the other gets conflict |
| Stale heartbeat | precondition failure; stale worker aborts |
| Stale worker release | `lease_epoch` mismatch; stop/release is fenced |
| Stop during long input | background heartbeat sees `stopping`; run signal aborts |
| Stop before first heartbeat | reconcile reaps the `stopping` row after the reclaim window |
| Worker restarts | durable handle health-checks, then attaches |
| Sandbox disappeared | restore checkpoint when supported, otherwise create next generation |
| Session delete | work is force-stopped, control plane takes the sandbox fence, then destroys |

## Current recovery guarantee

User messages are claimed durably before harness execution. A completed claim
is never processed twice. If a worker lease is lost while an input is still
`claimed`, the async reconcile loop marks the claim `released`; a replacement
lease can then claim the same durable event and rebuild state from the event
log. Harness-level side effects remain governed by the append-only event log
and session recovery path.

## Migration

The generated Node SQLite and Postgres migrations add:

- `environment_work_items`
- `environment_worker_keys`
- `session_execution_inputs`
- `managed_sandbox_leases`

The `environment_work_items.lease_epoch` migration fences reclaimed work rows.

`legacy` remains available as a rollback switch:

```bash
OMA_EXECUTION_MODE=legacy
```

It restores request-path harness execution and should be treated as a temporary
compatibility mode, not the target production architecture.
