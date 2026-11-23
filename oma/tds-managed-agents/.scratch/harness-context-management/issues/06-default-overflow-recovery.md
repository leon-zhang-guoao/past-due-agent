# 06: Default 从明确的模型窗口拒绝恢复

Category: bug
Status: ready-for-agent
Execution: done
Blocked by: 03
Spec: ../spec.md

## What to build

在安全的单次模型调用边界执行有界缩减和重试。

## Acceptance criteria

- [ ] 仅在明确 context overflow 且无已提交模型输出或副作用时缩减并最多重试一次。
- [ ] 不会重放已完成工具；429、取消和不可恢复故障保持各自语义。

## Verification

通过真实运行入口注入 provider 错误，断言工具执行次数和 Session 结果。

## Comments

### Implementation impact

| Path | Impact |
|---|---|
| Console/API, platform-owned Agents, document extraction, Package testing, scheduled/background work, integrations, evaluations, delegation | Node callers using Default share the harness model boundary through the Node factory. The change is scoped to an individual provider request and preserves Session events, earlier tool execution, outputs and existing error routing. Package publication has no new validation contract. |
| Local runtimes | The Node factory already enables request budgeting, including for a local sandbox. Third-party and external harness loops and the Cloudflare constructor do not opt in. |
| Historical Sessions, approvals/resume, retention | Retry uses the existing compatible handoff and complete tool-group boundaries. Existing saved Agent configurations and Session snapshots require no new fields. No reference, retention, deletion or branch semantics change. |
| REST, SDK, Builder MCP | The request and existing handoff are internal. Existing REST, SDK and Builder MCP contracts require no tool or schema change. |

The model fixture runs the actual Node Default harness, SQLite events and local sandbox with the MCP response supplied at its transport boundary. It verifies provider input, tool execution and persisted delivery independently of the summary implementation.

### Candidate verification (base `7be72ec`)

- Red on Node Default with the real SQLite Session log and a deterministic MCP transport. The model returned HTTP 400 with `context_length_exceeded` after three completed lookups. The harness surfaced `ModelError` without attempting a smaller request. The early streamed rejection was independently reproduced.
- The same fixtures passed with request-boundary recovery. They capture the smaller request and verify the retained latest tool group, persisted final delivery, and unchanged MCP call count. Additional cases cover HTTP 429 with a misleading overflow code, an unrelated HTTP 400, a repeated explicit rejection, irreducible fixed input, late text or tool output, and cancellation.
- Focused command from `apps/main-node`: `./node_modules/.bin/vitest run --config vitest.config.ts test/default-harness-large-result.test.ts test/default-harness-history.test.ts`. Main-node type check: `./node_modules/.bin/tsc --noEmit -p apps/main-node/tsconfig.json` from repository root. The linked dependency tree in the isolated checkout required direct invocation of the installed binaries.
- The provider uses a fixture. Live provider behavior, production deployment and data migration were outside this verification.
