# Agent 绑定 Skill 版本：影响检查与修复

日期：2026-10-19。检查基线：`b67da09`，重点追踪 `a59bc1e` 的固定版本改动及其后续调用方。范围为 on-premise main-node、共享存储/路由、Console 与 Node 执行路径；未部署、未读写生产数据库，不包含 Cloudflare 专项验收。

## 结论

本次 Business Agent Builder 附带需求文档时的错误已在本地准确复现。不是用户选择了错误的 Skill 版本：平台自己的两个文档 Agent 漏填了内置 Skill 的固定版本。新增 Session 存储校验覆盖内部调用，因此在模型或 sandbox 执行前就失败。

另外复现并修复两处关联遗漏：Business Builder 添加推荐内置 Skill 后无法完成草稿；Dream 内部观测 Session 因缺少 Agent 快照创建失败且被静默吞掉。

没有放宽全局校验，也没有给 `internal` 标记增加豁免。用户 Agent 和平台 Agent 都继续遵循固定绑定规则。

## 1. 本次错误的完整路径

```text
AgentFormDialog：发送消息与 file_ids
  → POST /v1/ask_oma/builder/conversations（或后续 /turns）
  → analyzeAskOmaBuilderAttachments
  → AskOmaDocumentBuilderService.draft
  → createAskOmaDocumentBuilderAgent
  → SessionService.create / validateAgentSnapshot
  → assertFixedSkillBindings
  → SkillBindingError: This Agent version has unpinned skills...
```

四个绑定均只有 `skill_id: builtin_*` 和 `type: anthropic`，缺少 `version`。即使附件是 Markdown/CSV，配置也始终带有四个文档 Skill，所以更换需求文字或文档格式无法规避。

旧的 `POST /v1/agents/ask_oma/brief` 附件入口也调用同一文档 Builder。独立需求提取服务使用另一个同样遗漏版本的内置 Agent，存在相同问题。

无附件时，当前纯文本 Builder 使用 `createAskOmaBuilderConversationAgent`，其 `skills: []`，不触发本次错误。用户已确认报错时附带文档。

证据：`apps/main-node/src/index.ts` 的 `analyzeAskOmaBuilderAttachments`、两个 Builder HTTP 入口，及 `apps/main-node/src/lib/ask-oma-diagnostic-agent.ts`、`packages/sessions-store/src/service.ts:validateAgentSnapshot`。

## 2. 已复现并修复的遗漏

| 问题 | 修复前行为 | 本次修复及验证 |
|---|---|---|
| 文档 Builder / Requirement Extractor 内置 Agent | 四个内置 Skill 无版本，创建 Session 立即报用户所述错误 | 两个工厂的八个绑定显式使用 `BUILTIN_DOCUMENT_SKILL_VERSION`；逐个用真实 SessionService 和启用的 skillCatalog 验证七个 Ask OMA Agent |
| Business Builder 的推荐内置 Skill | 点击 Add PDF 等按钮生成 `pdf`、空版本；提交草稿时被前端具体版本校验拦截 | 复用 `skillForForm`，生成 `builtin_pdf@1` 等；统一推荐项与已选项 ID 比较，避免重复添加并正确显示名称；UI 测试验证实际提交的 Package 包含固定绑定 |
| Dream 内部观测 Session | `spawnInternalSession` 不传 agentSnapshot；严格校验拒绝创建，catch 返回 null；Dream 可继续完成，但丢失 Session 观测记录 | 提供自身的无工具、无 Skill、无 MCP 的内部 Agent 快照；真实 SessionService 回归验证创建成功 |

第三处由“完整快照必填”规则引发，不是 Dream 自身绑定了浮动 Skill；与本次版本改动属于同一新增校验的影响。

修复文件：

- `apps/main-node/src/lib/ask-oma-diagnostic-agent.ts`
- `apps/console/src/pages/agents/AgentFormDialog.tsx`
- `packages/dreams-pipeline/src/steps.ts`

## 3. 其他入口与影响矩阵

| 入口/功能 | 当前行为与影响 | 检查证据/结论 |
|---|---|---|
| Agent REST 创建/更新 | `latest` 或缺省版本在显式提交 skills 时解析成具体版本；具体版本不存在、缺文件或缺 SKILL.md 会拒绝发布 | `packages/agents-store/src/service.ts`、`packages/shared/src/skill-bindings.ts`；相关回归通过 |
| 只改 Agent 名称、system 等字段 | 已固定绑定保持原版本；旧 Agent 若仍含浮动绑定，有实际变更的更新会被拒绝，必须显式选择 skills 的具体版本后发布 | `AgentService.writeUpdatedAgent`；这是现行策略，不是此次新增豁免对象；无变化保存可直接返回旧记录，并不会修复绑定 |
| 正常创建 Session / 历史 Agent 版本 | HTTP 层与 SessionService 都执行校验；显式选择的历史版本独立于兼容格式开关；缺省选择当前版本一次 | `packages/http-routes/src/sessions/index.ts`；新旧 Agent 版本与 Skill 更新后的快照/文件回归通过 |
| 已存在 Session、多轮和恢复 | 不经过 SessionService.create；继续使用保存的快照；legacy 浮动绑定仍保留旧运行时兼容解析 | `apps/main-node/src/registry.ts`、`apps/agent/src/harness/skills.ts`；不能宣称旧浮动 Session 已自动变成固定版本 |
| Ask OMA 纯文本、平台解释、配置检查、评测诊断 | 对应五个内置 Agent 的 skills 为空，未发现相同遗漏 | 七个工厂逐一执行真实存储校验，五个修复前即通过 |
| Agent Package 发布与受限测试 | 发布通过 AgentService 固定绑定，保留定义传入的具体版本；测试复制用户 Agent skills，同样受新建 Session 校验约束 | `apps/main-node/src/routes/agent-packages.ts`、`index.ts:startRestrictedPackageTestSession`；Package 路由回归通过 |
| 定时任务手动运行和 Cron | 按 schedule.agent_version 取快照；旧浮动版本在运行时失败。仅重新发布 Agent 不会修复仍绑定旧版本的 schedule，还须修改 schedule 选择新版本 | `node-agent-schedule-launcher.ts`、`packages/agent-schedules/src/service.ts`；路由有修复提示，Cron 失败记日志后释放 lease；路由回归通过 |
| Slack / GitHub / Linear 等集成 | Node 集成创建器取当前 Agent 快照，调用同一 SessionService；旧浮动绑定会影响新建集成 Session；重新发布固定绑定后，后续新建才可恢复 | `apps/main-node/src/lib/node-install-bridge.ts:InProcessSessionCreator`；未新增内部旁路；真实 SQLite 集成测试受本地缺 native binding 限制 |
| Workflow / 外部 Operator 等 API 客户端 | 通过公共 Session API，继承同样的旧 Agent 创建限制；绑定旧 Agent 的自动化也需要检查 | `packages/http-routes/src/sessions/index.ts`；没有独立的 Skill 自动迁移入口 |
| Eval Run / Trial | Trial 创建使用 SessionService，旧浮动 Agent 会在启动 Trial 时失败，记录为执行失败；不是只有手动聊天才受影响 | `packages/evals-runner/src/tick.ts:createTaskSession`；另有版本边界见第 4 节 |
| Quick Start、本地 ACP 托管 Skill | 托管包仍从 Session 快照的具体版本加载；ACP bundle 校验 Session 与 runtime 绑定后导出；原生 ACP 自有的本地 skills 不属于 OMA 托管版本 | `index.ts` Skill 装载、`routes/runtimes.ts` 的 bundle 路径；Quick Start 与 runtime 路由回归通过 |
| 子 Agent / general_subagent | 子 Agent 为主 Session 内的线程，不经过 SessionService.create；general 无 Skill，未受相同拦截；命名子 Agent 当前按 ID 动态查询 | `node-thread-executor.ts`、`index.ts` 的 resolveAgent；线程回归通过，不能把它视为整条委派链已固定 |
| Skill 删除/版本文件保留 | 固定绑定产生保留标记；被保留包删除返回 409；未标记包逻辑删除并保留文件。失败发布可能留下保守保留标记 | `skill-bindings.ts`、`routes/skills.ts`；删除保护及旧 Session 内容保留回归通过；不是引用释放后的自动 GC |
| Skill 运行时文件、描述、资源挂载 | 固定版本按对应 manifest/字节加载；名称、描述取版本元数据或该版 SKILL.md。固定版缺内容会失败，不再默默跳过 | `apps/agent/src/harness/skills.ts`、main-node 装载逻辑；版本隔离、缺失文件和 Quick Start 回归通过 |

## 4. 尚存的版本边界与相邻风险

以下不是本次已修复的三个遗漏，也不能仅靠补 `version` 宣称解决：

1. **历史数据兼容范围**：旧 Agent 和历史 Agent version 中的浮动绑定不能直接用于新建 Session。现有设计明确要求重新发布或有审计依据的迁移，不允许用今天的 latest 冒充历史版本。旧 Session 仍可能兼容读取 latest，因此不具备已恢复的历史内容保证。
2. **委派不是整链冻结**：Node 的命名子 Agent 仍动态取当前 Agent 配置，旧浮动子 Agent 还可能走运行时兼容路径。此边界已在原设计文档第 9 节明确；本次没有静默改变委派语义。
3. **评测执行与提交时版本可能不同**：`createTaskSession` 按 run.agent_id 读取当前 Agent，而提交时的 deployment snapshot 记录了具体 Agent 版本。提交后到启动 Trial 之间若重新发布 Agent（含换 Skill 版本），可能评测当前配置而非记录的那版；这也是现存实现问题，不能归因为本次新引入的校验错误。本次未扩大到重构 Eval 的冻结执行契约。
4. **Package 测试取当前 Agent**：受限测试按 agentId 取当前配置，不能单凭 Package 发布记录声称测试的一定是当时发布的版本。与 Eval 类似，需要明确版本选择契约。
5. **生产影响数量尚未知**：未读取生产数据。现有 `scripts/audit-agent-skill-versions.mjs` 只读枚举 agents / agent_versions / sessions 的缺失快照与浮动引用，不检查实际 manifest/文件可用性，也不关联 schedules 或集成绑定；不能把运行脚本等同于完整迁移或完整生产影响盘点。

## 5. 验证结果

- Node：13 个测试文件、82 个用例通过，覆盖内置 Agent、Dream 创建边界、版本绑定、文档服务、Ask OMA 对话、Package、schedule、skills、Quick Start、runtime、子线程及 Ask OMA 路由。
- Console：Business Builder 与版本选择共 41 个用例通过。
- main-node 与 Console 的 TypeScript 检查均通过。
- `git diff --check` 通过。
- 修复前回归信号：两个文档内置 Agent 抛出与用户完全相同的 SkillBindingError；Dream 返回 null；推荐 PDF 的草稿未提交。对应修复后均通过。
- 扩展验证另有 15 个用例未通过环境前置条件：13 个 install-bridge 用例缺少本地 `better-sqlite3` native binding；2 个实际 HTTP Eval 测试因 sandbox 禁止监听 127.0.0.1 报 EPERM。它们不能算行为验收通过，也未据此判定代码回归。
- 原先文档服务用例 mock 了 SessionService.create，绕过了新增严格校验；本次新增真实 SessionService + skillCatalog 的内部 Agent / Dream 回归，覆盖这一测试盲点。

核心复现与回归命令（直接使用现有依赖，避免 pnpm 启动依赖安装）：

```sh
node node_modules/vitest/vitest.mjs run --config apps/main-node/vitest.config.ts apps/main-node/test/internal-agent-skill-bindings.test.ts
```

本次未执行生产发布或历史 Agent/Session 数据改写。应用更新后，文档 Builder 使用的是代码生成的新内部快照，不要求用户手动寻找或重新发布这些隐藏的内置 Agent。
