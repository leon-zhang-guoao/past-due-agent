# Built-in sandbox phase 1

This note freezes the first implementation slice for the default isolated
sandbox experience.

## Terms

- `Built-in sandbox`: platform-provided isolated sandbox capacity. It is the
  default environment for ordinary sessions when the caller does not choose an
  environment explicitly.
- `Self-hosted sandbox`: user-managed isolated sandbox capacity. Operators
  create an environment, mint an environment worker key, and run
  `apps/sandbox-worker` on their own OpenShell host.
- `Dedicated sandbox`: a future business/domain-specific pool. It is a product
  category on top of the same environment and worker model, not part of phase 1.

## Environment model

Phase 1 stores the sandbox ownership model in `EnvironmentConfig.config.kind`.
This avoids a schema migration and keeps existing environment rows compatible.

Supported phase-1 values:

- `built_in`
- `self_hosted`

`dedicated` remains reserved in the public type so later UI and routing work can
add it without renaming.

The legacy `config.type` field remains on the wire for existing clients. New
code should prefer `config.kind` for product semantics.

## Default routing

When `POST /v1/sessions` omits `environment_id` for a non-local-runtime agent,
the route now asks for the tenant's default built-in environment.

Selection rule:

1. Use the active environment where `config.kind === "built_in"` and
   `config.default === true`.
2. Otherwise use the first active environment where `config.kind === "built_in"`.
3. If no built-in environment exists, keep the previous behavior and return
   `400 environment_id is required for cloud agents`.

Explicit `environment_id` always wins.

## Deployment boundary

Built-in sandbox is still an isolated sandbox. It does not run inside the OMA
container. It is a platform-managed external sandbox pool, typically backed by
OpenShell/Podman on the same server for demo deployments or on separate hosts
for production.

Phase 1 intentionally does not auto-start sandbox workers and does not seed a
built-in environment. Those are separate operational tasks:

- seed/create the built-in environment
- run a sandbox-worker service for that environment
- optionally automate the worker process lifecycle

## Worker visibility

Environment workers authenticate with an environment key and poll:

```text
GET /v1/environments/{environment_id}/work/poll
```

Each successful authenticated poll updates a lightweight worker heartbeat row.
Console reads it through:

```text
GET /v1/environments/{environment_id}/workers
```

This is observational only. It proves that a worker process is connected to the
environment and shows its `worker_id`, supported `work_types`, last poll, last
assigned work item, and online/stale status. It does not deploy or start the
worker. Built-in sandbox still needs a worker process, but that worker may run
on the same host as OMA and connect over the same environment-key protocol.
