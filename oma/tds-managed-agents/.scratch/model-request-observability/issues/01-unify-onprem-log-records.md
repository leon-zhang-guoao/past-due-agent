# 01: Unify on-prem backend log records

Category: enhancement
Status: ready-for-agent
Execution: done
Blocked by: None
Spec: ../spec.md

## What to build

Let operators read and filter Main-node and OMA-managed Agent runtime logs using one structured record shape and an explicit UTC timestamp, including local pretty output and model-provider diagnostics.

## Acceptance criteria

- [x] Machine-readable on-prem backend logs use JSON Lines with an ISO-8601 UTC `ts` field and consistent `level`, `msg`, service identity, and operation naming.
- [x] Pretty output preserves the same timestamp and record context as machine-readable output.
- [x] Main-node and OMA-managed Agent runtime log paths visible to the on-prem deployment do not emit unstructured plain-text records; migrate direct `console` output or route it through the canonical logger.
- [x] Provider fetch diagnostics use the canonical structured logger, include HTTP status and available rate-limit/request metadata, and do not emit provider response bodies.
- [x] Logger fallback and normal Node logger paths follow the same timestamp and field contract; error serialization retains useful error class/message details without serializing credentials.
- [x] This logging ticket introduces no REST, SDK, Agent configuration, or Builder MCP contract changes; additive Trajectory/SDK fields are scoped to Ticket 02.

## Verification

Test the Node logger and fallback logger output shape, timestamp parseability/UTC semantics, pretty presentation, and structured provider fetch outcomes using deterministic fetch responses. Audit Main-node and OMA-managed Agent runtime `console` call sites in the on-prem log path. Run affected observability and Agent/Main-node focused tests and type checks.

## Comments

- Follow-up scope audit on `f0756da`: remaining `console.*` sites under
  `apps/agent/src/runtime` occur in `session-do.ts`, `sandbox.ts`, and
  `turn-runtime.ts`, which implement the Cloudflare SessionDO/CloudflareSandbox
  runtime. Main-node selects harnesses through
  `apps/main-node/src/lib/node-harness-factory.ts` and runs them through its
  own `apps/main-node/src/lib/node-harness-runtime.ts`; Main-node does not import
  the Agent runtime classes above. These remaining calls are excluded Cloudflare
  paths under the approved on-prem scope; no migration was made.

- Closure evidence: [../evidence.md](../evidence.md).
