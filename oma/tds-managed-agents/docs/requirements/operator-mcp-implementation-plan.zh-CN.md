# Operator MCP v1 接口与实施计划

状态：实现前设计基线与自审记录。本文只覆盖通用 Agent 协作；部署验证是客户端场景，不定义任何验证专用 tool。

## 1. 目标与边界

Operator MCP 为 Cursor、OpenCode、Codex 等 coding agent 提供统一入口，负责发现可用 Agent、创建和继续 Session、发送消息、读取持久事件和关联结果、有限等待、响应通用待处理 action，以及请求中断。Builder MCP 继续负责 Agent Package 的 setup/maintenance。Operator 不提供 Agent 配置写入、任意 sandbox 命令、credential 注入或部署/验证场景工具。

设计输入为 `operator-mcp-agent-collaboration-detailed-design.zh-CN.md` 与 `deployment-verification-contract-v1.zh-CN.md`；后者仅用来核对 Operator 的通用结果消费要求，不在此实现其领域模型。

## 2. v1 工具接口

所有工具均返回 `structuredContent` 和兼容 TextContent JSON；错误包含稳定 `code`、可读说明。MCP 层只做参数校验和适配，共享 OMA 服务负责业务授权与数据读取。

| Tool | v1 输入 | 返回与语义 |
|---|---|---|
| `list_agents` | `query?`, `cursor?`, `limit?` | 当前 principal 可用 Agent 摘要和 next cursor；不返回 system prompt 或凭据 |
| `get_agent` | `agent_id`, `version?` | 授权范围内的 operational view：固定版本、名称/描述、task guide（若配置）、execution/result 类型；guide 不授予权限 |
| `create_session` | `agent_id`, `agent_version?`, `environment_id?`, `title?`, `idempotency_key` | receipt 含 `session_id` 及服务端解析的 agent/environment 版本；相同 key+正文重放原 receipt，不同正文 409 |
| `send_message` | `session_id`, `content[]`, `client_message_id` | 仅在 user.message 持久受理后返回 `message_id`, `accepted_seq`, `duplicate`; 同 ID 同正文重放原 receipt，不同正文冲突 |
| `get_session` | `session_id` | 会话状态、最新持久 seq、已注册后台 execution 摘要、pending action 摘要；不得把 Session idle 等同后台完成 |
| `list_session_events` | `session_id`, `after_seq?`, `limit?` | 按持久 seq 升序的有界、安全投影及 next cursor；分页断线恢复 |
| `wait_session_update` | `session_id`, `message_id?`, `execution_id?`, `after_seq?`, `wait_ms` | 至多服务端上限时间；新事件/投影或 `timed_out` + 当前状态/cursor。等待超时不改变任务状态 |
| `get_session_result` | `session_id`, 恰有 `message_id` 或 `execution_id` | 精确来源关联的 conversation/execution 状态与可选 `{schema_ref, summary, data, revision}`；不存在执行返回 `not_started`，不猜最新结果 |
| `respond_to_action` | `session_id`, `action_id`, `expected_revision`, action 对应 typed response, `idempotency_key` | action 仍 pending 且版本匹配时按现有 user event/action contract 解决；重复同决定回原 receipt，冲突拒绝 |
| `interrupt_session` | `session_id`, `reason?`, `idempotency_key` | 表示 interrupt 已受理；分别列出关联执行的取消 `requested/completed/failed/unsupported`，不承诺回滚 |

`list_session_outputs` 留在 v1 后续扩展：首条通用工作结果允许 inline JSON；Operator 不伪造下载引用。所有列表默认分页、限制数量与字段，结果读取校验来源 ID。MCP annotations 仅提示客户端，不作为授权依据。

## 3. 身份、权限与审计

部署采用每调用者 OMA credential（API Key 作为独立 Workspace Principal）或正式 delegated token；禁止把所有调用转换成 admin OMA key。若现有 MCP/OAuth 基础设施无法将来访 credential 映射到 effective principal，则服务不得启动为可写生产模式。

每个 tool 调用在 OMA 服务端校验 tenant + actor + action + resource ownership/Resource Access：Agent discover/use、Session create/read/events/result/action/interrupt 分别检查。Session 私有性和关联 execution/result 不因相同 tenant、Agent 可见或知道 ID 而自动放宽。Agent 版本和 environment 从已授权对象解析；不接受 vault、secret、任意 resource 或执行目标 override。`task_guide` 只描述能力。

审计字段：actor type/id、MCP app/client instance（可选）、operation、session/message/execution、idempotency outcome、时间；不得记录 Authorization、token、secret 或未经脱敏的私密内容。错误不泄漏 stack、credential 或跨 principal 对象存在性（按现有 API 的 404/403 语义统一）。

## 4. 状态与结果语义

`conversation_status` 采用 OMA Session 真实状态；`execution.status` 只来自已注册 projection reader。通用 execution 状态为 `queued | running | completed | failed | cancelled | superseded | not_started`；只有 `completed` 可携带已提交 result。场景业务结论只放在不透明 `result.data`，Operator 不解释 verdict。Session idle 与 execution running 可以并存。

事件游标仅使用持久 seq。message receipt 表示输入 durable accepted，不表示 Agent 已启动或业务成功。result 必须通过 message/execution 精确关联；旧执行不能被 latest reply 覆盖。`wait_session_update` 的 timeout 是传输等待结果，不是 execution failure。

## 5. 代码核实与差距

- `apps/builder-mcp/src/index.ts` 已使用 MCP SDK Streamable HTTP、stateless fresh transport per request；其单一 `BUILDER_MCP_API_KEY` 只适合 Builder 边界，不能直接作为 Operator 的调用者身份授权。
- `packages/http-routes/src/sessions/index.ts` 已有 Session create、事件、interrupt、events 分页/stream、outputs 等通用路由；create 支持可选 idempotency adapter，event append 有 duplicate contract。必须确保 Node/ACP 的幂等与授权路径一致。
- `SessionRoutesDeps.authorizeSession` 当前覆盖 create/update/archive/delete，GET 快路径跳过该 hook；不得直接将这些 GET 当作 Operator 已具备逐资源权限。Operator 需通过新的共享服务授权门或强化复用层，覆盖读事件/结果/outputs/action 和 interrupt。
- `apps/main-node/src/routes/agent-mcp-requirements.ts` 是 MCP credentials 配置前置检查，不是 Agent operational view 或调用授权。
- Workflow run routes 已存在，但尚未证明任意来源 message 到 execution/result 的通用投影 reader 已存在；v1 应先明确只支持已注册 projection provider，缺少 provider 返回 `not_started`/`unsupported`，不得从 agent.message 猜测。
- 工作区初始 `git status --short` 无输出；编码前需再次检查并保留届时存在的改动。

## 6. 实施计划、文件归属、依赖与验收

| 顺序 | 文件/模块归属 | 交付 | 验收 |
|---|---|---|---|
| 1 | `apps/operator-mcp/src/{index,service,schemas}.ts`；`package.json`、tsconfig、部署配置 | 独立 stateless MCP server、工具 schema、统一结构化响应、health 与配置启动校验 | SDK 客户端可 initialize/list/call；未知工具/坏输入给稳定错误；server 不含部署验证工具 |
| 2 | `apps/operator-mcp/src/oma-client.ts` 或共用 service adapter；必要时 `packages/http-routes` 新增只读/权限 service seam | 每请求携带 caller credential 到 OMA；不共享 admin credential；agent/session 操作适配器 | 两 principal 隔离；服务端拒绝越权；日志无 bearer |
| 3 | OMA Session/Agent shared service 与 Node 路由（按核实后最小改动） | operator 必需的 scoped agent lookup/session create/message/event/action/interrupt API；执行投影 provider 接口 | create/send 重试稳定；同 key 异正文冲突；持久 seq 分页；不能权限穿透 |
| 4 | Operator adapter 的 result/wait 模块；execution projection 注册点 | 精确 message/execution result；有界等待及超时 cursor | idle+running 可表达；旧结果准确；缺 projection 不制造结果；wait 超时后可续读 |
| 5 | `apps/operator-mcp` tests 与 repo package scripts | 单元、transport、授权/幂等契约覆盖 | 通过下列最小行为验收；不依赖真实部署验证 Package |
| 6 | `docs` Operator MCP setup 文档（不改 Builder setup 语义） | Cursor/OpenCode/Codex 配置说明，credential 由用户配置 | 至少一个非部署验证 Agent 完成 discover→session→message→result/read 场景 |

依赖：MCP SDK 与 Builder transport 模式；OMA API credential/principal 映射；Agent/Session Resource Access；message durable receipt 与 idempotency store；持久 event seq；后台 execution projection provider。没有 caller identity mapping 或共享授权 seam 时，先补通用平台 seam，不以 MCP 静态共享 key 代替。

最小验收：两 principal 不能互读/驱动私有 Session；create/send 同 key 同正文不重复、异正文冲突；MCP 断线后可按 ID 恢复；conversation idle 与后台 running 可同时读取；result 必须按 message/execution 精确；未知 execution 不读最新回复；过期 action 和越权 interrupt 拒绝；有限 wait 超时返回 cursor 且可再次读取；非部署验证 Agent 使用同样工具。部署/发布/外部环境不在本次验收范围。

## 7. 设计与计划自审（编码前）

### Review 发现

1. 原草案把 Tool 目标列得较全，但容易把 Builder MCP 的单 bearer 服务密钥误当成对调用者的授权。此方案明确要求将 caller identity 透传/委托，并规定无 principal mapping 时不可开放写操作。
2. 现有 Session GET 路径跳过 `authorizeSession`，所以“已有 Session routes”不能证明 Operator 的读取安全。实施计划将共享授权 seam 列为依赖，并要求资源级验证。
3. 原草案提出 execution reader，但当前代码搜索未发现可直接支持 message 精确结果聚合的通用 reader。方案限制为已注册 provider，避免从对话文本推断后台结果。
4. 原工具集包含 outputs，场景契约明确首条链路只需 inline JSON。将 outputs 下载引用推迟，减少 v1 的文件权限和 URL 签发面。
5. action 具体类型及 revision 持久化尚未证明存在。保留 typed adapter 边界；不支持的类型返回 `unsupported`，不能宽松接受任意 event payload。

### 修订结论

以上发现均已反映在第 2–6 节。编码前需用现有数据层再次确认 idempotency adapter、Resource Access 和 execution source 可用性；若缺少必要 seam，应实现最小通用 seam 或将能力明确标为 unsupported，不得以无授权 REST 转发绕过。

## 8. 当前实现状态与明确缺口

已新增 `apps/operator-mcp` 独立 stateless Streamable HTTP 服务，逐请求要求 OMA API Key 或 delegated bearer，并把 caller credential 透传到 OMA；已提供 `list_agents`、`get_agent`、`create_session`、`send_message`、`get_session`、`list_session_events`、有界 `wait_session_update`、`get_session_result` 和 `interrupt_session` tool。`create_session` 转发 OMA 的 `Idempotency-Key`；消息/中断的稳定 ID 用作 event ID，以 OMA 持久事件去重语义为准。

目前 Session GET/事件读取的最终资源权限仍取决于 OMA 现有 API 路由。代码核实显示 session GET 与 events GET 没有统一调用 `authorizeSession` hook；因此不能声称所有 private Session 的 owner/resource-access 隔离验收已通过。生产多调用者使用前，必须补齐 OMA 共享的读授权并进行双 principal 隔离验收。

`get_session_result` 会校验 Session 可读性，但结果 envelope 当前固定回 `unsupported`；没有通用 execution projection provider。`respond_to_action` 也固定回 `unsupported`，因为尚无持久 revisioned generic action resolver。中断只追加 `user.interrupt`，不推断后台 execution 的取消状态。wait 使用持久事件分页轮询，30 秒上限；尚未接入内部事件唤醒。outputs 尚未开放。以上均为明示能力缺口，不应宣传为 v1 已交付。

## 9. 实施后复核

- 单一静态 Builder key 未被复用；Operator 无凭据配置或注入工具，工具 schema 没有部署验证专用输入。
- 输入/输出 ID 保持对 OMA 的引用；结果与 action 在后端能力缺失时明确拒绝，保持“不可从 Agent 文本推断可信结果”的契约。
- 主要剩余风险在 OMA 路由现有 read authorization 覆盖面和 Node/ACP event-ID 去重行为，需在共享 HTTP route / runtime adapter 补齐并通过隔离测试后再供多 principal 生产使用。
