# 01: Retry Strands timeout after an uncommitted first token

**What to build:** A Strands Session recovers from a timed-out model stream after an initial token when the failed attempt has not published response text or started a tool call.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [x] Retry at most once after a timeout, including time spent waiting for retry within the existing five-minute model-step deadline.
- [x] Do not retry after response text is broadcast, a tool call starts, or the user cancels.
- [x] Preserve completed tool results and do not rerun completed tools.
- [x] Record separate model request spans for each attempt and end the Session with success after recovery or one terminal error after exhaustion.
- [x] Verify through the Node Strands harness. Default and DeepAgents behavior remains unchanged.

## Verification

- `test/strands-context.test.ts` and `test/model-cards-responses.test.ts`: 31 passed, 3 loopback HTTP tests blocked by `listen EPERM` on `127.0.0.1`.
- `pnpm --filter @open-managed-agents/main-node typecheck`: passed.
- `git diff --check`: passed.
- The reasoning-after-first-token timeout recovery regression passes. Text and tool-input timeouts remain non-retryable after output is committed.
