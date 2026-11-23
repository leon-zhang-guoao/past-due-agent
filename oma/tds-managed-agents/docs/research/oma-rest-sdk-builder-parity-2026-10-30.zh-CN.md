# OMA on-prem REST、TypeScript SDK 与 Builder MCP 能力审计

日期：2026-10-30。源码基线：`8e1413427a6461411e1d95379059e118f52ec463`。这是当前工作区源码研究，不代表已部署实例或 npm 已发布包的实测结果；未修改运行时代码、创建工单、部署或迁移数据。

## 结论与范围

SDK 已经覆盖相当多的资源 CRUD，不能笼统说“SDK 只有基础聊天”。更值得优先修复的是：**Agent 的输入/输出契约与实际 REST 不一致、Session 的人工接续和产物闭环缺失、Package 发布测试和 Eval Run 缺少正式 SDK 面**。`raw()` 能绕过封装继续调用 REST，但调用者要自行补齐字段、序列化、响应类型和协议知识，不能把它计为完整的类型化覆盖。[SDK 资源入口与 raw](../../packages/sdk/src/index.ts#L178)

研究遵循 Matt research 方法，以本地第一方源码为证据：从 `apps/main-node/src/index.ts` 的实际挂载追踪 `packages/http-routes` 共享实现，再对照 `packages/sdk/src/resources`、生成类型和相关测试。默认范围是 `CONTEXT.md` 指定的 on-prem `main-node`；不把 Cloudflare 专属实现当作 Node 能力，不按 REST 路由数量要求 MCP 逐项复制。[部署范围](../../CONTEXT.md#L24)、[Node API 认证与挂载](../../apps/main-node/src/index.ts#L2507)

以下“缺失”特指缺少专用、可发现、类型化 SDK 方法；除特别说明外，仍可通过 `oma.raw` 调用。证据中的 `#L` 指向此基线的源码行号。

建议顺序：先修 Agent DTO/Skill binding、archived 筛选和线程 SSE 的已确认契约差异；再补 SDK 的 Session 接续/产物、Package 和 Eval Run 生命周期，以及 Builder 的 Package/Skill/Agent 配置读取维护；最后扩展连接发现、受限测试与配置 preflight。普通运行中 Agent 的交互继续归 Operator。下面的 P1/P2/P3 是本研究的相对优先级建议，未创建或批准实现 tickets。

## 一、已有方法中的契约问题

| 优先级 | 发现 | 实际影响与源码证据 |
| --- | --- | --- |
| P1 | `CreateAgentInput.skills` / `UpdateAgentInput.skills` 是 `string[]`，实际是 Skill binding 对象数组 | SDK 不能正常表达 `{skill_id,type,version}`；SDK 声明允许的 `['skill_1']` 经真实 `normalizeSkillBindings` 会查找 `skill:undefined` 并失败。REST 直接使用 `AgentConfig['skills']`，Service 在发布时解析具体版本，Session 创建时还检查固定版本；这是开发者从 Skill 到 Agent 到 Session 的主链断点。[SDK 输入](../../packages/sdk/src/resources/agents.ts#L9)、[REST 创建](../../packages/http-routes/src/agents/index.ts#L255)、[真实 normalizer](../../packages/shared/src/skill-bindings.ts#L34)、[Service](../../packages/agents-store/src/service.ts#L143)、[Session 校验](../../packages/http-routes/src/sessions/index.ts#L651) |
| P1 | Agent 输入类型遗漏模型对象、委派、运行时与扩展配置 | REST 支持 `model:{id,speed}`、`callable_agents` / `multiagent`、`enable_general_subagent`、`_oma.{harness,harness_config,runtime_binding,aux_model,appendable_prompts}`、通知邮件域配置；SDK 只有 `model:string`、`tools:unknown[]`、`mcp_servers:unknown[]` 等较小子集。尤其 local-runtime Agent 允许无 model，SDK 却必填 model/system；更新还缺 `version`，不能通过正常输入获得 REST 的乐观并发保护。建议定义真实 REST DTO，而不是继续给内部 AgentConfig 打补丁。[SDK](../../packages/sdk/src/resources/agents.ts#L9)、[REST create 转换](../../packages/http-routes/src/agents/index.ts#L257)、[REST update/CAS](../../packages/http-routes/src/agents/index.ts#L498) |
| P1 | `AgentDetail = AgentConfig` 与 REST 实际响应不同 | REST 的 `formatAgent` 把 `harness`、`harness_config`、`aux_model`、`runtime_binding`、`appendable_prompts` 移入 `_oma`，新增 `multiagent`，并把 system/description 等规范为可空值。SDK 则没有 `_oma` 类型，假定顶层配置字段。读取再编辑可能丢失运行时配置。模型对象本身已在 AgentConfig 联合中，问题是输入限制和输出 envelope，不应误报为输出只接受字符串。[SDK 别名](../../packages/sdk/src/types.ts#L23)、[REST formatter](../../packages/http-routes/src/agents/index.ts#L86) |
| P1 | `agents.list({archived:true})` 被服务端静默忽略 | SDK 把 `archived` 原样作为 query；REST 读取 `include_archived` 或 `status:active\|archived\|any`，从未读取 `archived`。同时 SDK 未暴露 REST 的 `page/q/harness/model/order/created_after/created_before`。这是已有参数行为错误，不只是便利方法不足。[SDK](../../packages/sdk/src/resources/agents.ts#L34)、[REST](../../packages/http-routes/src/agents/index.ts#L351) |
| P1 | `sessions.threads.tail` 的续传/回放/扩展选项不起作用 | 它接收 `TailOptions`，但只发送 `?after_seq`，没有发送 `Last-Event-ID`、`replay`、`include`。线程路由共用的 `openSse` 只从 header 读取续传 seq，并读取后两个 query。顶层 `sessions.tail` 已正确实现，可作为统一实现依据。[线程 SDK](../../packages/sdk/src/resources/sessions.ts#L413)、[正常顶层实现](../../packages/sdk/src/resources/sessions.ts#L308)、[线程 REST](../../packages/http-routes/src/sessions/index.ts#L1683)、[SSE 参数解析](../../packages/http-routes/src/sessions/index.ts#L1766) |
| P2 | `FileMetadata.mime_type` 与 REST `media_type` 不符 | SDK create/list/retrieve 都返回此手写类型；Node File routes 调用 `toFileRecord`，真实字段是 `media_type`，因此调用者读取 SDK 声明的 `mime_type` 会得到 undefined。已有共享 `FileRecord`，应复用准确 DTO。[SDK](../../packages/sdk/src/resources/files.ts#L21)、[Node 文件路由](../../apps/main-node/src/routes/files.ts#L19)、[序列化](../../packages/files-store/src/types.ts#L44)、[共享 FileRecord](../../packages/api-types/src/types.ts#L1297) |
| P2 | Session 响应类型过窄且空值不准确 | `SessionSummary=SessionMeta` 未表达 REST 返回的 `agent` 快照、`resources`、`usage`、`stats`、`outcome_evaluations` 等字段，title 则在 REST 中可为 null。SDK 会直接保留 JSON，但类型化使用者无法依赖这些字段；不应把“生成类型复制”视为 REST DTO 一致性证明。[SDK](../../packages/sdk/src/types.ts#L27)、[SessionMeta](../../packages/api-types/src/types.ts#L273)、[REST formatter](../../packages/http-routes/src/sessions/index.ts#L370) |
| P2 | 生成类型已经落后于 canonical api-types | `node scripts/generate-sdk-wire-types.mjs --check` 在本基线退出 1。`api-types.ts` 缺少 Environment readiness/image-capability/status、Session `created_by`，通知绑定注释也落后。SDK 的 prebuild 会重新生成，但工作区直接消费旧源码时仍有漂移；而重新生成也修不好上述手写 resource DTO。[生成机制](../../scripts/generate-sdk-wire-types.mjs#L6)、[SDK scripts](../../packages/sdk/package.json#L19)、[canonical Environment](../../packages/api-types/src/types.ts#L202) |

补充：`sessions.chat/chatComplete` 调用 `/messages`，Node 对 ACP local-runtime Session 明确返回 409，要求使用 `/events` + `/events/stream`。SDK 已有 `message` 和 `tail`，所以并非完全不能使用 local runtime；但高层聊天助手缺少能力说明或兼容编排。[SDK chat](../../packages/sdk/src/resources/sessions.ts#L217)、[REST 明确限制](../../packages/http-routes/src/sessions/index.ts#L1168)

## 二、应补齐的开发者生命周期

### 1. Session：从聊天到可接续执行、取回结果

优先提供通用、类型化 `sessions.sendEvents`，或等价的 `confirmTool`、`submitCustomToolResult`、`defineOutcome`。REST 的 `/sessions/:id/events` 已接收 `user.tool_confirmation`、`user.custom_tool_result`、`user.define_outcome`，共享类型也已有这些事件，但 SDK 只提供 message 和 interrupt，不能通过专用方法完成需确认工具或自定义工具的暂停接续。[允许事件](../../packages/http-routes/src/sessions/index.ts#L51)、[接收入口](../../packages/http-routes/src/sessions/index.ts#L1092)、[SDK 方法](../../packages/sdk/src/resources/sessions.ts#L195)

还应补：`pending`、`trajectory`、`outputs.list/download`、`files.content/download`，以及创建 Session 的 `Idempotency-Key` 选项。`pending` 当前含义是排队、未消费的 user events，不能直接等同于“所有待人工批准动作”；界面还需结合 Session stop_reason 与事件日志。Node 已接入 outputs adapter 和 create-idempotency storage，所以这些不是 Cloudflare 空壳能力。[pending/trajectory](../../packages/http-routes/src/sessions/index.ts#L1327)、[outputs](../../packages/http-routes/src/sessions/index.ts#L1702)、[Node 接线](../../apps/main-node/src/index.ts#L3863)、[文件内容](../../apps/main-node/src/index.ts#L4951)、[创建去重](../../packages/http-routes/src/sessions/index.ts#L556)

Session 列表也应补 `agent_ids`、`page`、搜索/日期、`include_archived`；Ask OMA 相关过滤另外标注管理员权限。`exec`、Session 文件上传是已有可选的专业能力，可后置；`llm-calls` 虽有共享 REST 路由，Node router 当前明确返回 501，不能列为“SDK 补 wrapper 就可用”。[列表 REST](../../packages/http-routes/src/sessions/index.ts#L875)、[SDK options](../../packages/sdk/src/resources/sessions.ts#L75)、[exec/files](../../packages/http-routes/src/sessions/index.ts#L1421)、[Node 501](../../apps/main-node/src/lib/node-session-router.ts#L439)

### 2. Package：草稿、验证、发布、受限测试

`/agent-packages` 已是明确标注的 public control-plane API。SDK 没有资源：应覆盖 create/list/get/update、get revision、validate、publish、start restricted test。这样代码生成/配置工具才能走可审阅产物再发布的产品主路径，保持不可变 revision 和 publication 结果，而不是自行拼 Agent CRUD。Node 的测试入口优先返回 workflow_run_id/202，也可能返回 session_id/201，SDK 应表达联合结果，不能把方法名 `test-sessions` 当作返回 Session 的保证。[公共定位与 CRUD](../../apps/main-node/src/routes/agent-packages.ts#L39)、[publish](../../apps/main-node/src/routes/agent-packages.ts#L111)、[测试分支](../../apps/main-node/src/routes/agent-packages.ts#L248)、[Node 挂载](../../apps/main-node/src/index.ts#L2693)、[SDK 资源清单](../../packages/sdk/src/index.ts#L178)

### 3. Evaluation：Plan 管理之外，缺完整 Run 操作

SDK 已有 `evaluationPlans`，但没有 `evals` / `evaluationRuns`，不能类型化完成 launch-context → launch/runs → list/retrieve → report → terminate/scan/rescore/review/cleanup。REST 已实现并在 Node 接入真实 Evals service、evidence、model cards、plans、memory/files、可选 workflow engine。应优先做公开 launch/read/report/terminate，再评估受治理的 review/scan/rescore/cleanup；`projection` 是 worker 写回，不应默认公开给一般应用。[Node 接线](../../apps/main-node/src/index.ts#L4006)、[launch 契约](../../packages/http-routes/src/evals/index.ts#L257)、[runs/report](../../packages/http-routes/src/evals/index.ts#L396)、[后续操作](../../packages/http-routes/src/evals/index.ts#L540)、[SDK 仅 Plan](../../packages/sdk/src/resources/evaluation-plans.ts#L12)

Plan 自身还有 `guided-templates`、`cma-reference-catalog`、retrieve 返回的 `published_revision_detail` / `reference_scenarios` 未被 SDK 完整表达。此处是产品发现与 DTO 补充，不应说 Plan CRUD 全部缺失。[REST](../../packages/http-routes/src/evaluation-plans/index.ts#L79)、[retrieve](../../packages/http-routes/src/evaluation-plans/index.ts#L143)

### 4. 构建前发现与权限自检

建议提供类型化 `harnesses.list/retrieve`、`mcp.probe`、`mcp.matchCredentials`、`mcpRegistry.list`、`agents.mcpRequirements`、`access.self`。这些让开发者在保存或创建 Session 前检查 harness、工具 schema、凭据覆盖、自己的有效角色/权限；比复制后台基础设施端点更贴近 Agent 开发。`models.list` 是调用者提供 provider API key 的模型发现，敏感度与一般目录不同，应明确命名。MCP registry 写入与 OAuth refresh 等可以归入管理员/连接管理面。[harnesses](../../apps/main-node/src/index.ts#L4621)、[MCP probe/match](../../apps/main-node/src/routes/mcp.ts#L302)、[registry](../../apps/main-node/src/routes/mcp-registry.ts#L45)、[requirements](../../apps/main-node/src/routes/agent-mcp-requirements.ts#L99)、[access](../../apps/main-node/src/routes/resource-access.ts#L79)、[models](../../apps/main-node/src/routes/models.ts#L11)

## 三、按真实挂载汇总覆盖

这是能力族的人工核对表，不是 OpenAPI 自动推导的百分比；POST/PUT 别名、`/v1/oma` 兼容别名、内部写回与 worker 协议不重复计数。对应完整 SDK 入口见 [OpenMA](../../packages/sdk/src/index.ts#L178)。

| Node REST 能力族 | SDK 当前状态 | 判断 |
| --- | --- | --- |
| Agents CRUD / archive / versions | 已有全部主要方法 | 输入、输出、过滤、CAS 必须修正；缺 mcp-requirements |
| Sessions CRUD / events / SSE / resources / threads / share | 主要方法已有 | 缺任意 user event 接续、pending、trajectory、outputs、去重选项；线程 SSE 参数错误 |
| Environments CRUD / archive | 已有 | `config` 输入比 REST 更严格；dns_status、worker/runtime capabilities 是专项/管理功能。[REST](../../apps/main-node/src/routes/environments.ts#L66)、[SDK](../../packages/sdk/src/resources/environments.ts#L4) |
| Files create/list/retrieve/delete/content | 前四项已有 | 缺内容下载，metadata 字段错误 |
| Skills create/upload/list/retrieve/versions/download/delete | 主要生命周期已有 | JSON createFromFiles 缺 visibility 输入，multipart create 已有；不要误报 SDK 无 Skill 版本能力。[SDK](../../packages/sdk/src/resources/skills.ts#L18)、[REST](../../apps/main-node/src/routes/skills.ts#L611) |
| Vaults / credentials CRUD / archive / OAuth validate | 已有 | `CreateVaultInput` 缺 visibility；OAuth authorize/callback/refresh 另属交互连接面。[SDK](../../packages/sdk/src/resources/vaults.ts#L7)、[权限读取 visibility](../../apps/main-node/src/lib/resource-access.ts#L165)、[OAuth](../../apps/main-node/src/routes/oauth.ts#L311) |
| Memory Stores / Memories / Versions / redact | 已有主要操作 | 不列为当前最大缺口。[REST](../../packages/http-routes/src/memory/index.ts#L33)、[SDK](../../packages/sdk/src/resources/memory-stores.ts) |
| Dreams create/list/get/cancel/archive | 已有 | 特性/权限条件仍由 REST 执行。[REST](../../packages/http-routes/src/dreams/index.ts#L48)、[SDK](../../packages/sdk/src/resources/dreams.ts) |
| Apps、webhook subscriptions、delivery retry | 已有 | 不是当前主缺口。[Node 挂载](../../apps/main-node/src/index.ts#L2752)、[SDK apps](../../packages/sdk/src/resources/apps.ts)、[SDK webhooks](../../packages/sdk/src/resources/webhook-subscriptions.ts) |
| Analytics、model cards、API keys | 主要方法已有 | model-card key 明文读取不应为追求数量对等默认新增；API key 管理需要人类管理员身份。[Node key route](../../apps/main-node/src/routes/model-cards.ts#L389)、[授权](../../apps/main-node/src/lib/resource-access.ts#L144) |
| Agent schedules、notification settings | 主要方法已有 | Schedule runs/deliveries 等仍用 unknown，后续补 DTO。[挂载](../../apps/main-node/src/index.ts#L3711)、[SDK](../../packages/sdk/src/resources/agent-schedules.ts#L34) |
| Workflow runs create/list/retrieve/catalog/status/approve/cancel/delete | 已有用户侧方法 | Worker sessions/projection 有意未封装；Run 的 `[key:string]:unknown` 是类型质量问题。[REST](../../apps/main-node/src/routes/workflow-runs.ts#L125)、[SDK](../../packages/sdk/src/resources/workflow-runs.ts#L3) |
| Evaluation plans | 主 CRUD/revision 已有 | 缺模板发现及响应扩展字段；Eval Runs 整面缺失 |
| Agent Packages | 全面缺专用 SDK 资源 | 构建/发布/测试的重要缺口 |
| MCP probe / registry / requirements、harness discovery | 缺专用资源 | 优先补开发发现与 preflight，管理写操作另分组 |
| `/oma/access`、workspace readiness/effective-settings、org defaults/DNS、tenant membership、runtimes/sandboxes | 缺专用资源 | 可考虑独立 admin SDK 模块；不要把全部管理端点视为普通应用必需品。[挂载](../../apps/main-node/src/index.ts#L4025)、[runtime](../../apps/main-node/src/index.ts#L4185)、[access](../../apps/main-node/src/index.ts#L2553) |
| Worker polling/ack/heartbeat、runtime daemon、internal ask-oma/package tests、OAuth callback、debug recovery | 不作普通 SDK 缺口 | 分别是执行协议、内部系统调用、浏览器回调或调试边界。[worker](../../apps/main-node/src/routes/environment-work.ts#L200)、[internal](../../apps/main-node/src/index.ts#L3385)、[debug](../../packages/http-routes/src/sessions/index.ts#L1397) |

## 四、授权与兼容性约束

SDK 不能通过“补方法”扩大权限。Node 的 `/v1` 顺序是认证 → experimental entitlement → resource-access middleware → 路由。API Key 以自己的 Principal/Role 执行；`activeTenantId` 是已提供的 SDK 选项，不代表 API Key 可以任意切 workspace。Eval Plans/Runs、Workflow Runs/Catalog 受分别的实验 entitlement 控制，在资源强制模式下实验聚合面还限 admin/owner。[挂载顺序](../../apps/main-node/src/index.ts#L2511)、[特性映射](../../apps/main-node/src/lib/experimental-features.ts#L5)、[强制模式权限](../../apps/main-node/src/lib/resource-access.ts#L142)、[SDK auth options](../../packages/sdk/src/client.ts#L3)

API keys 管理为 human-admin-only；API Key 不能拿“创建者是管理员”当授权。runtimes 对 API Key 禁用；org/tenant/me 管理面也不能假定一般 API Key 可访问。建议 SDK 把管理/人类交互/执行 worker 协议分开命名，并保留 REST 403/404/409/501 的准确错误，不做客户端自动提权或偷偷 fallback。[授权边界](../../apps/main-node/src/lib/resource-access.ts#L142)

历史 Agent version 与 Session snapshot 不能通过 SDK 自动改写。修正 Skill 输入时应保持“发布时解析 latest、会话绑定具体版本、历史浮动版本需显式迁移”的契约；不要为让旧 SDK 字符串数组通过而放宽 Service 或 Session 验证。[normalizer 与固定检查](../../packages/shared/src/skill-bindings.ts#L33)、[Session 历史版本选择](../../packages/http-routes/src/sessions/index.ts#L597)

## 五、本次验证与局限

| 检查 | 结果 | 含义 |
| --- | --- | --- |
| Git status / HEAD、Node mounts、SDK 全资源入口、共享 route/service/DTO 交叉阅读 | 完成 | 上述结论来自当前源码；未覆盖每个管理端点的全字段 schema |
| `node_modules/.bin/tsc --noEmit -p packages/sdk/tsconfig.json` | 退出 0 | 当前 SDK 自身可编译；不证明与真实 REST 契约相符 |
| `node scripts/generate-sdk-wire-types.mjs --check` | 退出 1：`Generated SDK wire types are stale` | 具体漂移在 generated/api-types.ts；evals/deepagents/model-pricing 副本未发现差异 |
| `node --import ./node_modules/.pnpm/tsx@4.21.0/node_modules/tsx/dist/esm/index.mjs --input-type=module`，直接加载 SDK 源码、fetch capture + assert | 通过 | 实测 agents.list 发送 ignored `archived=true`；threads.tail 只发送 after_seq、遗漏 header/replay/include |
| 同一脚本调用真实 `normalizeSkillBindings(['skill_1'],...)` | 按预期拒绝：`Skill undefined is unavailable` | 复现 SDK 声明允许的 skill 形状与真实 Service normalizer 不兼容；没有伪造部署或完整 HTTP 创建结果 |
| 部署实例 HTTP、真实模型/沙箱、公开 npm 包 | 未运行 | 本报告不宣称线上故障已复现或被修复 |
| SDK 现有 tests 审阅 | 完成，未运行整套 | `visibility.test.mjs` 通过捕获 fetch 核对 URL/body，mock 返回 `{id:'created'}`，不能验证真实响应 envelope、过滤语义或技能发布验证。[测试](../../packages/sdk/test/visibility.test.mjs#L5) |

建议后续实现以四条真实边界验收：Skill 创建→Agent 固定版本→Session；需确认/自定义工具暂停→回填→继续；Package revision→publish→restricted test→结果；Eval Plan→launch→Run/report。再加 SDK→真实 shared routes 的契约测试，覆盖错误参数、旧快照、权限和去重；只检查 fetch URL 或生成文件相同不足以避免这次发现的漂移。

## Builder MCP：现状、缺失与优先级

以下以独立的 `apps/builder-mcp` 为对象；Console 内嵌的 Ask OMA Builder 是另一个入口，不能用其能力证明 MCP 已提供同样能力。`CONTEXT.md` 将 Builder 定义为 Agent 配置、验证、发布和维护；Operator 负责与运行中的 Agent 协作。当前 [Builder README](../../apps/builder-mcp/README.md:3) 则明确限定首版为 portable Agent Package authoring，且有意排除 evaluation、scheduling 和 runtime operations。因此下面同时区分“首版有意收窄”和“完整 Builder 应有的能力”，并非声称已有首版承诺全部违约。

### 已提供的工具

真实 `tools/list` 返回且源码注册的工具恰为 6 个：`create_skill`、`list_skills`、`create_package_draft`、`update_package_manifest`、`validate_package`、`publish_package`。生产 adapter 直接请求 OMA REST，**没有使用 `@openma/sdk`**；所以 SDK 补齐并不会自动补齐 Builder。[工具注册](../../apps/builder-mcp/src/index.ts:59)、[生产 adapter](../../apps/builder-mcp/src/service.ts:90)、[依赖](../../apps/builder-mcp/package.json:13)。

### 2026-10-30 身份与可见性结论修订

维护者补充确认当前 Builder 使用统一应用身份。复核实现、README 和历史变更后：`BUILDER_MCP_API_KEY` 只保护 MCP 接入，`OMA_API_KEY` 决定实际 OMA Principal；不会识别或代理每个 Cursor/Codex 用户。因此 API Key 所有权、个人 Console 未自动取得访问、Skill private 拒绝均为设计边界。上一版把 Package visibility 未暴露直接列为 P1 bug，证据不足，现撤回该定性，保留实测事实并改列为待明确的能力/政策差异。身份归属与资源可见性是独立维度，不能从“统一身份”推导出所有新 Agent 必须 private，也不能从“REST 接受 visibility”推导出 MCP 必须提供它。

### 已确认的行为和 schema 差异

| 优先级 | 发现 | 影响与证据 |
| --- | --- | --- |
| 待产品确认；不列为已确认 P1 bug | MCP 未提供 Package publication visibility 选择 | 真实 MCP Client → InMemoryTransport 调用证明额外传入的 `visibility: "workspace"` 不会保留；但该字段本来就没有在 MCP schema 中声明，因此这只证明接口未提供选择能力，不能单凭 REST 支持便判定违反 MCP 契约。缺省发布为 private、owner 为服务 OMA API Key 符合当前身份与默认规则，不是错误归属。REST 支持显式 workspace publication，且有对应路由测试；共享服务身份也不在逻辑上禁止 workspace 分享。现有 README 对 Skill 明确规定 workspace 默认/private 拒绝，却没有为 Package 规定同样政策。应先确定 Package 在共享 Builder 中是固定 private、固定 workspace，还是允许受授权选择，再判断是否需要扩展 schema/默认/返回说明；不能为解决个人 Console 可见性而自动转移 owner。见 [MCP schema](../../apps/builder-mcp/src/index.ts:13)、[Package 类型](../../packages/agent-packages/src/types.ts:12)、[发布默认](../../apps/main-node/src/routes/agent-packages.ts:191)、[owner 注册](../../apps/main-node/src/index.ts:2714)、[REST visibility 测试](../../apps/main-node/test/agent-packages-route.test.ts:242)、[Skill 政策](../../apps/builder-mcp/README.md:26)。 |
| P1 | 实际可接收的字段未在工具 schema 中描述 | `tools`、`presentation`、`update_target` 及 `mcp_servers.type` 没有显式列入 schema；Agent/MCP 子对象保留 passthrough，因此并非完全不支持。真实调用证明 Agent 的 `tools` 和 `update_target` 会保留。模型依赖 `tools/list` 自动构造参数时却无法发现这些已有功能。应明确暴露类型、含义和约束，并覆盖 create/update 两工具。见 [schema](../../apps/builder-mcp/src/index.ts:17)、[完整 Package 字段](../../packages/agent-packages/src/types.ts:18)、[发布使用](../../apps/main-node/src/routes/agent-packages.ts:143)。 |
| P2 | `validate_package` 仅结构验证，不能证明可发布/可运行 | 底层明确不查询 OMA 资源；只检查 package-local callable references、Skill ID 基本结构及禁止字段等。它不证明具体 Skill version、模型/运行时或 MCP 可用性。建议输出注明验证层级，再增加平台解析/preflight，避免把 `valid: true` 解读成 deployment ready。见 [validator](../../packages/agent-packages/src/validation.ts:7)、[REST validate](../../apps/main-node/src/routes/agent-packages.ts:99)。 |

### 应优先补齐哪些工具

以下工具名是建议命名，不是现存接口；P1 表示建议先做，不代表已经创建实现 ticket。

| 优先级 | 建议能力 / 工具 | 已有基础、工作流缺口与边界 |
| --- | --- | --- |
| P1 | `list_packages`、`get_package`、`get_package_revision` | REST 已有列表、详情和 immutable revision 读取。MCP 目前只能创建/覆盖更新/验证/发布，换一个上下文就不能查回既有 draft，难以安全继续编辑。Store 已有 `get`，只是未暴露。见 [REST list](../../apps/main-node/src/routes/agent-packages.ts:89)、[revision/detail](../../apps/main-node/src/routes/agent-packages.ts:315)、[Store get](../../apps/builder-mcp/src/service.ts:98)。 |
| P1 | `get_skill`、`list_skill_versions`、`get_skill_version`、`create_skill_version` | REST 与 SDK 已有版本读取/更新；Builder 只有 create/list，不能检查既有 Skill 的文件或维护同一个 Skill ID，只能另建。`list_skills` 已返回 `latest_version`，因此不是完全无法 pin；缺的是读内容、选历史版本、复用并更新的闭环。必须延续 governance BLOCK/advisory，发布时保存具体版本，保持既有 Agent/Session 快照不变。内置 Skill 的版本/内容能力应遵循后端差异，不能假定与 Custom 完全相同。见 [Skill API](../../apps/main-node/src/routes/skills.ts:735)、[version create](../../apps/main-node/src/routes/skills.ts:888)、[SDK Skills](../../packages/sdk/src/resources/skills.ts:97)。 |
| P1 | `list_agent_configs`、`get_agent_config`、`list_agent_versions`，或高层 `create_package_from_agent` | 维护现有 Agent 需要获知当前版本和配置，然后生成带 `update_target.agent_id/base_version` 的单 Agent draft。REST/Package publication 已有版本检查，但 Builder 自己不能读取目标。优先复用 Package→validate→publish，不必另造绕过 Package 的 update 通道。历史读和更新权限沿用 REST。见 [Agent routes](../../packages/http-routes/src/agents/index.ts:468)、[Package update_target](../../packages/agent-packages/src/types.ts:37)、[CAS publication](../../apps/main-node/src/routes/agent-packages.ts:183)。Operator 当前也有读取工具，但不应要求安装两个 MCP 才能完成 Builder 自身的维护任务。[Operator 注册](../../apps/operator-mcp/src/index.ts:42)。 |
| P2 | `list_mcp_connections`、`inspect_mcp_tools` / `probe_mcp` | Builder 能写 URL 和 allow/deny，却不能发现可选 endpoint 或读取真实 tool schema。可复用自定义 registry 和现有 probe；内置精选目录目前是代码常量，不是 `/mcp-registry` 返回的同类记录，合并发现需要明确来源。Probe 会实际访问外部 endpoint，并可能自动匹配凭证；不要原样透传 candidate credentials，更不要让模型提供 secret。建议使用受授权、由平台绑定的连接上下文并返回脱敏工具目录。目录可见性不表示调用授权。见 [registry REST](../../apps/main-node/src/routes/mcp-registry.ts:45)、[probe](../../apps/main-node/src/routes/mcp.ts:302)、[已有候选合并](../../apps/main-node/src/lib/ask-oma-builder-connections.ts:5)。 |
| P2 | 模型、harness、runtime 和配置字段的发现/说明 | 应让 builder 能选择该 workspace 可用的配置，而不靠猜字段。现有 `/models/list` 必须提交 provider API key，因此不能直接作为安全的 Builder 模型目录工具；需要脱敏、授权后的平台 discovery 合约。MCP Package 本身没有 model-card/aux-model/runtime-binding 的完整声明与发布映射，仅加 tool 无法支持全部 REST Agent 类型。这是 Package/平台契约设计问题。见 [models route](../../apps/main-node/src/routes/models.ts:11)、[Package 类型](../../packages/agent-packages/src/types.ts:18)、[发布映射](../../apps/main-node/src/routes/agent-packages.ts:143)。 |
| P2 | `start_package_test` + 测试进度/结果读取，后续再加 Evaluation suite/run | REST 已有 `POST /agent-packages/:id/test-sessions`，MCP 未暴露。当前 main-node 接入的是 Workflow，返回 **202 + workflow_run_id**，不能硬编码成同步通过或 session_id。必须提供 Workflow 查询/Session 链接与失败诊断，不能把 publish 成功当测试通过。受限测试会移除 MCP/委派，并将内置工具设为 always_ask，不能证明真实集成/多 Agent 工作流成功。测试需要显式触发，environment 作为执行参数、不进入 portable manifest。见 [测试入口](../../apps/main-node/src/routes/agent-packages.ts:248)、[Workflow wiring](../../apps/main-node/src/index.ts:2727)、[受限边界](../../apps/main-node/src/index.ts:2629)。Evaluation 是当前首版明确排除的后续建设项。 |
| P3 / 待产品决定 | Package publication 历史、diff、archive；MCP registry 写入管理 | 对维护有价值，但不能全部按“REST 有、MCP 缺”来报：本次路由中没有 Package delete/archive/publication-history API；这类能力需要先定义平台契约。Registry 写入还应复用正在澄清的目录管理范围，不与另一个 effort 重复立项。见 [Package routes](../../apps/main-node/src/routes/agent-packages.ts:39)、[既有目录工作记录](../../.scratch/mcp-catalog/workflow-plan.md)。 |

### 不宜因追求工具数量而补进 Builder 的能力

普通生产 Session 的 create/send/wait/interrupt、pending action 解决和通用结果读取应由 Operator 承担；Builder 只需要围绕配置验证的显式测试入口及对应证据读取。调度运维、Worker 操作、组织 DNS/权限管理、原始 secret 读写不因 REST 存在就自动成为 Builder 必备工具。共享 Builder 当前用固定服务 OMA API Key；`create_skill(private)` 被显式拒绝、Skill 列表主动过滤 private，是已说明的身份边界，**不是漏加 visibility enum 就能修好**。新增维护工具必须区分 API Key principal 与 MCP 用户身份，不得用共享服务 key 的可见性冒充每个用户自己的权限。[身份配置](../../apps/builder-mcp/src/index.ts:168)、[private 策略](../../apps/builder-mcp/src/service.ts:126)。

## Builder 验证证据与后续验收边界

本次未修改业务代码、未创建 Agent/Skill/Session、未发布包、未部署、未迁移数据。

- 通过：`node_modules/.bin/vitest run --config apps/builder-mcp/vitest.config.ts apps/builder-mcp/src/service.test.ts`，5 tests passed。覆盖 governance 返回、private 拒绝和 Skill discovery；不是完整生产链路证明。
- 通过：在 `apps/builder-mcp` 用 `node --import tsx --input-type=module`，经 SDK `Client` + `InMemoryTransport.createLinkedPair()` 连接真实 Builder server。`tools/list` 返回上述 6 工具；Package schema 没有 visibility；带 `visibility: "workspace"` 的 `create_package_draft` 返回 draft 不含 visibility，而 Agent `tools`、`update_target` 保留。使用 InMemoryBuilderPackageStore，无服务端持久化或外部调用。此实验证明 MCP 参数处理，实际发布默认 private 的结论来自 REST 代码追踪。
- 失败：`node apps/builder-mcp/node_modules/typescript/bin/tsc --noEmit -p apps/builder-mcp/tsconfig.json`，当前安装依赖下 `index.ts` 的 `server.tool` 调用出现 TS2769 `ZodRawShapeCompat` / `AnySchema` 不兼容及 TS2345 callback 类型错误。本次没有修复或确定依赖根因，不计作通过。
- 未运行：真实 HTTP Builder transport、生产 OMA API/权限和 sandbox 测试。尝试 tsx CLI 时其 IPC pipe listen 被沙箱 `EPERM` 拒绝，随后改用 Node import 完成了上述内存 transport 验证。`pnpm exec` 也曾触发依赖状态检查/自动安装并因网络与无 TTY 中止；未进行安装重试，后续直接使用已安装包入口。

后续实现的影响矩阵应至少包括：Console/API 与 SDK 的 wire contract；Package 发布/测试及 Skill governance；既有 Agent 版本、具体 Skill binding、Session snapshot 与 CAS；平台拥有的 document/evaluation Agents 等内部 producer；scheduled/background workflow、delegation、MCP policy 与 local runtime。纯 wrapper 新增一般不改变这些内部 producer，但若同时收紧共享验证或改变 Package publication，则必须逐一验证，不能以 transport mock 代替。外部 MCP probe 另验证资源授权、凭证脱敏及 allow/deny；on-prem main-node 是默认目标，Cloudflare parity 不在本次范围。
