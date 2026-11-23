# Implementation evidence

Candidate: `codex/observability-review-fixes` at `d7d3728`, plus the pending
`Error.name` redaction/cap change and regression assertion in
`packages/observability`. Scope is on-prem Main-node and OMA-managed Agent
runtime only.

## Behavior and entry points

- Canonical Node logger and fallback logger tests cover JSONL records, UTC
  timestamps, pretty output, serialization, and provider fetch diagnostics.
  The observability package suite previously passed 19 tests; the logger suite
  passed 4/4 after review fixes.
- Session model request coverage spans Default, DeepAgents, Strands, helper
  calls, provider failures, timeouts/abort pairing, and persistence. The
  integrated SDK/Node route test creates a Session through the actual route,
  writes through `SqlEventLog`, builds the persisted Trajectory, then fetches it
  through the SDK. It verifies shared start/end IDs, provider metadata, and a
  historical event without optional fields. Suite evidence recorded by Ticket
  02: 27 passed, 1 skipped for the integrated boundary; focused multi-suite run
  82 passed, 1 skipped.
- DeepAgents adapter boundary exercises success and failure with a deterministic
  model against the real SQLite event log and Trajectory builder (7/7 after the
  portability correction). Helper path tests preserve `aux.model_call` and
  verify a bounded/redacted error summary without duplicating a span.
- Console export audit at
  `apps/console/src/pages/session-detail/Trajectory.tsx` confirms the existing
  JSON download serializes the full Trajectory object, so additive fields pass
  through without a Console workflow change.
- Ticket 04 instruments all six request-driven Main-node internal model call
  sites and the model-card probe routes. The deterministic
  `POST /v1/model_cards/probe` route test exercises a local provider. The audit
  found no no-Session scheduled/background model call: scheduled Agent work
  enters the Session runtime. No Session ID or Trajectory reference is invented
  for internal calls.
- REST/SDK review confirmed the existing trajectory method carries additive
  event fields. SDK wire generation check, SDK typecheck, Main-node typecheck,
  and focused Main-node tests passed in prior verification runs. The SDK
  changeset is `.changeset/tidy-model-requests.md`. Builder MCP is unchanged.
- Review follow-up hardens `normalizeErr` and `errFields` against a mutable,
  oversized `Error.name`, with a regression assertion for bearer/API-key
  redaction and the 200-character cap. The final new regression test could not
  be run in this environment: invoking the workspace test command triggered
  pnpm's workspace lockfile supply-chain verification, which tried to reach
  `registry.npmjs.org`; network access is unavailable. Its source and diff were
  inspected, and `git diff --check` is recorded separately below.

## Other checks and limits

- Review-fix suites recorded: Main-node internal diagnostics 2/2; observability
  middleware 6/6; portable DeepAgents adapter 7/7. Temporary dependency links
  used for those focused runs were removed.
- A broader Agent suite reported 66 passed / 11 failed. All 11 were reproduced
  on clean baseline `da2abe9` (eight existing diagnostic/provider-error
  assertions and three loopback `listen EPERM` failures); they are not counted
  as passes. Agent typecheck remains blocked by pre-existing event typing and
  WebCrypto library-target errors.
- `git diff --check` passes for the final working diff. No production deploy,
  live provider verification, data migration, or retention change was performed.
- Impact review: public REST event fields are additive and optional; SDK DTOs
  and generated types are updated. Historical events remain readable. Builder
  MCP, Cloudflare execution, and full prompt/success response storage remain
  outside this on-prem scope.
