# 03: Trace Session helper model calls

Category: enhancement
Status: ready-for-agent
Execution: done
Blocked by: 02
Spec: ../spec.md

## What to build

Let operators trace model requests made by Session helpers such as compaction, outcome evaluation, and tool summarization with the same Session-linked diagnostics used by the primary harness call.

## Acceptance criteria

- [x] Session-associated helper model requests use the canonical structured start/end contract and correlate to their Session and a unique model request ID.
- [x] Helper request spans and terminal provider metadata are persisted in the Session Trajectory so Console's existing JSON export can show the evidence chain.
- [x] Failure, timeout, and abort paths close their spans and retain only the bounded, redacted provider error summary in Trajectory; routine process logs contain IDs and metadata, not body content.
- [x] Existing helper-specific attribution, usage accounting, and event semantics remain correct and do not double-count model usage when standard spans are added.
- [x] Verify representative on-prem compaction and the configured tool-summarization helper path, including helper failure. Confirm the historical no-helper-field compatibility case through Ticket 02's legacy Trajectory coverage. Record outcome-evaluation as unaffected because the only Session supervisor call path is Cloudflare `SessionDO`, which is outside the approved on-prem scope.
- [x] No full prompts or successful model response bodies are added to routine logs or on-prem storage.

## Verification

Run deterministic helper model calls through their real Node Agent Session paths and inspect persisted events, usage projections, and fetched Trajectory JSON. Include failure/timeout handling and ensure existing evaluation and tool helper behavior remains intact. Run affected Agent, Main-node, and Trajectory focused tests and type checks.

## Comments

- Implemented standard request spans for Default compaction strategies, Default context-budget summarization, and the existing auxiliary `web_fetch` summary path. Existing `span.compaction_summarize_*` and `aux.model_call` attribution events remain in place. Helper summary calls produce one `span.model_request_end`; Node usage/trajectory aggregates consume that event once, while the legacy helper events are not part of those aggregates.
- Verification: `apps/main-node/test/observed-model-call.test.ts` runs real `SummarizeCompactionStrategy` against `MockLanguageModelV3`, persists through real `NodeHarnessRuntime` + SQLite `SqlEventLog`, and reads it through `buildTrajectory`; a second test executes `web_fetch` with a deterministic failing auxiliary provider and checks bounded redacted trajectory metadata plus preserved `aux.model_call`. `model-request-observer.test.ts` and `tool-history-pairing.test.ts` cover success/error/abort pairing and compaction request semantics.
- Checks: Main-node focused suites (`observed-model-call`, `model-request-observer`, `tool-history-pairing`) passed 17/17; Main-node TypeScript check passed. Agent TypeScript check still reports existing `findLast`/`findLastIndex`/`toReversed` library-target errors and `SessionDO` tool-result event-shape errors. The expanded neighboring-suite run reported 66 passed / 11 failed. All 11 failures were reproduced unchanged from a clean source export of parent commit `da2abe9`, so they predate Ticket03: eight existing diagnostics/provider-error assertion mismatches (two Responses rate-limit cases classify as `harness_turn_failed`; six large-result cases fail `instanceof` checks for named provider error classes) and three HTTP-bound tests blocked by sandbox `listen EPERM` on `127.0.0.1`. They are not counted as passes and were left unchanged as unrelated baseline failures.
- Scope audit found no Node Session outcome-evaluation model call: `runOutcomeSupervisor` is called only from `apps/agent/src/runtime/session-do.ts` (Cloudflare `SessionDO`, out of scope), and the standalone `evaluateOutcome` has no callers. The Node `buildTools` entry points also do not currently pass `auxModel`; the configured helper seam is tested directly, while there is no current Node Session setup to exercise it. These paths are recorded as unaffected within the approved on-prem scope; no runtime behavior was added to enable them.
- Closure evidence: [../evidence.md](../evidence.md).
