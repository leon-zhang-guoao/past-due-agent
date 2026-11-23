# 04: Correlate Main-node internal model calls

Category: enhancement
Status: ready-for-agent
Execution: done
Blocked by: 01
Spec: ../spec.md

## What to build

Let operators trace Main-node internal and background model requests that run without an Agent Session, using structured diagnostics tied to the owning operation.

## Acceptance criteria

- [x] Every in-scope Main-node internal model request emits a structured start and terminal record with the same model request ID and a stable caller-provided `operation_id`.
- [x] Records include service and operation names, model/provider identity, ISO UTC timestamps, elapsed duration, and provider response/request identifiers and usage when available.
- [x] Errors, network failures, timeouts, and aborts emit a terminal outcome with status/category/message metadata and do not leave an unpaired start record.
- [x] Calls without a Session do not fabricate a Session ID or Trajectory reference; diagnostics remain traceable within their background or internal operation.
- [x] Routine logs omit full prompts, successful response bodies, and provider error response bodies.
- [x] Cover representative synchronous Main-node model call paths through real service entry points; the audited call graph has no separate no-Session background model invocation. Scheduled Agent work enters the Session runtime. No Session creation, REST API, SDK, or Builder MCP behavior changes.

## Verification

Exercise representative Main-node internal model operations with a deterministic provider and capture canonical logs. Assert stable operation/model request IDs, matching start/end records, timing, provider metadata, and safe failure behavior. Run focused Main-node tests and type checks; audit all Main-node model invocation call sites for consistent instrumentation.

## Comments

- Scope audit: Main-node currently has six request-driven internal model
  invocation sites, all in `apps/main-node/src/index.ts`: Ask OMA read intent
  classification, Ask OMA evaluation comparison, preflight model probe, Ask OMA
  Builder evidence answer, Builder improvement suggestion, and Builder
  improvement retest. The model-card connectivity/Decisions probes in
  `apps/main-node/src/routes/model-cards.ts` are configuration-time provider
  probes, not a scheduled/background Agent work lane. Repository search found
  no separate scheduled/background model invocation without a Session: scheduled
  Agent work starts its Session runtime and therefore has a Session ID. The
  no-Session background sub-criterion is N/A based on this call-path audit; no
  Session ID is fabricated. No REST, SDK, or Builder MCP contract changes.
- Verification evidence, including the actual model-card probe route test and
  checks blocked by the local dependency environment, is in [../evidence.md](../evidence.md).
