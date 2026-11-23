# 02: Link Session model requests to Trajectories

Category: enhancement
Status: ready-for-agent
Execution: done
Blocked by: 01
Spec: ../spec.md

## What to build

Let operators follow an on-prem Agent Session model request from structured runtime logs to its persisted Trajectory event and back, including provider errors and timing.

## Acceptance criteria

- [x] Default, DeepAgents, and Strands primary Session model requests emit structured start and terminal records with the same `model_request_id`; it equals the matching `span.model_request_start.id` and end event's `model_request_start_id`.
- [x] Start and terminal log records include `session_id`, model/provider identity, operation name, and ISO UTC timestamps. Terminal records include outcome and elapsed time, plus time-to-first-token, usage, finish reason, and provider response/request identifiers when available.
- [x] Success, provider error, network failure, timeout, and abort each close the request trace exactly once. Failure end events preserve useful error class/category, HTTP status, provider request ID, and provider error code/message when available.
- [x] The matching Trajectory end event contains optional typed provider HTTP status/request ID/error code metadata and a redacted provider error summary capped at 500 characters. It contains no complete prompt, successful response, or unbounded error body.
- [x] Structured process logs refer to the Trajectory event through Session and model request IDs and do not duplicate its error body summary.
- [x] Historical events missing the new optional fields continue to load and render. Console's existing Trajectory JSON download includes new fields without requiring a new endpoint or UI workflow.
- [x] The actual Node REST route and TypeScript SDK expose the same event fields; generated SDK types are current, relevant SDK route tests pass, and the SDK changeset is included.
- [x] REST/SDK consistency is reviewed for the additive public Trajectory event contract. Builder MCP decision is recorded as **no tool change**, with its configuration/publication boundary as rationale.

## Verification

Use deterministic provider failures and success streams through the on-prem Session harness, real Node event persistence, the Trajectory builder, and the existing Console JSON export. Fetch the Trajectory through the real Node HTTP route and SDK with production-relevant service validation enabled. Cover legacy events without new fields. Run focused Default, DeepAgents, Strands, event-store, Trajectory, route, SDK generation/build/type and relevant type checks.

## Comments

- Implementation candidate adds typed provider HTTP status, request identifiers,
  error code and class fields to `span.model_request_end`; shared observer
  summaries extract known structured provider fields, redact credential-like
  values, cap summaries at 500 characters, and discard unstructured bodies.
- Default, DeepAgents and Strands Session paths now carry Session/model request
  IDs in structured start/end logs. Unknown provider identity stays `unknown`;
  adapters use the resolved model's provider field when it exists. Logs include
  elapsed/first-token timings and usage, including cache usage when available.
- REST/SDK contract mapping: existing `GET /v1/sessions/:id/trajectory` returns
  the additive event fields unchanged; SDK `SessionsResource.trajectory()` uses
  that route and generated `SpanModelRequestEndEvent` types expose the fields.
  Builder MCP decision: **no tool change**, because this is Operator Session
  evidence and does not change Builder configuration/publication tasks.
- Evidence on the candidate branch: `apps/main-node/test/model-request-observer.test.ts`
  covers matching IDs, timing/usage, provider status/request IDs, credential
  redaction, 500-character cap, body omission and exactly-once closure;
  `apps/main-node/test/sdk-session-contract.test.ts` exercises additive fields
  through the actual Node Hono route and SDK; focused Default/Strands tests cover
  their error and pairing paths. Final focused run: 82 passed, 1 skipped across
  four suites.
- Additional integrated boundary case in `apps/main-node/test/sdk-session-contract.test.ts`:
  SDK Session creation uses the Node route and real `SessionService`; the shared
  model observer broadcasts into the production `SqlEventLog`; actual
  `NodeSessionRouter.getTrajectory` builds the persisted Trajectory; and the
  SDK retrieves it through the Node Hono route. The test confirms the generated
  start event ID equals the persisted end event's `model_request_start_id`,
  provider metadata survives, and a legacy end event without optional fields
  remains readable. Suite result: 27 passed, 1 skipped.
- `scripts/generate-sdk-wire-types.mjs --check`, SDK `tsc`, and Main-node `tsc`
  passed. Agent-wide `tsc` remains blocked by existing errors outside this
  change (`session-do.ts` tool-result event typing and WebCrypto types under
  the installed TypeScript/lib combination). Offline dependency installation
  could not complete because the local pnpm mirror lacks metadata for
  `@astrojs/markdown-remark`; temporary dependency links were rewired to this
  worktree for focused checks and removed before commit.
- DeepAgents primary model-adapter boundary is now exercised in
  `apps/main-node/test/observed-model-call.test.ts`: deterministic successful
  and failing `MockLanguageModelV3` calls run through `DeepAgentsModelAdapter`,
  broadcast into the real Node SQLite `SqlEventLog`, and assert paired Session
  start/end events and matching structured log IDs/outcomes. Console export
  audit: `apps/console/src/pages/session-detail/Trajectory.tsx` derives download
  contents from `JSON.stringify(trajectory, null, 2)` and places those bytes in
  the downloaded JSON Blob. Thus additive Trajectory properties are retained by
  the existing export path without an endpoint or UI change. No additional
  Console test was added because this serializer is the direct pass-through.
- Closure evidence: [../evidence.md](../evidence.md).
