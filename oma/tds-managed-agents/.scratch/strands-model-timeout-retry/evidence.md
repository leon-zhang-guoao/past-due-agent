# Strands model timeout retry

Candidate: working tree on `82b87a6`. Scope: the opt-in main-node Strands pilot
and the shared provider's Azure cancellation forwarding. The pilot bounds each
model step, including retry backoff, rather than the entire Session turn.

## Impact

| Path | Effect and coverage |
| --- | --- |
| Console, API, SDK and Builder MCP | The existing Session spans and errors carry the result. No route, payload, Agent schema or Builder tool changes. |
| Existing Agent versions, Session snapshots and recovery | Server config selects the policy each time the Node factory builds a Strands harness. Existing snapshots need no migration. The retry reuses projected messages and does not replay completed tool calls. Session retention and deletion are unaffected. |
| Workflow, scheduled and background turns, Package test Sessions and evaluation executor turns | Agent turns that go through the same main-node factory receive the same opt-in policy when they select Strands. No changes to their scheduling, publication or run state. These individual entry points were not replayed. |
| Delegation | Node's thread executor uses the same harness factory. The existing Strands suite exercises delegation. |
| Platform Agents, document extraction, evaluation judges, and other runtimes | Model calls outside the Strands adapter do not enter the pilot. Provider consumers using Azure Request objects inherit cancellation forwarding, including callers outside the pilot. Cloudflare's Strands registration has no pilot setting. |
| MCP and other integrations | The model request retry sees the already completed tool result. It does not reschedule a tool call. The Node Strands integration fixture verifies one MCP execution. Azure and compatible Responses are exercised at the provider boundary. |

## Reproduction and verification

- Before the fix, deterministic tests for stalled stream reads and stalled final
  steps did not settle at the test deadline. An actual loopback Responses request
  returned a retryable 504 with budget remaining and failed after one attempt.
  The loopback stalled Responses test already passed.
- After the fix, the same timeout and 504 probes passed. A non-cooperative read
  or final steps promise ends the model operation at its total deadline with one
  attempt. A second 504 ends the operation without a third request.
  Delayed cleanup blocks the replacement until the iterator closes. If cleanup
  is still pending at the total deadline, the step ends without a replacement.
- From `apps/main-node`,
  `./node_modules/.bin/vitest run --config vitest.config.ts test/strands-context.test.ts test/model-cards-responses.test.ts --maxWorkers=1`
  passed 29 tests. Loopback coverage checks request body equality and confirms
  the stalled connection closes before the replacement arrives. Neighboring
  tests cover output and cancellation guards, disabled and invalid pilot
  configuration, one attempt for a 429 under the pilot, tool result persistence
  and Azure cancellation.
- `pnpm --filter @open-managed-agents/main-node typecheck` and
  `git diff --check` passed.
- No deployment or data migration. Live gateway retry behavior, billing and
  concurrent production completion rates remain unverified.

## Related model diagnostics and budgets

- The shared catalog now recognizes GPT-5.6 and Gemini 3.8 Flash. Agent
  metadata overrides still apply. This affects budget resolution in Default,
  Strands, and DeepAgents, including turns that use existing Session snapshots.
- For plain Strands stream errors, the existing model span and Session error
  carry a diagnostic message and provider code when available. Error objects
  already classified by the provider retain their existing handling. Raw
  upstream message text from plain objects is excluded from the events.
  Retry eligibility is unchanged for stream errors with provider codes.
- The same two-suite command above passed 34 tests with the model diagnostics
  and catalog changes included. The Responses regression fixtures reproduced
  `[object Object]` before the fix, then verified that server and context error
  codes survive and that recognized rate limits remain classified. Main-node
  type checking and `git diff --check` passed.
