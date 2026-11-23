# Open-Atlas 接入 OMA 托管 Data Agent：Open-Atlas 侧实施说明

> 状态：设计已确认，暂缓实施
> 目标项目：Open-Atlas `0.85.x` 及后续版本
> 本文位置在 OMA 仓库，仅作为 Open-Atlas 项目的后续实施输入；当前不修改 Open-Atlas 源码。

## 1. 背景与结论

Open-Atlas 当前同时提供 Semantic Graph、MCP/REST 数据接口、Web App，以及进程内 Data Agent。长期目标是把 Data Agent 的模型调用、工具编排和 Session 生命周期迁移到 OMA 托管：

- Open-Atlas 继续拥有 Semantic Graph、EQL 执行、数据访问控制、指标口径和数据审计。
- OMA 托管 Open Atlas Data Agent、模型、MCP 工具、Vault、Session、流式事件和运行观测。
- Open-Atlas Web App 作为已经注册到 OMA 的第三方 Application，通过现有 OMA REST/SSE 接口使用托管 Agent。
- `POST /mcp/agent` 和 `/api/ask*` 是迁移兼容面，不是长期主调用链。

本阶段不建设 OMA Application Runtime。现有 `app_id` 仅用于 Session 归属和统计；Open-Atlas 后端使用 OMA API Key，并从部署配置中选择固定的 Agent、Environment 和 Vault。

## 2. 目标架构

```text
用户
  -> Open-Atlas Web App
  -> Open-Atlas 后端 OMA Adapter
  -> OMA REST/SSE Session
  -> OMA 托管 Open Atlas Data Agent
  -> OMA Node MCP Binding + Vault
  -> Open-Atlas POST /mcp
  -> Semantic Graph / RBAC / RLS / Metrics / Audit
```

禁止形成下面的双层 Agent 调用：

```text
OMA Agent -> Open-Atlas /mcp/agent -> Open-Atlas 内部 Agent
```

OMA 托管 Agent 应直接调用 Open-Atlas 原始 `/mcp` 工具，其中 `execute_eql` 是默认核心查询工具。

## 3. 实施范围

Open-Atlas 侧后续实施包括：

1. 增加 OMA 连接配置。
2. 使用现有 `clj-http` 实现内部 OMA REST/SSE Client。
3. 在 Chat 调用链引入可切换的 Data Agent Backend seam。
4. 保存 Open-Atlas Chat Session 与 OMA Session 的映射。
5. 把 OMA Session Events 投影成现有 Open-Atlas Web App SSE frame。
6. 支持中断、超时、断线补偿和错误持久化。
7. 分阶段迁移现有 Assistant/Profile 与 provenance 展示。
8. 稳定后逐步退役 Open-Atlas 内部 Agent 调用链。

本阶段明确不包括：

- 修改 Open-Atlas `/mcp` 数据工具实现。
- 在 Open-Atlas 中实现 MCP Client。
- 发布正式 OMA Clojure SDK。
- 建设新的 OMA Application Runtime。
- 把 OMA API Key 暴露给浏览器。
- 一次性删除本地 Agent、`/mcp/agent` 或 `/api/ask*`。

## 4. 部署配置

建议在 Open-Atlas 配置中增加独立的 `:oma` 段，并保留本地/OMA 后端切换：

```edn
{:agent
 {:backend :oma}

 :oma
 {:base-url          "${OMA_BASE_URL}"
  :api-key           "${OMA_API_KEY}"
  :application-id    "${OMA_APPLICATION_ID}"
  :agent-id          "${OMA_AGENT_ID}"
  :environment-id    "${OMA_ENVIRONMENT_ID}"
  :vault-ids         ["${OMA_VAULT_ID}"]
  :connect-timeout-ms 5000
  :read-timeout-ms    600000}}
```

配置约束：

- `:agent :backend` 只接受 `:local` 或 `:oma`。
- 迁移初期默认保持 `:local`，避免升级后静默改变运行方式。
- `OMA_API_KEY` 只允许存在于 Open-Atlas 后端进程环境中。
- Open-Atlas 前端请求不得提交任意 `agent-id`、`vault-id` 或 `environment-id`；这些值由后端配置决定。
- `application-id` 使用 OMA 现有 Applications Catalog 生成的 ID。

当前已验证的 Open-Atlas 实例：

```text
Health: http://fca-vm-dev-edge-3.synnex.org:3009/health
MCP:    http://fca-vm-dev-edge-3.synnex.org:3009/mcp
Version: 0.85.0
Health status: 200 / ready=true / resolvers=123
```

## 5. Clojure Module 设计

建议新增：

```text
src/ent/dx/oma/client.clj
src/ent/dx/oma/sse.clj
src/ent/dx/oma/events.clj
src/ent/dx/agent/backend.clj
src/ent/dx/agent/backend_local.clj
src/ent/dx/agent/backend_oma.clj
```

### 5.1 OMA Client

`ent.dx.oma.client` 封装 Open-Atlas 实际需要的少量 OMA 接口：

```clojure
(defprotocol OmaClient
  (create-session! [client request])
  (chat-stream! [client session-id message on-event])
  (list-events [client session-id opts])
  (interrupt! [client session-id]))
```

该 Module 应隐藏：

- URL 拼接。
- `x-api-key` header。
- JSON 编解码。
- HTTP 状态到领域错误的映射。
- 连接和读取超时。
- SSE InputStream 生命周期。
- `Last-Event-ID`/`after_seq` 断线恢复细节。

Open-Atlas 已依赖 `clj-http 3.12.3`，并已有 `:as :stream` 的 SSE 消费经验，因此不需要增加新的 HTTP Client 依赖。

### 5.2 Data Agent Backend seam

建议在当前 Chat 调用链与 `ent.dx.agent.loop` 之间引入：

```clojure
(defprotocol DataAgentBackend
  (run-turn! [backend request])
  (run-turn-stream! [backend request emit])
  (interrupt-turn! [backend backend-session-id]))
```

两个 Adapter：

- `LocalDataAgentBackend`：包装现有 `agent-loop/run` 和 `agent-loop/run-stream`，保持现有行为。
- `OmaDataAgentBackend`：创建/复用 OMA Session，并调用 OMA REST/SSE。

选择 Adapter 的代码集中在一个构造点，根据 `:agent :backend` 决定。Chat UI、Session Store 和 Admin SSE route 不应分别判断 backend。

## 6. OMA REST/SSE 调用

### 6.1 创建 Session

```http
POST {OMA_BASE_URL}/v1/sessions
x-api-key: {OMA_API_KEY}
content-type: application/json
```

```json
{
  "agent": "agent_open_atlas_analyst",
  "environment_id": "env_default",
  "app_id": "app_open_atlas",
  "vault_ids": ["vault_open_atlas"],
  "title": "Open Atlas Data Chat"
}
```

Open-Atlas 后端不得接受浏览器传入的这些基础设施 ID。

### 6.2 发送消息并消费当前 turn

优先使用单请求 Chat 接口：

```http
POST {OMA_BASE_URL}/v1/sessions/{session_id}/messages
x-api-key: {OMA_API_KEY}
content-type: application/json
accept: text/event-stream
```

```json
{
  "content": [
    {"type": "text", "text": "用户问题"}
  ]
}
```

不建议先 `POST /events` 再连接 `GET /events/stream`，因为两次请求之间可能出现事件竞态，也更难隔离当前 turn 与历史事件。

### 6.3 Interrupt

```http
POST {OMA_BASE_URL}/v1/sessions/{session_id}/events
```

```json
{
  "events": [
    {"type": "user.interrupt"}
  ]
}
```

## 7. SSE Event 投影

Open-Atlas Web App 当前消费的主要 frame 是：

```clojure
{:status "thinking"}
{:status "...navigation progress..."}
{:token "answer chunk"}
{:session-id "local-chat-session-id"}
{:done true :status :ok :turn turn}
{:done true :status :error :error message}
{:heartbeat true}
```

建议映射：

| OMA Event | Open-Atlas frame/行为 |
|---|---|
| `session.status_running` | `{:status "thinking"}` |
| `agent.message_chunk` | `{:token delta}` |
| `agent.mcp_tool_use` | 根据 Open-Atlas tool 名生成安全的导航状态 |
| `agent.mcp_tool_result` | 收集到当前 turn 投影，不直接把原始内容显示给用户 |
| `agent.message` | 当前 turn 最终权威回答 |
| `session.warning` | 记录日志；必要时生成非终止 warning frame |
| `session.error` | 终止为 error，并持久化失败 turn |
| `session.status_idle` | 完成当前 turn |

实现要求：

- `agent.message_chunk` 用于实时显示。
- 最终持久化使用 canonical `agent.message`。
- canonical message 与累计 chunk 相同时不得重复 emit。
- 未识别的 OMA Event 必须忽略并记录 debug 日志，不能导致整个流失败。
- Open-Atlas 原有 heartbeat 继续保留，避免 OMA 工具调用期间的静默连接被代理关闭。
- SSE 解析必须支持 `id:`、多行 `data:`、空行 frame 结束和注释/heartbeat 行。

## 8. Session 映射与本地存储

迁移期继续保留 Open-Atlas 本地 Chat Session，因为 Notes、Standing Requirements、Favorite、Search、Board 和 Session Context 仍依赖它。

每个本地 Session 需要保存：

```edn
{:agent-backend       :oma
 :backend-session-id  "sess_xxx"
 :backend-agent-id    "agent_xxx"
 :backend-agent-version 3}
```

约束：

- 第一轮消息前创建 OMA Session，并立即保存映射。
- 后续消息必须复用同一个 OMA Session，从而由 OMA 保存模型上下文。
- 不得把 Open-Atlas 本地历史再次整体发送给 OMA，否则会重复上下文。
- 如果 OMA Session 已不存在，应明确返回“远端会话不可恢复”，不得静默创建新 Session 并假装延续原上下文。
- 本地删除 Chat 时，初期不级联删除 OMA Session；是否归档远端 Session 作为后续策略决定。

## 9. Assistant/Profile 迁移

Open-Atlas Assistant 当前包含 `system-overlay`、`entity-scope`、`output-contract`、`starter-questions` 和 `tool-allow`。迁移建议：

| Open-Atlas 字段 | OMA/应用侧归属 |
|---|---|
| `system-overlay` | OMA Agent system/Skill |
| `tool-allow` | OMA MCP tool allow/deny policy |
| `output-contract` | OMA Agent instructions；UI 仍可保存展示选择 |
| `starter-questions` | Open-Atlas Web App metadata |
| `entity-scope` | 发现聚焦提示；不能替代 Open-Atlas RBAC/RLS |
| model/provider | OMA Agent/Model Card |

第一阶段可通过部署配置维护 `assistant-id -> OMA agent-id` 映射。选择 Assistant 后创建对应 Agent 的新 OMA Session；已经开始的 Session 不允许中途更换 Agent。

## 10. Provenance 与工具结果

第一阶段先保证：

- Session 创建与复用。
- 流式回答。
- 最终回答持久化。
- 基本工具状态。
- Interrupt 和错误处理。

第二阶段再把 `agent.mcp_tool_use`/`agent.mcp_tool_result` 投影成 Open-Atlas 原有：

- EQL query log。
- Data detail。
- Entity chips。
- Route/provenance map。
- Metric result。
- Transcript。

重点支持 `execute_eql`。其 tool input、结果、`meta.unreached`、`meta.hint`、`meta.empty_because`、`meta.empty_hint` 和聚合元数据应进入 provenance 投影。Open-Atlas Web App 不应依赖 OMA 对任意 MCP tool result 的通用解释。

## 11. 安全要求

- OMA API Key 只能存在于 Open-Atlas 后端。
- 浏览器只能调用 Open-Atlas 自己的 authenticated route。
- 当前 `app_id` 是 attribution，不是安全凭据。
- Agent、Environment、Vault ID 均由 Open-Atlas 后端固定配置。
- OMA Vault 保存访问 Open-Atlas `/mcp` 的 Bearer Token。
- 普通 Open Atlas Analyst 默认开放：

```text
list_entities
list_attributes
search_attributes
execute_eql
analyze_result
compute_metric
plan_query
```

- 普通 Analyst 默认不开放 `execute_mutation` 和 `apply_config`。
- HTTP 可作为当前企业内网阶段的部署方式，但配置和实现不得写死协议，后续应能无代码切换到 HTTPS。

## 12. 错误与恢复

至少区分：

- OMA 未连接/连接超时。
- OMA 401/403。
- Application 已归档。
- Agent、Environment 或 Vault 不存在。
- OMA Session 不存在。
- OMA Session 正在运行，重复提交被拒绝。
- SSE 中断。
- `session.error`。
- `session.status_idle` 带非正常 stop reason。

SSE 断开时：

1. 记录最后一个 SSE event ID/sequence。
2. 使用 OMA JSON events 或带 `Last-Event-ID` 的 event stream 补齐事件。
3. 如果已出现 canonical `agent.message` 和 `session.status_idle`，正常完成本地 turn。
4. 如果无法确认完成状态，保存明确的 interrupted/error turn，不得拼接不完整答案为成功结果。

## 13. 迁移顺序

1. 增加 OMA 配置解析与校验。
2. 实现并单测 OMA REST Client。
3. 实现并单测 SSE parser。
4. 引入 `DataAgentBackend`，Local Adapter 保持所有现有测试通过。
5. 实现 OMA Adapter 和 Session 映射。
6. 接入现有 `/api/admin/chat-stream`，保持前端 frame 契约不变。
7. 完成基本 event 投影与 Interrupt。
8. 在单一测试环境启用 `:backend :oma`。
9. 增加 `execute_eql` provenance 投影。
10. 扩大灰度范围，确认 Open-Atlas 内部 LLM provider 不再被调用。
11. 标记 `/mcp/agent` 和 `/api/ask*` 为 transitional/deprecated。
12. 稳定期后再决定是否删除本地 Agent 实现。

## 14. 测试与验收

### 单元测试

- OMA create-session 请求包含正确 `app_id`、Agent、Environment、Vault。
- API Key 不出现在日志和错误消息中。
- SSE parser 覆盖分片、多行 data、heartbeat、断流和非法 JSON。
- OMA Event 到 Open-Atlas frame 的映射。
- canonical message 不重复输出。
- Session 映射保存和复用。
- Local Adapter 行为保持不变。

### 集成测试

- Open-Atlas Web App 第一轮创建 OMA Session。
- 第二轮复用同一个 OMA Session。
- OMA Agent 通过 Node MCP Binding 调用 Open-Atlas `/mcp`。
- Vault Bearer 正确注入且不进入 Agent sandbox。
- Agent 能调用 `list_entities`、`list_attributes` 和 `execute_eql` 完成查询。
- Open-Atlas Web App 收到流式 token 和 terminal frame。
- Interrupt 能停止 OMA turn。
- SSE 断线后可以确认最终状态或明确失败。

### 迁移完成标准

- Open-Atlas Web App 的 Data Chat 不再调用本地 `agent-loop/run*`。
- 不调用 `/mcp/agent`。
- 不调用 `/api/ask` 或 `/api/ask/stream`。
- Open-Atlas 不再需要模型 Provider API Key 来运行 Data Chat。
- OMA Application 页面可以按 `app_id` 查看 Open-Atlas Sessions。
- OMA Session Event Log 能完整解释模型、工具和最终回答。
- Open-Atlas 数据权限仍由自身 RBAC/RLS 强制执行。

## 15. 后续但非本次范围

- OMA Application-scoped credentials。
- Application -> Agent/Vault/Environment 强制绑定。
- On-Behalf-Of 用户身份透传。
- Application quota 与成本限制。
- 正式 OMA Clojure SDK。
- 完全移除 Open-Atlas 本地 Chat Session Store。
- 把 Open-Atlas Operator、Cartographer 拆成独立托管 Agent。
