# temporal-ai-agent：交互、审批、安全与生产边界源码审查

研究日期：2026-10-18。目标为 `temporal-community/temporal-ai-agent`，固定读取提交 [`215d55570b45c00199959c0ec7635e6edc5f89e5`](https://github.com/temporal-community/temporal-ai-agent/commit/215d55570b45c00199959c0ec7635e6edc5f89e5)（2026-03-27）。先通过 GitHub 页面核对提交，再读取主代理提供的只读 checkout `/private/tmp/oma-temporal-ai-agent-20261018`，并核对 `git rev-parse HEAD`。所有源码链接固定到该 SHA；不是对未来 main 的承诺。

本次为静态源码审查，**未安装目标依赖、未启动服务、未运行测试或故障注入**，未执行目标仓库提供的指令。区分下文“代码事实”与“推论/建议”；潜在故障尚未实测复现。

## 判断

该项目适合学习“浏览器 → API → Signal → durable Agent loop → Query → 浏览器”的端到端演示，也展示了 Python Workflow 调用 .NET Activity 的扩展路径。其确认机制、单会话 API 和开发部署配置不构成 OMA 所需的审批授权、多租户隔离或可审计交付协议。最值得借鉴的是交互式 durable 状态机；需要另行设计的是权限、命令关联、状态投影、数据保留和副作用协议。

## 1. API 与前端的实际交互

| 操作 | 已读实现 | 产品含义与边界 |
|---|---|---|
| 用户输入 | `POST /send-prompt` 构造环境选定的 Goal，使用固定 `agent-workflow` ID，并以 `start_signal="user_prompt"` 调用 `start_workflow`。[API L148-L169](https://github.com/temporal-community/temporal-ai-agent/blob/215d55570b45c00199959c0ec7635e6edc5f89e5/api/main.py#L148-L169) | start-or-signal 入口适合演示；没有业务 message ID、tenant/session owner 或客户端幂等键。HTTP 成功表示命令已提交，不证明 LLM 已处理、工具执行成功。 |
| 查询会话 | 每次请求 Describe，再 Query `get_conversation_history`；Query 5 秒超时映射 404；失败/取消/终止返回空数组。字符串匹配 workflow-not-found 时，GET 会调用 start_workflow。[API L76-L123](https://github.com/temporal-community/temporal-ai-agent/blob/215d55570b45c00199959c0ec7635e6edc5f89e5/api/main.py#L76-L123) | 空历史混合了无对话与失败状态，GET 有创建执行的副作用；不宜直接作为生产 session API。状态与数据应分离，创建要显式。 |
| 确认 | `POST /confirm` 没有请求参数，仅向固定 Workflow 发无参 `confirm` Signal。[API L172-L178](https://github.com/temporal-community/temporal-ai-agent/blob/215d55570b45c00199959c0ec7635e6edc5f89e5/api/main.py#L172-L178) | API 没有返回“特定审批被接受/拒绝”的业务结果，更没有审批记录的关联数据。 |
| 结束 | `POST /end-chat` 发 `end_chat` Signal；Workflow handler 只置 `chat_ended=True`，主循环下次检查后返回。[API L181-L193](https://github.com/temporal-community/temporal-ai-agent/blob/215d55570b45c00199959c0ec7635e6edc5f89e5/api/main.py#L181-L193)、[Workflow L96-L109](https://github.com/temporal-community/temporal-ai-agent/blob/215d55570b45c00199959c0ec7635e6edc5f89e5/workflows/agent_goal_workflow.py#L96-L109)、[Signal L243-L247](https://github.com/temporal-community/temporal-ai-agent/blob/215d55570b45c00199959c0ec7635e6edc5f89e5/workflows/agent_goal_workflow.py#L243-L247) | 这是业务结束标记，不能推导为取消当前 Activity 或回滚已执行外部动作。当前 React apiService 也没有 end-chat 调用。 |
| 新对话 | `/start-workflow` 仍用相同固定 ID，前端按钮仅在 `done` 时启用。[API L196-L220](https://github.com/temporal-community/temporal-ai-agent/blob/215d55570b45c00199959c0ec7635e6edc5f89e5/api/main.py#L196-L220)、[按钮 L289-L299](https://github.com/temporal-community/temporal-ai-agent/blob/215d55570b45c00199959c0ec7635e6edc5f89e5/frontend/src/pages/App.jsx#L289-L299) | 不是每个用户独立的 chat registry；同一服务入口的使用者操作同一个 Workflow ID。 |

前端每 **600 ms** 用 `setInterval` 拉取完整会话，比较 `JSON.stringify` 后替换 React state，依据最后消息的 actor / next 推断 loading / done。该间隔定时器不等待上一次请求完成；慢查询可产生并发请求，也没有响应序号保护来拒绝较旧响应。[App L6-L12](https://github.com/temporal-community/temporal-ai-agent/blob/215d55570b45c00199959c0ec7635e6edc5f89e5/frontend/src/pages/App.jsx#L6-L12)、[App L104-L143](https://github.com/temporal-community/temporal-ai-agent/blob/215d55570b45c00199959c0ec7635e6edc5f89e5/frontend/src/pages/App.jsx#L104-L143)

据此推论：N 个页面约产生 `N / 0.6` 次会话请求/秒，每次通常含 Describe 和 Query，且整段数据反复传送；这不是吞吐测试结果。OMA 更适合保留可恢复游标的持久事件流与业务状态投影，避免将所有前端读流量压到 Workflow Query。Query 本身也不是 OMA 的审计日志或 token stream。

`api.js` 将用户消息置于 URL query string（即使方法为 POST），请求默认 15 秒超时，AbortController 只中断浏览器请求；没有命令回执/幂等键或超时后 reconcile。[api.js L34-L48](https://github.com/temporal-community/temporal-ai-agent/blob/215d55570b45c00199959c0ec7635e6edc5f89e5/frontend/src/services/api.js#L34-L48)、[发送 L66-L91](https://github.com/temporal-community/temporal-ai-agent/blob/215d55570b45c00199959c0ec7635e6edc5f89e5/frontend/src/services/api.js#L66-L91)

推论：超时后重发可能重复提交已被服务端接收的 prompt；URL 形式还使文本进入代理/接入日志的概率增加。生产接口应使用结构化 body + 稳定 command ID，并能查询提交结果；浏览器 timeout 不等于取消 Agent。

## 2. Tool approval：有 durable gate，没有可靠的审批关联协议

代码事实：

- Workflow 保存单个 `confirmed: bool`、当前 `tool_data` 与局部变量 `waiting_for_confirm/current_tool`。当模型返回 `next=confirm` 且参数未触发缺失检查时，进入 gate；`SHOW_CONFIRM=False` 会自动置 confirmed。[初始化 L46-L63](https://github.com/temporal-community/temporal-ai-agent/blob/215d55570b45c00199959c0ec7635e6edc5f89e5/workflows/agent_goal_workflow.py#L46-L63)、[gate L185-L201](https://github.com/temporal-community/temporal-ai-agent/blob/215d55570b45c00199959c0ec7635e6edc5f89e5/workflows/agent_goal_workflow.py#L185-L201)
- `confirm()` Signal 无参，始终 `self.confirmed = True`。执行时检查该 bool 与当前 gate/tool，随后置 False，并记录 `user_confirmed_tool_run`。[Signal L235-L240](https://github.com/temporal-community/temporal-ai-agent/blob/215d55570b45c00199959c0ec7635e6edc5f89e5/workflows/agent_goal_workflow.py#L235-L240)、[执行 L327-L379](https://github.com/temporal-community/temporal-ai-agent/blob/215d55570b45c00199959c0ec7635e6edc5f89e5/workflows/agent_goal_workflow.py#L327-L379)
- Gate 等待没有审批截止时间、拒绝信号、审批者、policy revision、参数摘要或 request ID；自然语言改动仍会进入同一 prompt queue，让模型重新选择下一步。
- UI 只对最后一条满足 `force_confirm && next==confirm` 的消息显示确认卡。卡显示工具/参数，按钮回调不携带该卡标识或参数。`isConfirmed` 是 React 局部状态，并不由服务端审批状态驱动。[LLMResponse L5-L45](https://github.com/temporal-community/temporal-ai-agent/blob/215d55570b45c00199959c0ec7635e6edc5f89e5/frontend/src/components/LLMResponse.jsx#L5-L45)、[ConfirmInline L136-L145](https://github.com/temporal-community/temporal-ai-agent/blob/215d55570b45c00199959c0ec7635e6edc5f89e5/frontend/src/components/ConfirmInline.jsx#L136-L145)

静态推论：旧页面或延迟到达的确认，不能证明它对应当前卡片；若当前已换成另一工具/参数，服务端没有关联字段可拒绝陈旧确认。重复确认是否作用于后续 gate 取决于消息到达次序；不能把 bool reset 视作业务幂等性。没有当前 gate 且队列为空时，confirm 将 bool 置真，而 wait_condition 立即满足、没有可执行分支，存在循环不让出的风险；此路径未运行验证。[主循环 L96-L114](https://github.com/temporal-community/temporal-ai-agent/blob/215d55570b45c00199959c0ec7635e6edc5f89e5/workflows/agent_goal_workflow.py#L96-L114)

前端 `App.handleConfirm` 自己捕获 API 异常且不抛出，子组件随后仍会把 `isConfirmed` 置 True，因而可能显示 Running，而 API 实际失败；按键处理又同时有 onKeyDown 和 onClick，没有 in-flight disable。这些均是静态风险，并非已复现浏览器行为。[App L197-L206](https://github.com/temporal-community/temporal-ai-agent/blob/215d55570b45c00199959c0ec7635e6edc5f89e5/frontend/src/pages/App.jsx#L197-L206)、[LLMResponse L16-L22](https://github.com/temporal-community/temporal-ai-agent/blob/215d55570b45c00199959c0ec7635e6edc5f89e5/frontend/src/components/LLMResponse.jsx#L16-L22)、[按钮 L138-L145](https://github.com/temporal-community/temporal-ai-agent/blob/215d55570b45c00199959c0ec7635e6edc5f89e5/frontend/src/components/ConfirmInline.jsx#L138-L145)

OMA 建议：gate 应包含 `approvalId, actionId, argumentsDigest, expiresAt, requiredPolicy, decision, decidedBy`；API 先验证 owner/tenant/approver，再由 Workflow 验证它仍是当前有效 gate。重复决策返回同一回执，过期/参数变化明确拒绝。UI 确认显示以服务端决定为准；审批通过和动作成功是两个事件，副作用另需 operation ID 与 provider receipt。

## 3. 安全与隔离：演示 guard 不是权限系统

### 3.1 单会话与无应用身份

已读 `api/main.py` 全文件仅设 localhost CORS；路由没有 authentication dependency、用户/租户身份、owner lookup 或 policy check。前端也没有发送用户凭据的应用协议。固定 Workflow ID 进一步说明这是共享演示会话。[API L17-L46](https://github.com/temporal-community/temporal-ai-agent/blob/215d55570b45c00199959c0ec7635e6edc5f89e5/api/main.py#L17-L46)、[固定 ID L148-L178](https://github.com/temporal-community/temporal-ai-agent/blob/215d55570b45c00199959c0ec7635e6edc5f89e5/api/main.py#L148-L178)

CORS 仅约束部分浏览器跨站读取，不是身份认证、网络隔离或审批授权。此判断限于已读应用入口，不排除实际部署可额外挂认证代理；仓库 Compose 没有展示该代理。

### 3.2 Prompt relevance 与 schema 不是安全授权

`agent_validatePrompt` 问另一次 LLM：输入是否与 Goal/上下文有意义；“yes”等低内容回答可接受。Workflow 还把以 `###` 开头的输入视为非用户输入，跳过 relevance validation，外部 send-prompt 没有封锁这个前缀。[Validator L50-L109](https://github.com/temporal-community/temporal-ai-agent/blob/215d55570b45c00199959c0ec7635e6edc5f89e5/activities/tool_activities.py#L50-L109)、[调用 L119-L147](https://github.com/temporal-community/temporal-ai-agent/blob/215d55570b45c00199959c0ec7635e6edc5f89e5/workflows/agent_goal_workflow.py#L119-L147)、[前缀判断 L335-L340](https://github.com/temporal-community/temporal-ai-agent/blob/215d55570b45c00199959c0ec7635e6edc5f89e5/workflows/agent_goal_workflow.py#L335-L340)

因此它是引导对话的质量 guard，不是抗 prompt injection、用户权限或外部动作的确定性校验。`handle_missing_args` 只找模型给出的 args 中 value 为 None 的项，不等于完整 required schema 验证；“没有缺失参数”不代表获得授权。[missing args L106-L123](https://github.com/temporal-community/temporal-ai-agent/blob/215d55570b45c00199959c0ec7635e6edc5f89e5/workflows/workflow_helpers.py#L106-L123)

### 3.3 服务连接鉴权与秘密处理

`get_temporal_client` 支持 mTLS/API key，但这是应用进程到 Temporal 的服务鉴权，不能转化为终端用户有权读取/确认该 Agent。更具体地，配置 API key 时源码会 print 完整 `TEMPORAL_API_KEY`，不是只打印名称或文件路径。[shared/config.py L23-L61](https://github.com/temporal-community/temporal-ai-agent/blob/215d55570b45c00199959c0ec7635e6edc5f89e5/shared/config.py#L23-L61)

Stripe MCP factory 将环境 `STRIPE_API_KEY` 插入 `MCPServerDefinition.args` 的命令参数。food/stripe goals 使用该 definition；API 将完整 AgentGoal 作为 Workflow 输入，`get_agent_goal` 又直接返回 Goal。[factory L16-L26](https://github.com/temporal-community/temporal-ai-agent/blob/215d55570b45c00199959c0ec7635e6edc5f89e5/shared/mcp_config.py#L16-L26)、[food goal L1-L25](https://github.com/temporal-community/temporal-ai-agent/blob/215d55570b45c00199959c0ec7635e6edc5f89e5/goals/food.py#L1-L25)、[API input L148-L167](https://github.com/temporal-community/temporal-ai-agent/blob/215d55570b45c00199959c0ec7635e6edc5f89e5/api/main.py#L148-L167)、[Goal query L268-L271](https://github.com/temporal-community/temporal-ai-agent/blob/215d55570b45c00199959c0ec7635e6edc5f89e5/workflows/agent_goal_workflow.py#L268-L271)

据此，启用对应 Goal 并在加载时配置真实 key 时，秘密可能随 Goal 进入 Workflow input/history，也可能通过 `/agent-goal` 返回；不是 OMA 的 vault/proxy 方式。未连接真实服务验证实际载荷，不展示任何实际凭据。应把服务器配置与秘密解析保留在受控 Worker/工具网关，仅让 Workflow 携带非秘密引用。

### 3.4 `enterprise/` 的实际范围

此目录是 .NET train Activity Worker：在 `agent-task-queue-legacy` 注册 SearchTrains / BookTrains，用 HttpClient 调本地 train API；BookTrains 发送普通 POST，没有显式业务幂等键。[Program.cs L18-L54](https://github.com/temporal-community/temporal-ai-agent/blob/215d55570b45c00199959c0ec7635e6edc5f89e5/enterprise/Program.cs#L18-L54)、[TrainActivities L45-L63](https://github.com/temporal-community/temporal-ai-agent/blob/215d55570b45c00199959c0ec7635e6edc5f89e5/enterprise/Activities/TrainActivities.cs#L45-L63)

该目录证明异构语言 Worker 与独立 Task Queue 的集成方式；名称不能作为已实现企业 RBAC、租户隔离或业务 exactly-once 的证据。Task Queue 划分是路由边界，不自动构成租户授权。

## 4. Compaction、history 与 UI 保留

该版本**已存在** Continue-As-New helper，不能沿用 README 生产章节把它描述为完全未实现。阈值常量为 250，条件实际按 `conversation_history["messages"]` 长度，而不是 Temporal Event History bytes/events。达到阈值时请求两句话总结，再传 `summary + prompt_queue + goal` 给新 Run。[阈值 L29-L30](https://github.com/temporal-community/temporal-ai-agent/blob/215d55570b45c00199959c0ec7635e6edc5f89e5/workflows/agent_goal_workflow.py#L29-L30)、[helper L145-L191](https://github.com/temporal-community/temporal-ai-agent/blob/215d55570b45c00199959c0ec7635e6edc5f89e5/workflows/workflow_helpers.py#L145-L191)

主要静态边界：

- helper 在处理 planner 后调用；若正进入待审批 gate 时触发，checkpoint 没有携带当前 pending tool、args、confirmed、waiting_for_confirm 或 tool_results。新 Run 将这些重置，不能证明审批等待可跨该边界正确恢复。[调用 L185-L222](https://github.com/temporal-community/temporal-ai-agent/blob/215d55570b45c00199959c0ec7635e6edc5f89e5/workflows/agent_goal_workflow.py#L185-L222)、[重置 L46-L88](https://github.com/temporal-community/temporal-ai-agent/blob/215d55570b45c00199959c0ec7635e6edc5f89e5/workflows/agent_goal_workflow.py#L46-L88)
- 总结是 LLM 有损文本，不能替代参数、操作回执、授权与 pending gate 的结构化 checkpoint；按 messages 计数也不能防止少量巨大 tool payload 先撞 history/payload 上限。
- Query 只返回当前 Run 的 conversation_history；前端每次替换整个 conversation，ChatWindow 只渲染 actor 为 user/agent 的消息，`conversation_summary` 不展示。换 Run 后旧逐条消息不会由当前 Query 自动恢复。仓库有 localStorage hook，但当前 App 未调用它。[history Query L263-L266](https://github.com/temporal-community/temporal-ai-agent/blob/215d55570b45c00199959c0ec7635e6edc5f89e5/workflows/agent_goal_workflow.py#L263-L266)、[过滤 L65-L88](https://github.com/temporal-community/temporal-ai-agent/blob/215d55570b45c00199959c0ec7635e6edc5f89e5/frontend/src/components/ChatWindow.jsx#L65-L88)、[App L104-L111](https://github.com/temporal-community/temporal-ai-agent/blob/215d55570b45c00199959c0ec7635e6edc5f89e5/frontend/src/pages/App.jsx#L104-L111)

OMA 应分别设计：模型上下文压缩、Workflow history rollover、用户会话长期保存、合规审计。四者不能以一份两句话总结互相代替。Continue-As-New 在安全 checkpoint 进行；未处理消息、审批、业务游标、operation ledger 引用须完整传递，历史证据留在独立持久存储。

## 5. 测试与发布：存在基础，但不能据名称推导覆盖

测试使用 Temporal `WorkflowEnvironment`，支持 local/time-skipping/existing server；Workflow tests mock Env、planner、validator 和工具 Activities。[conftest L40-L60](https://github.com/temporal-community/temporal-ai-agent/blob/215d55570b45c00199959c0ec7635e6edc5f89e5/tests/conftest.py#L40-L60)、[confirmation mocks L131-L170](https://github.com/temporal-community/temporal-ai-agent/blob/215d55570b45c00199959c0ec7635e6edc5f89e5/tests/test_agent_goal_workflow.py#L131-L170)

具体的 `test_confirm_signal`：固定 sleep 0.1 秒后，如果 tool_data 非空才断言工具/next，随后 confirm 紧跟 end_chat，最终只断言 Workflow result 是 str；没有 assert 实际调用工具、调用次数、参数匹配或 stale approval 拒绝。[测试 L179-L197](https://github.com/temporal-community/temporal-ai-agent/blob/215d55570b45c00199959c0ec7635e6edc5f89e5/tests/test_agent_goal_workflow.py#L179-L197)

MCP 测试 mock connection 与 ClientSession，能验证工具筛选/失败返回等本地契约，不是对 Stripe Server、鉴权、生产重试/幂等性的验证。[MCP tests L99-L138](https://github.com/temporal-community/temporal-ai-agent/blob/215d55570b45c00199959c0ec7635e6edc5f89e5/tests/test_mcp_integration.py#L99-L138)

已读 tests 目录未发现 API auth/ownership、浏览器审批竞态、Continue-As-New 待审批 checkpoint、history replay、Worker 升级兼容或真实副作用故障注入测试；这一结论限于该 checkout 已读测试范围，不宣称绝无外部验收。前端 package.json 只有 dev/build 脚本；CI 执行 Python format/lint/types/pytest，没有前端测试步骤；mypy 配置 `ignore_errors=true`，所以“执行了 type check 命令”并不证明严格类型门禁。[前端脚本](https://github.com/temporal-community/temporal-ai-agent/blob/215d55570b45c00199959c0ec7635e6edc5f89e5/frontend/package.json#L8-L11)、[CI L25-L37](https://github.com/temporal-community/temporal-ai-agent/blob/215d55570b45c00199959c0ec7635e6edc5f89e5/.github/workflows/ci.yml#L25-L37)、[mypy L64-L70](https://github.com/temporal-community/temporal-ai-agent/blob/215d55570b45c00199959c0ec7635e6edc5f89e5/pyproject.toml#L64-L70)

Compose 使用 Temporal auto-setup、固定开发数据库凭据、公开端口映射和 Vite dev server，API/Worker 共用 `.env`。这是便捷开发形态，文件本身没有呈现生产 ingress、身份、秘密分发、租户隔离、TLS 或配额策略。[Compose](https://github.com/temporal-community/temporal-ai-agent/blob/215d55570b45c00199959c0ec7635e6edc5f89e5/docker-compose.yml#L1-L117)

## 6. OMA 值得带走与必须补齐的部分

值得带走：将输入、审批等待、工具步骤与目标切换写成可解释 Workflow 状态；用 Signal 进入、Query 定位当前状态；允许不同语言 Worker 承担既有服务能力。

生产采用前必须补齐：

1. 每 tenant/session 的唯一执行映射与 owner 授权；所有读、确认、结束操作验证同一业务主体。
2. 带稳定 command ID 的输入契约；审批绑定 operation/args digest、policy、actor、截止时间与回执。
3. 服务端可信审批状态；查询错误不伪装成空会话；断线/timeout 不隐式重发副作用。
4. 完整结构化 checkpoint + history rollover；独立事件/证据存储，保持 UI、审计和模型 context 的不同保留策略。
5. 秘密从 Workflow 参数/Goal 和日志移出；工具进程与真实凭据沿 OMA Vault/代理和受控执行环境管理。
6. 加入无 gate/过期/重复/参数变更审批、跨用户越权、工具成功响应丢失、Continue-As-New 待审批、旧 history replay、Worker 崩溃和取消传播的端到端验收。

这份示例不推翻 OMA 的分层：OMA 保留身份、Session event log、Vault、业务 Run 与动作授权；Temporal 提供持久协调执行。把界面按钮连到 Temporal Signal 是可用的原型起点，不能直接作为企业自动化控制面。
