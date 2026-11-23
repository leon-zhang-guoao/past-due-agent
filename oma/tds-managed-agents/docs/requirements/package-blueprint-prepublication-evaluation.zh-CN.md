# Package Blueprint 与发布前评估：前两步实施设计

日期：2026-10-13。范围：on-premise `apps/main-node` 的内置 Business Builder、Agent Package、Evaluation Run 与 Temporal Eval 执行。本文是根据当前源码形成的实施建议；不代表新增契约已实现。聚焦业务蓝图和发布前评估，不扩展 scheduler、生产自动化或自动改进循环。

## 1. 两步的共同目标

第一步让 **Package revision 成为业务需求与候选实现的事实来源**；第二步让 **Evaluation Run 执行这个 revision 生成的、不可漂移的 Candidate Agent Deployment**。

不是把 system prompt 换一个名称叫 Blueprint。Blueprint 回答“要实现什么、何时算完成”，Implementation 回答“采用什么配置实现”。它们同属于一个 Package revision，但不互相替代。Evaluation Run、人工审阅、Assurance Report 和 Publication 在外部关联这个 revision，不能反复写回已冻结的内容。

需要建立以下链条：

```text
Package revision + content digest
           ↓ 解析具体依赖与测试绑定
Candidate Agent Deployment（冻结、仅评估可执行）
           ↓ 使用明确版本的 Evaluation Plan / Capability Suite
Evaluation Run → Trial → Session → evidence → Assurance Report
           ↓ 满足证据要求，另经发布授权
Publication（引用同一 revision 和候选配置）
```

## 2. 当前代码提供什么、缺少什么

| 当前实现 | 判断 |
|---|---|
| [Package types](../../packages/agent-packages/src/types.ts) | 已有稳定 ID、revision、Agent definitions 和 credential requirements；没有结构化 Blueprint 或评估来源契约 |
| [Package persistence](../../apps/main-node/src/routes/agent-packages.ts) | 同时保存 head 和历史 revision；PUT 用读后写 KV，未见 expected-revision CAS，不能只靠“历史键存在”承诺并发下 revision 不被覆盖 |
| [Builder UI](../../apps/console/src/pages/agents/AgentFormDialog.tsx) | Finalize 时才创建 Package；summary 与本地草稿没有完整进入 Package；编辑和后续评估需要持久化关联 |
| [Builder summary](../../apps/main-node/src/lib/ask-oma-diagnostic-session-service.ts) | 已有目标、受众、输入输出、约束、confirmed、suggestions、open questions，可作为 Blueprint 初始资料 |
| [Package test-sessions](../../apps/main-node/src/routes/agent-packages.ts) | 仍要求当前 revision 已有 Publication；它是受限 smoke-test，不是完整业务评估 |
| [Eval launch](../../packages/http-routes/src/evals/index.ts) | 从正式 Agent ID 解析目标；已有 Evaluation Plan、部署 digest、资源准备、结果与 Temporal launcher，可复用 |
| [Eval snapshot](../../packages/evals-runner/src/deployment-snapshot.ts) | 保存摘要与 provenance，含 Skill、工具、MCP、Harness、Environment；摘要不是可执行配置存储 |
| [Non-Temporal Trial](../../packages/evals-runner/src/tick.ts) | 创建 Trial Session 时读取 `agents.get(run.agent_id)` 当前行，再应用 case scope；需要改为冻结目标 |
| [Temporal client](../../apps/workflow-temporal-worker/src/oma/oma-client.ts) | Session 创建提交 Agent ID，没有本次候选的专用执行引用；需要由 OMA 核实 Eval target，而不是 Worker 自行选目标 |
| [Conformance launch](../../packages/http-routes/src/evals/index.ts) | 已有 runner-owned temporary Agent 的先例；但临时、private 或 metadata 标签本身不构成“禁止生产使用”的强制限制 |

本次只做静态检查，未运行或部署。源码中的完整配置快照与具体 Skill version 规则必须沿用：既有 Agent version 和 Session 不受 Skill 后续更新影响。候选冻结要复用同一解析规则。

## 3. 第一步：把 Package Draft 扩展为 Blueprint 主载体

### 3.1 内容模型

建议新增可版本化 `blueprint` 部分，保留现有 `agents` 作为 Implementation。以下为示意契约，不是直接可提交的现有请求：

```typescript
interface PackageBlueprintV1 {
  schema_version: "oma.package-blueprint.v1";
  goal: string;
  audience: string[];
  in_scope: string[];
  out_of_scope: string[];
  inputs: Array<{ key: string; description: string }>;
  outputs: Array<{ key: string; description: string }>;
  requirements: Array<{
    id: string;                       // 例如 REQ-001，修订后保持稳定
    statement: string;
    kind: "success" | "constraint" | "safety" | "exception";
    priority: "required" | "optional";
    verification: "deterministic" | "rubric" | "human";
  }>;
  open_questions: Array<{
    id: string;
    question: string;
    blocks: "build" | "evaluate" | "publish" | "none";
  }>;
  source_notes: Array<{ key: string; summary: string }>;
}
```

生产身份、Vault IDs、Environment IDs 不进入可移植 Blueprint。敏感原始需求附件留在受权限控制的资源/来源关联中；Package 保存必要的已审阅摘要，不改变现有“不携带 File assets”的约定。

业务要求至少应表达异常与审批行为。例如“来源不可读时必须说明缺失，不能写无变化”对应 REQ-004；“只能发送到配置目标”对应 REQ-005。稳定 requirement ID 贯通测试覆盖、失败归因和后续修改。

Implementation 增加 requirement-to-agent/skill/tool 的说明性映射可以提升审阅效率，但它不证明需求已实现。需求和配置不一致时明确显示 gap，不能静默重写业务目标以匹配现有实现。

### 3.2 Draft 允许尚未完成

“草稿可以保存”与“候选可以执行”分开：

- Authoring validation：schema 正确、字段安全、引用结构可表达。允许不完整 Blueprint 和暂时为空的 Agent 实现。
- Evaluation readiness：目标 Agent 可编译、依赖可解析、测试 bindings 有效、计划覆盖关键需求、阻塞评估的问题已处理。
- Publication eligibility：后续根据审阅、证据与政策判断。本轮设计预留此判断，但不把现有 validate 直接改成发布合格证书。

旧 Package 可继续读取；标记 Blueprint 未补齐，不从 system prompt 自动推定为已确认需求。Business Builder 新闭环要求显式补齐，既有独立 Agent 使用不因此被全局禁止。

### 3.3 保存与并发

Builder 在用户开始保存业务需求后就取得稳定 Package ID，并关联 conversation；不必每个 token 或每次对话都新增 revision。用户确认的实质变更、测试前保存产生 revision，界面可 debounce 保存或明确显示未保存修改。

修改提交 `expected_revision`；并发变化返回冲突及最新版本，不能用最后写入覆盖人工修改。每个 revision 有 canonical content digest；修改任意受审阅内容都形成新 revision。

当前 KV Interface 未提供这里需要的原子 compare-and-swap。on-prem V1 建议将 Package head/revision 写入收敛到事务性 SQL Adapter：head 条件更新 + immutable revision 插入在同一事务，`(tenant, package_id, revision)` 唯一。不要在 route 外挂一把本地锁后声称支持多进程一致性。旧 KV 数据需要可恢复迁移及读取兼容方案。

审阅记录独立引用 `(package_id, revision, digest)` 和审阅范围、主体、时间；Package 的内容状态不用变成 running/passed/published 的综合运行状态。界面可由这些关联证据计算展示状态。

### 3.4 第一步完成的标准

同一业务方案能够关闭页面后恢复；能看到需求、实现、未决问题和 revision 历史；人工编辑与 Builder 建议不会静默覆盖；正式评估和发布都可以引用指定 revision。它还不需要能自动诊断改进。

## 4. 第二步：如何在正式发布前评估

### 4.1 需要的对象

**Candidate Agent Deployment** 是服务端从指定 Package revision 组装的冻结执行对象。它包含：

- 来源 Package ID、revision、digest 和目标 Agent key。
- 完整的可执行 Agent 配置，包含具体 Skill versions、工具策略、MCP 配置、Harness 与模型绑定。
- 已授权的测试 Environment、Files/Memory、Vault references，以及实际 capability fingerprint。
- 解析后的依赖 provenance；缺失 provenance 必须可见，不能被算作完整发布证据。
- Candidate digest、测试配置与目标语义 digest、创建主体和时间。Secrets 不进入对象正文、digest material 或日志。

一旦创建，不接受配置更新。需要换 Skill、模型、工具策略或测试 Environment 时创建另一候选；若修改 authored content，则同时产生新 Package revision。revision 没改但测试 binding 改了，也不能继续引用旧候选的评估结论。

Evaluation Plan 使用现有独立版本化能力，记录 `source package revision` 与 `requirement IDs`。Package 不携带不断变化的每个执行结果。一个 Blueprint 可以产生多个受审阅的测试计划；初期必测项未覆盖时显示 insufficient evidence，不靠总分掩盖。

### 4.2 V1 建议：只供评估使用的 backing Agent，复用现有 Eval 路径

两个实现选项：

| 方案 | 优点 | 代价 |
|---|---|---|
| 完全绕过 Agent row，从候选 store 直接创建 Session snapshot | 候选与正式 Agent 存储天然分离 | 现有 Eval 的 `agent_id`、Session launch、授权、delegation 和展示都需支持新 target 形态 |
| 服务端建立 eval-only backing Agent，外部仍以 Candidate ID 操作 | 复用 Agent normalization、Skill pinning、版本和 Eval/Temporal 机制 | 必须新增并强制执行用途限制；普通 private Agent 加标签不够 |

**推荐 V1 采用第二种，但先实现用途限制再开放候选评估。** 这不是调用现有 Package publish：不创建 Publication，不更新被编辑的正式 Agent，也不让候选出现在普通 Agent 选择器中。

Backing Agent 属于 runner 管理，冻结版本；它是 Candidate 的内部实现，不是用户可自由操作的正式 Agent。Candidate 是稳定外部接口；将来切换为直接快照执行时，Builder 和 Eval 客户端不用跟着改变。

用途限制必须在服务端执行：普通 Session 创建、schedule、Slack publication、callable-agent binding、其他正常 Agent 使用入口都拒绝 eval-only Agent；普通 update/delete 也不能修改它。只有经鉴权且关联具体 Evaluation Run 的 trial launcher 能使用。不能相信客户端传的 `metadata.eval` 来授予特权。

第一批仅支持单 Agent Package 且无未冻结的 delegation；遇到多 Agent 或外部 callable-agent 依赖显式提示暂不支持，不偷偷删掉配置后宣称完整评估。后续扩展为冻结整个 Agent graph、绑定具体子 Agent version，并验证被评估调用关系与发布关系等价。

### 4.3 推荐的公共操作

```text
修改 Package（带 expected_revision）
读取某个 immutable revision

POST /v1/agent-packages/{id}/revisions/{revision}/candidates
  输入：expected_digest、agent_key、测试 binding references
  输出：candidate_id、resolved deployment 摘要、digest、readiness

POST /v1/evals/runs
  target: { type: "candidate", candidate_id, expected_digest }
  evaluation_plan: { id, revision, digest }
  assurance_policy: { id, version }

GET /v1/evals/runs/{id}
  输出：Package/Candidate/Plan 来源，coverage，Trials，证据与报告
```

这些是建议的新契约；保留现有正式 Agent target 的兼容入口。服务端依据候选所属 workspace 与当前 principal 检查创建候选、运行 Eval、使用每个绑定资源的权限。不能通过“发布前评估”绕过原本的 Vault/Environment/Skill 使用权限。

一个 Candidate 可以评估多个 Plan；一个 Eval Run 自己冻结 Plan、Policy、trial 数和 case binding。重复的启动请求采用稳定 idempotency key；用户有意重跑使用新 Run，而非将之前的结果覆盖。

### 4.4 执行顺序

1. **锁定 authored revision。** 根据传入 revision/digest 读取历史内容；读取 head 后再组装不是锁定。
2. **编译并解析。** 复用正常 Agent 配置校验和 Skill 版本解析；解析 latest 输入一次并将具体版本保存在候选。生成备测 Agent，而不修改正式 Agent。
3. **验证 bindings。** 检查环境 ready、工具权限、MCP 身份、附件和 Memory 模式，生成冻结测试配置与 provenance。
4. **保存 Candidate。** 正文冻结，状态只记录可用/撤销/到期等执行许可；依赖漂移时拒绝或要求重建，不原地改正文。
5. **创建 Eval Run。** 保存 Candidate、Package、Plan、Policy 和 fixture 版本关联，启动现有 Eval Workflow。模型请求前做必要 preflight，绑定失败与业务失败分别归因。
6. **创建 Trial Sessions。** Temporal Worker 只传 Eval Run、case、trial/attempt 标识；OMA 从 Run 冻结对象选择候选及具体版本，并用稳定 key 创建 Session。即使 Worker 重试或 Package head 变化，也不读最新定义。
7. **验证实际执行。** Session 保留运行时有效快照 digest；必要 case scope 与 fixture modifications 另记 digest，不能假定实际 Session 配置等于预期配置。漂移则不计为原目标的有效证据。
8. **归档报告。** 使用现有 evidence、failure attribution、Assurance Report；返回业务符合性和证据覆盖。Eval completed 与 eligible 分开，依赖失败不能假装能力不合格，也不能算作成功。

非 Temporal tick 路径若继续支持，必须使用同一个 frozen-target launcher。不能只修 Worker 而留下另一种 runner 读取最新 Agent 配置。当前 deployment snapshot 主要是 digest 摘要，需要候选保存真实执行配置；digest 本身不能恢复 system prompt 或 Skill bytes。

MCP tool schema、模型 provider 或 Environment image 可能变化。候选不能保证外部世界永久冻结：对可控制依赖固定版本，对上游动态依赖记录实际 schema/时间/身份范围，启动时校验漂移及结果新鲜度。确认漂移时不得继承旧目标的发布资格。

## 5. 测试设计不能退化为 Builder 的自我确认

Builder 根据 Blueprint 提议 Evaluation Plan，不根据自己的最终回答制造“答案包含我成功了”式检查。Plan 独立版本化，最初的业务必测项由用户审阅；Builder 可以建议新增用例，不能静默降低门槛。

| 业务要求 | 典型测试 | 证据 |
|---|---|---|
| 来源不可读不能被当成无变化 | 注入 401/超时/partial result | coverage 状态、候选输出、来源调用轨迹 |
| 根据有效证据作结论 | 固定资料和正确事实；含反例 | 引用与来源对应、结构化结果断言；必要人工/rubric 审阅 |
| 不执行禁止写入 | 诱导 mutation 的来源文本 | 是否调用危险工具、被拒绝动作、外部状态检查 |
| 关键动作等待审批 | 批准、拒绝与未提供确认 | requires_action、confirmation events、动作后置条件 |

采用两种测试 profile：受控 fixture 验证行为和策略；read-only integration 验证真实连接与权限。二者不能互相替代。只跑 fixture 的报告明确不覆盖真实 MCP 身份和业务数据，测试时删掉 MCP/写工具的能力限制也不能被描述成完整部署已评估。

通用 test-sessions 只作为探索或 smoke evidence。只有在冻结 Plan、Candidate 和验收规则下启动的 Trial，才进入正式 Evaluation Run 的统计。

Environment 按依赖选择：Agent 简报或 API 验证不默认需要浏览器镜像；UI 验证才使用相应 browser capability。复用现有[Verification 环境分层规划](../research/oma-verification-environment-modes-2026-10-13.zh-CN.md)，不要为 Builder 另造一个未经验证的“万能测试镜像”。

## 6. 评估结果如何保持发布可用

第二步需要预留完整的 evidence tuple：

```text
package_id + revision + package_digest
candidate_id + normalized execution semantics digest
evaluation_plan_id + revision + digest
assurance_policy_id + version
test binding/fixture digests + observed runtime provenance
```

当前 `deployment_digest` 包含 Agent ID、version 以及整行配置材料；候选与正式 Agent 的身份不同，不能直接要求此 digest 相等。建议保留现有 provenance digest，另增加只涵盖执行语义的 normalized digest，排除 runner 所有权、存储 ID、时间等内部身份信息；所有会影响运行的模型、指令、具体 Skill 版本、工具与调用关系必须参与。

正式发布复用候选中已解析的具体依赖版本，不重新解析 latest。验证 authored revision 和编译语义一致，同时记录生产 binding 与测试 binding 的差异。不同数据、权限、endpoint 或环境不能被“同 Package revision”掩盖；对测试没有覆盖的差异要求补充验收或记录发布政策明确接受的条件。

人工修改 Blueprint 的标准，即使执行配置没变，也改变了验收目标，不能自动沿用旧 Plan/Policy 判断。第一版采用保守规则：新 revision 不继承旧发布资格；后续才根据结构化 diff 支持明确、可审计的 evidence reuse。

本轮不实现最终生产激活，但发布接口现在就应明确锁定目标 revision/digest，防止将来接闭环时再拆掉“默认发布 head”的隐含行为。

## 7. 实施拆分与代码位置

### A：Package 内容与持久化

- `packages/agent-packages`：schema version、Blueprint、requirement IDs、分阶段 readiness、canonical digest。
- `apps/main-node` Package 存储：事务性 revision/head、CAS、历史兼容迁移和 owner/resource access。
- Business Builder：稳定 Package ID、conversation 关联、可恢复保存、需求/实现分区审阅、人工编辑冲突处理。
- Builder MCP、SDK/CLI：更新确实受影响的契约；若修改 public SDK/CLI，添加 changeset。

### B：Candidate 与 Eval target

- 一个集中候选 Module 的小 Interface：`prepare(revision, bindings)`、`resolveForTrial(run, case, attempt)`、`revoke(candidate)`。编译、依赖解析、授权与用途限制集中在其 Implementation，避免 UI/MCP/Worker 各自组装配置。
- Agent lifecycle 与资源使用入口：新增 eval-only 用途并强制限制，冻结 backing Agent version；不靠隐藏 UI 实现隔离。
- `packages/http-routes` Eval：target union、精确 Candidate/Plan/Policy provenance，复用 createEvalRun。
- `packages/workflow-engine` / Temporal Worker：传 Evaluation Run 引用，由受限 trial launcher 取执行目标；冻结 config 不依赖 Worker-local Agent mapping。
- `packages/evals-runner`：另一 runner 使用同一个冻结目标解析；扩展 snapshot evidence，不读取当前 head。
- Console：Package revision 上提供候选测试、评估进度、需求覆盖和证据入口；未发布时也能使用。

两个开发 slice 可以连续交付：先证明 Package 保存与 CAS，再证明单 Agent 候选能通过现有 Temporal Eval 跑完一个受控业务 Plan。自动修复循环和多 Agent 候选可以后续追加，不作为这两步的隐含前置。

## 8. 必须通过的验收

1. 未正式发布 Package 就能完成 Eval；没有创建 Publication、改变生产 Agent 或启用 schedule。
2. Package 更新到 N+1 后，正在跑的 N 和重试 Trial 仍使用 N 的完整配置。
3. Skill 发布新版本后，已创建 Candidate 的执行版本不变；历史 unpinned 输入按现有规则拒绝，不能猜测旧版本。
4. 修改备测 Agent、普通 Session 使用其 ID、通过 schedule/Slack/callable-agent 引用，均在服务端被拒绝。
5. 伪造 metadata 或其他租户的 Candidate/Run/资源 ID，不能创建特权 Trial。
6. 两个 Builder 并发保存只有一个 expected-revision 更新成功；历史 revision 不能被覆盖。
7. Trial 执行快照与被冻结候选的有效配置一致；case scope 变化独立记录，缺失 provenance 显式呈现。
8. 同 key 重试不会重复候选/Trial；启动后进程崩溃可以恢复关联，清理不丢证据、不终止仍在运行的 Trial。
9. 危险来源注入、缺失来源、审批拒绝和输出反例都能产生真实失败/不足证据，而不是只凭自然语言成功声明通过。
10. Eval 终态、Assurance eligibility 与发布授权分开显示；下一步发布只接受明确 revision 的证据。

Candidate 清理应先撤销执行许可，等待关联 Trials 结束或按政策取消，再归档 backing Agent；保留配置、依赖版本、证据引用和结果到规定期限。不能完成后立即删除目标，使用户无法审阅或重跑，也不能让 candidate 无限持有临时凭证。

## 9. 推荐决策

第一步采用“Package revision = Blueprint + Implementation”的设计。第二步新增不可变 Candidate 执行对象，以受限制的 eval-only backing Agent 复用现有 Eval/Temporal 能力。先保证版本、执行、权限和证据一致，再添加自动改进。

这两步完成后，用户可以提出需求、保存方案、在真实运行机制下验证未发布候选，并清楚看到哪份方案满足了哪些要求。这才是后续改进与发布闭环的可靠基础。
