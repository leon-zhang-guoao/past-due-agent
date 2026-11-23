# 02: 从 Builder 采用 OMA 模板

Category: enhancement
Status: ready-for-agent
Execution: done
Blocked by: None
Spec: ../spec.md

## What to build

用户可在 Builder 中发现匹配需求的 OMA 模板，预览并采用它作为可编辑草稿。

## Acceptance criteria

- [x] 展示推荐理由、模板自带的配置、待补齐的依赖和已知限制。
- [x] 采用需要用户明确选择，草稿可继续编辑并保存。
- [x] 刷新推荐保留已有人工编辑。配置资源的实际可用性须经现有校验。

## Verification

用现有模板目录走 Builder 推荐、预览、采用、编辑和保存。覆盖无匹配和缺失依赖。 公共 API 变更按仓库要求核对 REST 与 SDK 一致性，并记录 Builder MCP 影响决定。

## Comments

- 由已评审的首期拆分生成。


### Implementation impact

Branch: `codex/builder-evolution-ticket-02`.

| Path | Impact |
|---|---|
| Console Business Builder and built-in catalog | Recommend existing catalog entries from the latest requirement turn. Preview and adopt explicitly as the starting point for a new Agent. Retain edits when later turns refresh suggestions. The existing template picker uses the same preview and draft conversion. |
| Node REST / SDK and Builder MCP | Existing Builder conversation and Package create, validate, and publish contracts are used with their current payloads and authorization. SDK Package methods already cover the publication path. Builder MCP decision: no tool change because discovery uses the built-in Console catalog and publication uses existing Package tools. |
| Package publication, testing, and integrations | Adopted Skill and MCP configuration reaches existing Package checks. Session-time dependencies remain visible setup items and require the existing Session resource and credential checks. No connection is probed by recommendation or preview. |
| Platform-owned Agents, document extraction, scheduled/background work, evaluations, delegation, and local runtimes | These callers do not use Console template selection. They continue to receive the existing Agent and Session contracts. |
| Existing data and compatibility | Adoption creates a new draft, with no mutation to existing Agents, historical versions, or Session snapshots. No fields, defaults, recovery, retention, or deletion behavior change in storage. |

### Verification evidence

Candidate `cf5eff7` was verified with integration baseline `88f13fc` at merged revision `f9326af`.

- TDD at the Console dialog boundary: the adoption test first failed because Builder showed no template recommendations. It then passed with catalog matching, preview reasons, included Excel Skill, missing model and dataset setup, known limitations, explicit adoption, manual edits including an intentionally blank field, and an edited Package payload. The no-match case kept the draft editable and finalizable.
- Console typecheck passed. The full `AgentFormDialog.business-mode.test.tsx` suite passed 46 tests on the merged revision.
- `pnpm --filter @open-managed-agents/main-node test test/agent-packages-route.test.ts test/ask-oma-builder-runtime.test.ts` passed 14 tests, including rejection of an unconfigured target Workspace model by Package validation.
- A local headless Chromium smoke used the Console, isolated SQLite Main Node, and a deterministic external model response. In Business Builder, a spreadsheet requirement recommended the catalog Data analyst. The preview showed required dataset setup and limitations. Explicit adoption loaded the template. An edited name and cleared description survived a second Builder turn. Finalize returned `{ valid: true, issues: [] }`, publication returned HTTP 201, and reading the persisted Agent returned the edited name, template instructions, and concrete `builtin_xlsx` version `1`.
- The smoke stopped at Agent publication. Actual dataset availability and runtime connector authorization are checked when a Session runs. Production deployment, migration, and separate human acceptance did not occur.

- Integrated merge `aaed383` has the same application tree as `f9326af`. On the integration branch, Console typecheck, all 46 business-mode tests, and `git diff --check` passed. The browser and Node results above apply to the same application code.
