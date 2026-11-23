## Problem Statement

Strands Sessions sometimes receive a model token and then stall until the five-minute request deadline. The model request ends with a timeout and the Session emits `session.error`, even when it produced no normal `agent.message` and invoked no tool. The current retry guard treats any model output as committed, so these interrupted requests cannot recover automatically.

## Solution

Within the Strands harness, retry one timed-out model step when an initial token was observed but the failed attempt did not publish user-facing text or begin a tool call. Keep the existing five-minute total request budget, include retry backoff and replacement attempt within it, and stop immediately on user cancellation. Default and DeepAgents harness behavior remains unchanged.

## User Stories

1. As a Session user, I want a transient timeout after an initial model token to receive one automatic recovery attempt, so that a temporary stream stall does not immediately fail my turn.
2. As a Session user, I want already published response text preserved without replay, so that recovery does not duplicate visible output.
3. As a Session user, I want a model step that began a tool call to avoid automatic replay, so that tools with side effects are not invoked twice.
4. As an operator, I want every attempt represented by its own model request spans, so that I can distinguish the failed attempt from the recovery attempt.
5. As an operator, I want the five-minute model request budget to include retry delay and the replacement attempt, so that a stalled Session remains bounded.
6. As a maintainer, I want the recovery policy confined to Strands, so that Default and DeepAgents retain their current behavior.
7. As a Session user, I want explicit cancellation to stop both the active attempt and pending retry, so that cancellation remains prompt.

## Implementation Decisions

- Keep retry orchestration in the Strands model adapter's stream boundary. Do not change Default or DeepAgents retry paths.
- Distinguish the diagnostic first-token signal from committed side effects. A non-empty text delta published through the Strands event bridge commits the attempt. A tool input start, tool input delta, or completed tool call commits the attempt. Internal reasoning output alone does not commit user-facing response text.
- Permit at most one retry for a timeout after an initial token when no commit signal occurred. Also preserve the existing pre-first-output timeout and retryable 504 behavior.
- Cancel and close the failed provider stream before opening the replacement. Reuse the same model-step messages and completed tool results. Do not replay completed tool calls.
- Use the existing five-minute total deadline for the step, including backoff and replacement. Do not add a new user-facing or organization-level setting in this change.
- Emit separate start, first-token and end spans for each model request attempt. The final Session error should represent the terminal failure after recovery is exhausted.
- No REST, SDK, Agent schema, Console or Builder MCP contract changes.

## Testing Decisions

- Test observable behavior at the highest existing seam, the Node Strands harness with its model adapter and event bridge. Use a model stream that emits a first token and then times out, and assert a second model request occurs only when no response text or tool call was published.
- Assert no retry when a text delta was broadcast, tool input began, or the user cancelled. Assert completed earlier tool calls are not rerun and their results remain in the replacement prompt.
- Test that attempt spans have distinct request IDs and that the final session outcome is success after recovery or one terminal error after the single retry fails.
- Reuse the prior art in the Strands context and model-card Responses tests, including the loopback Responses fixtures for cancellation and bounded retry behavior.
- Run the focused Strands tests, related Responses tests, main-node typecheck and `git diff --check`. The loopback boundary requires permission to bind a local port in the test environment.

## Out of Scope

- Changing the five-minute deadline or retrying multiple times.
- Automatic retry after user-facing text has been published or a tool call has started.
- Fallback to another model or deployment.
- Changes to Default, DeepAgents, Cloudflare runtime, gateway configuration, provider quota policy, Session APIs, or model capability settings.
- Proving live gateway or Azure recovery rates. Deployment verification remains separate.

## Further Notes

The supplied trajectory showed `span.model_first_token`, followed by `span.model_request_end` with timeout and a terminal `session.error`, without a normal `agent.message` or subsequent tool call. The first-token span is diagnostic evidence, not proof that a user-facing message was delivered. The Node Strands event bridge broadcasts text chunks as they arrive, so retry eligibility must use the text/tool side-effect boundary rather than the span alone.
