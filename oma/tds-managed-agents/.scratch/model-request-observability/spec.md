# On-prem Model Request Diagnostics and Trace Correlation

Status: implemented and locally verified, 2026-11-19; see [evidence](evidence.md).
Scope: on-premise Main-node and OMA-managed Agent runtime

## Problem Statement

Operators investigating model-related failures must compare Main-node process logs with the Session Trajectory. The records use different formats and timestamp representations, and provider fetch logs are plain text without a stable Session or model-request identifier. Although model request spans already appear in Trajectory, not every model call path has consistent structured diagnostics, and some useful provider error details are difficult to find or correlate.

This makes it harder to determine which provider request failed, how long it took, whether it produced a first token, what the provider returned as an error, and how that failure relates to the Session outcome. Main-node's current full LLM body retrieval path is unavailable on-prem, so the required evidence must not depend on full prompt/response capture.

## Solution

Give on-prem Main-node and OMA-managed Agent runtime logs a consistent, machine-readable format with an ISO-8601 UTC timestamp and stable correlation fields. Instrument every model request initiated by OMA's on-prem model call paths, including Session and internal/background calls.

For Session model calls, use the existing model request start event ID as the shared model request identifier across process logs and Trajectory. Keep provider error evidence in the matching Trajectory end event as a redacted, bounded summary. Process logs carry the same correlation identifiers and structured provider metadata without duplicating the error body. For calls without a Session, correlate start/end diagnostics with a stable operation ID.

Do not add complete prompts, successful model response bodies, or a new full-body storage facility to routine on-prem diagnostics. Preserve Console's existing Trajectory JSON download as the durable, Session-scoped evidence surface.

## User Stories

1. As an on-call operator, I want every Main-node log record to have the same structured fields and an explicit UTC timestamp, so that I can filter and order records reliably.
2. As an operator, I want local pretty logs to display the same timestamp and context as their machine-readable records, so that local and deployed troubleshooting use the same evidence.
3. As an operator, I want each model call to emit a structured start and terminal record with the same model request ID, so that I can identify calls that failed, timed out, or never completed.
4. As an operator, I want Session model call logs to include the Session ID and the ID of the matching Trajectory start event, so that I can move directly between process logs and the Session evidence.
5. As an operator, I want calls without a Session to carry a stable operation ID, so that internal Main-node model work remains traceable.
6. As an operator, I want model and provider identifiers on each model call record, so that failures can be grouped by deployment and provider.
7. As an operator, I want elapsed time and time-to-first-token information when available, so that I can distinguish provider latency from later harness work.
8. As an operator, I want successful model calls to record finish reason, token usage, and provider response ID when available, so that I can diagnose incomplete output and reconcile provider usage.
9. As an operator, I want provider HTTP status and provider request ID recorded on failed calls when available, so that I can search provider-side diagnostics.
10. As an operator, I want errors, timeouts, and aborts to end a model request trace with an explicit outcome, so that the trace does not leave an unexplained pending request.
11. As an operator, I want a bounded provider error summary stored on the matching Trajectory event, so that the Console Trajectory JSON retains the provider's useful failure explanation.
12. As an operator, I want the process log to reference that Trajectory event rather than duplicate the error body, so that logs and durable Session evidence remain linked without copying body content into multiple sinks.
13. As a security-conscious administrator, I want diagnostics to omit full prompts, successful response bodies, credentials, and unbounded provider error bodies, so that troubleshooting does not expand routine data exposure.
14. As a Session operator, I want to download a Trajectory JSON containing the model request IDs and available provider failure metadata, so that I can assemble the Session's evidence without relying on a separate full-body store.
15. As a maintainer, I want model calls made by Default, DeepAgents, Strands, compaction, outcome evaluation, tool summarization, and Main-node internal/background features to follow the same diagnostic contract, so that failures do not disappear at less common call sites.
16. As a maintainer, I want calls made by scheduled, integrated, delegated, and evaluation Sessions to retain their Session and model request correlation, so that these execution paths remain diagnosable.
17. As an operator, I want historical Trajectories without newer provider metadata to remain readable, so that existing Session evidence remains compatible.
18. As an SDK user, I want the TypeScript SDK's Trajectory event types to expose any additive diagnostic fields, so that I can inspect the same evidence without untyped casts.

## Implementation Decisions

- Use one canonical structured log record contract for on-prem Main-node and OMA-managed Agent runtime output. Machine-readable records use JSON Lines and an ISO-8601 UTC `ts`, with consistent `level`, `msg`, service identity, operation name, and context identifiers. Pretty output is a presentation of this record and does not redefine its fields.
- For Session model calls, the shared correlation key is the ID of `span.model_request_start`; process logs expose it as `model_request_id`, and the corresponding end event continues to identify it with `model_request_start_id`. Include `session_id` in both log records and the Session trajectory.
- For model calls without a Session, use a caller-provided stable `operation_id` and a distinct model request ID. The operation name identifies the internal feature; do not fabricate a Session ID or Trajectory.
- Emit structured `start` and terminal `end` records for each provider request. The terminal record includes outcome, monotonic elapsed duration, time to first token when available, model/provider identity, finish reason, usage, and provider response/request identifiers when available. Non-streaming calls may omit first-token timing.
- Keep the existing Session event vocabulary and add only optional, additive provider diagnostics to `span.model_request_end`, including provider HTTP status and provider request ID where available. Preserve the existing `model_request_start_id`, usage, finish reason, and bounded error message behavior. Ensure all relevant harness and helper model calls produce the same pairing semantics.
- Keep a maximum 500-character, redacted provider error summary in the matching Trajectory end event. Extract known provider error code/type/message fields when possible; redact credentials and recognized sensitive values before truncating. Do not store the raw, unbounded error response body.
- Structured process logs carry correlation IDs and provider status/request identifiers plus error category/message as safe metadata; they do not copy the provider response body. Remove the uncorrelated plain-text provider body preview.
- Do not introduce full prompt or successful model response capture for on-prem. Do not add a storage bucket, retention policy, or new body-fetch behavior as part of this effort.
- Preserve old event and log readers' compatibility where applicable. Historical Session events without optional provider fields remain valid and continue to render; no data migration is required.
- The additive Trajectory event fields are part of the public REST response. Update discoverable SDK types and coverage with the API type change, run the REST/SDK contract review through the real Node route, and include the required SDK changeset if SDK source changes.
- Builder MCP decision: **no tool change**. Runtime tracing and Session evidence retrieval are Operator/Console concerns; Builder MCP configures, validates, and publishes Agents and does not need a new tracing tool.
- Keep Cloudflare `apps/main` out of scope. No deployment or data migration is implied.

## Testing Decisions

- Test external behavior at the shared model request diagnostics contract using injected provider, clock, and logger boundaries. Verify the emitted structured fields, UTC timestamp format, matching start/end IDs, duration, first-token timing, token usage, provider metadata, and safe error summaries for success, failure, timeout, and abort cases.
- Use deterministic provider responses, including HTTP failures with request IDs, sensitive fields, malformed error payloads, oversized error bodies, network failures, and a stream that stalls or aborts. Verify the end event always closes the started request and no request or successful response body appears in routine logs.
- Exercise an on-prem Agent Session through the Main-node entry point and read the persisted events and `/v1/sessions/:id/trajectory` response. Assert that structured logs, start/end events, the downloaded Trajectory JSON, and Console's existing JSON export identify the same model request. Include a pre-change historical event without optional provider fields.
- Exercise a representative Main-node internal model call through its real service entry point and verify operation-level correlation when no Session exists.
- Audit and cover the shared contract across Default, DeepAgents, Strands, compaction, outcome evaluation, tool summarization, scheduled/background work, delegation, and evaluations. Reuse existing harness model observer, provider, event persistence, and Trajectory tests as prior art; mocks must not replace the Node event store or Trajectory serializer in the integrated Session case.
- Verify REST and SDK alignment for additive event fields with an SDK call against the actual Node HTTP route, production-relevant service validation enabled, generated type freshness, SDK build/type checks, and affected route tests. Builder MCP remains unchanged; verify that no existing Builder tool contract was altered.
- Run affected Agent and Main-node type checks and focused suites, then broader relevant on-prem checks as appropriate. Record any unavailable runtime or provider verification separately; do not treat an unrun check as passing.

## Out of Scope

- Cloudflare `apps/main` parity or Workers logging changes.
- Complete prompt or successful response-body logging, a new on-prem LLM body store, and changes to the Cloudflare R2 body logging feature.
- Console log search, filtering, or display redesign. The existing Trajectory JSON download is the evidence surface.
- External models called entirely by third-party/local ACP harnesses, arbitrary child processes, and provider logs outside OMA's execution boundary.
- Changes to Agent model selection, provider retry policy, timeout budgets, Session retention, or data migration.
- Production deployment and live provider verification.

## Further Notes

### Impact analysis

| Path | Expected impact |
|---|---|
| Console and REST | Existing Session Trajectory endpoint and JSON download expose additive optional model diagnostic fields. No new route is needed. Existing UI behavior should remain usable with old events. |
| TypeScript SDK | Public Trajectory event DTOs need the additive fields and matching route coverage; changes to SDK source require a changeset. |
| Builder MCP | No tool change. Its Agent configuration/publication role does not include Operator Session tracing. |
| Platform-owned Agents and document extraction | These Session paths use shared on-prem model call instrumentation. Verify a platform-owned/document Agent representative flow so internal Session creation is not missed. |
| Agent Packages and package testing | Package executions using OMA-managed on-prem harnesses inherit the diagnostic contract. Package publication semantics do not change. |
| Schedules, background work, integrations, and evaluations | Session-based model requests use Session correlation; Main-node internal model calls use operation correlation. Verify representative background and evaluation paths. |
| Delegation | Child Session calls retain their own Session and model request IDs; parent/child event streams remain distinct. Verify a representative delegated call. |
| Local runtimes | OMA-managed on-prem model calls follow this contract. External runtimes that issue provider calls outside OMA do not expose those provider requests to OMA instrumentation. |
| Historical data, resume, and retention | Existing events lacking optional diagnostic fields remain readable and resumable. New error summaries use the existing event log retention/deletion boundary; no separate data lifecycle is added. |
| Cloudflare | Excluded by the on-prem execution boundary. |

The public contract mapping is additive fields on existing model span events in the existing Trajectory response; there is no new REST method or request. Complete the mandatory SDK consistency review and real Node route verification before implementation is declared complete.
