# temporal-ai-agent：源码、执行原理与 OMA 借鉴边界

研究日期：2026-10-18。源码以只读克隆的 commit `215d55570b45c00199959c0ec7635e6edc5f89e5` 为准，commit 时间为 2026-03-27。所有上游源码链接固定到该 commit，避免 main 或搜索缓存变化。研究方法：静态阅读 Workflow、Activities、Goal/Tool 模型、工具与 MCP 分派、API、测试及 OMA 对应代码；未安装或运行上游依赖，未连接真实 MCP/模型，未执行转账等示例。下面的风险是源码推导，不是现场故障复现。

配套：[交互、安全与测试审查](temporal-ai-agent-interaction-and-production-review-2026-10-18.md)；前序：[OMA 与 Temporal 定位研究](oma-temporal-positioning-and-roadmap-2026-10-15.zh-CN.md)。

## 1. 判断

**这是一个很有价值的 durable agent loop 教学实现，最适合借鉴其执行模型、交互等待和业务能力调用方式。它没有提供可直接替代 OMA 的企业 Agent 平台。**

与 OMA 当前主要差异在执行边界：

| 维度 | 上游项目 | 当前 OMA 主路径 |
|---|---|---|
| Temporal 编排单位 | 模型请求、单次工具执行、用户输入循环 | 一个或多个 Session/业务步骤 |
| Agent loop 所在位置 | `AgentGoalWorkflow.run` | Session 的 Harness，如 `DefaultHarness`（default-loop.ts） |
| 外部执行 | 每个工具通过 Activity 分派 | Harness 内工具执行；Temporal Activity 通过 API 驱动 Session |
| 人工输入 | Signal 追加 prompt 或确认标志 | Session event / tool confirmation；跨步骤也有 Workflow Signal |
| 对话事实 | Workflow 内 conversation history，可 Query | OMA 持久 Session event log，另有流式 buffer |
| 业务约束 | Goal 描述、工具列表、示例对话 | Agent 配置/工具策略/资源授权；更完整自动化契约仍需建设 |

所以它补充了一个选择：Temporal 不仅能编排多个 Agent Session，也能承载一个 Agent 内部的循环。**这不意味着所有 Session 都应改写成 Workflow。**

上游 README 自称 demo；其 architecture-decisions 的 Temporal 论述还注明由模型生成并经少量编辑。本文以执行路径而非这些描述作证据。[README](https://github.com/temporal-community/temporal-ai-agent/blob/215d55570b45c00199959c0ec7635e6edc5f89e5/README.md)、[设计说明](https://github.com/temporal-community/temporal-ai-agent/blob/215d55570b45c00199959c0ec7635e6edc5f89e5/docs/architecture-decisions.md)

## 2. 主循环到底如何运行

入口为 [AgentGoalWorkflow.run:67–223](https://github.com/temporal-community/temporal-ai-agent/blob/215d55570b45c00199959c0ec7635e6edc5f89e5/workflows/agent_goal_workflow.py#L67-L223)。简化后的解释性伪代码如下，并非可运行移植代码：

```python
load_settings_via_activity()
discover_mcp_tools_via_activity_if_needed()
while True:
    await wait_condition(has_prompt or confirmed or chat_ended)
    if chat_ended:
        return history
    if ready_to_execute_confirmed_tool:
        result = await tool_activity(tool_name, args)
        record_result_and_enqueue_followup(result)
        continue
    prompt = prompt_queue.popleft()
    if user_origin(prompt):
        validation = await validate_prompt_activity(prompt, goal, history)
        if rejected(validation):
            record_feedback(validation)
            continue
    decision = await planner_activity(build_context(goal, history), prompt)
    # question / confirm / pick-new-goal / done
    interpret_decision(decision)
    consider_continue_as_new()
```

Planner 不是在 Workflow 中直接访问模型，而是在 `agent_toolPlanner` Activity 中调用 LiteLLM，清理 Markdown code fence 后 `json.loads`，返回 `next/tool/args/response` 等数据。Workflow 只解释这些历史中可重放的数据。[ToolActivities:112–177](https://github.com/temporal-community/temporal-ai-agent/blob/215d55570b45c00199959c0ec7635e6edc5f89e5/activities/tool_activities.py#L112-L177)

### 2.1 为什么这能恢复

Workflow 的本地字段、队列和局部变量不是每行代码都另存一份快照。恢复时，Temporal 使用历史重放控制逻辑，已经记录完成的 Activity 返回历史结果，Signal 重建相应状态，再推进到尚未完成的位置。

例如 planner 已完成且结果已被服务端记录，工具未开始时 Worker 崩溃，恢复可使用原来的决策，而不是因为重放再询问一次模型。但若模型请求已收费、结果尚未成功报告，Activity 重试仍可能再调用模型。工具也有同样的“实际完成但未记录”窗口。[官方 Activity 语义](https://docs.temporal.io/activity-definition)

值得 OMA 借鉴的是**明确恢复边界**。OMA 已有 Session log、模型与工具事件，不能笼统说它完全不持久；但“从事件重建模型上下文”与“由 Temporal 复用某个已完成模型 Activity 的结果”是两种恢复协议。需要用相同故障实验比较，而不能仅凭包装层级判断哪一种更可靠。

### 2.2 动态决策与确定性并不冲突

模型决定本次调用哪个工具，属于 Activity 结果；Workflow 据此调度对应工具 Activity，其命令序列由历史固定。因此一个稳定的解释器可以执行很多不同路径，无需每个用户目标都生成一份 Workflow 程序。

但这里“确定性”指 replay 的命令兼容性，不是模型判断或外部业务操作必然正确。OMA 应校验 decision schema、工具能力绑定、输入和预算，再解释执行。不能将模型返回的字符串直接当成已授权能力。

## 3. 最值得借鉴的五点

### 3.1 小而明确的下一步协议

项目用 `question / confirm / pick-new-goal / done` 表达交互控制，展示“模型提出下一步、代码决定如何执行”的结构。Tool 元数据、Goal 描述和示例对话参与构建 prompt。[模型类型](https://github.com/temporal-community/temporal-ai-agent/blob/215d55570b45c00199959c0ec7635e6edc5f89e5/models/data_types.py)、[prompt 构造](https://github.com/temporal-community/temporal-ai-agent/blob/215d55570b45c00199959c0ec7635e6edc5f89e5/prompts/agent_prompt_generators.py#L73-L147)

OMA 可采用类似的有界交互决策，而不必先做通用 DAG 编辑器。建议的受管协议应增加明确的 `await_input / propose_action / complete / escalate` 语义，以及 goal revision、action reference、失败分类和预算状态。关键业务顺序由代码/Policy 验证；自然语言 Goal 用于指导模型，不独自承担授权。

### 3.2 将缺少信息视为可持续等待的状态

Workflow 通过 Signal 收到输入、confirm 和 end_chat，`wait_condition` 等待状态改变，而不是不断轮询模型。人工数日后返回仍可继续同一流程。等待不等于一个 Activity 必须一直占用执行槽或维持 SSE。[Signals](https://github.com/temporal-community/temporal-ai-agent/blob/215d55570b45c00199959c0ec7635e6edc5f89e5/workflows/agent_goal_workflow.py#L225-L261)

OMA 的跨步骤 delivery 已使用 `condition` 等待审批；但 `runAgentStep` 遇到 Session 内待人工动作时会继续 SSE/heartbeat。可以保持 Session event 为事实来源，将需要长期等待的执行拆成“运行到暂停 → 返回 pending action → Workflow 等已验证的决定 → 恢复同一 Session”。必须处理通知先于等待、重复通知、取消与消息竞争，不能简单增加一个 Signal 就算完成。

这里还要纠正上游 architecture 文档的一处概括：它将 Signals/Queries 统称为进入 history 的交互，但 Query 本身不写入 Workflow history，且读取需要可服务 Query 的 Worker。项目通过 Query 轮询完整对话，不能用来替代 OMA 的持久审计事件流。[官方消息语义](https://docs.temporal.io/develop/python/workflows/message-passing)

### 3.3 环境与工具发现通过 Activity 记录

`get_wf_env_vars` 读取环境配置，MCP list-tools 通过 Activity 执行，结果进入 history；这比在 Workflow 中任意读取当前环境更符合 replay 要求。但 planner 的模型配置仍来自 Activity Worker 的环境，换 Worker 后未完成/重试的模型请求仍可能漂移。Continue-As-New 也重新查询设置，并不意味着整个长期会话永久冻结配置。[环境读取](https://github.com/temporal-community/temporal-ai-agent/blob/215d55570b45c00199959c0ec7635e6edc5f89e5/activities/tool_activities.py#L180-L206)、[MCP discovery](https://github.com/temporal-community/temporal-ai-agent/blob/215d55570b45c00199959c0ec7635e6edc5f89e5/workflows/agent_goal_workflow.py#L410-L447)

OMA 应继续显式固定 Agent Deployment、具体 Skill、模型配置和工具策略；凭据只传安全引用。固定 Worker 代码版本不等于固定业务配置。

### 3.4 Agent 调用已有的确定性业务流程

`tools/fin/move_money.py` 的示例工具会启动另一个名为 `moneyTransferWorkflow` 的 Workflow，投递到 Java task queue。这展示了“Agent 做沟通和参数收集，既有业务服务负责过程”的组合方式。[代码:96–127](https://github.com/temporal-community/temporal-ai-agent/blob/215d55570b45c00199959c0ec7635e6edc5f89e5/tools/fin/move_money.py#L96-L127)

这与 OMA 的 Workflow Capability / Capability Binding 很相容：Agent 可以发起资产 onboarding、数据修复或审批申请，获得受理与 Run 引用，而不需要在一次模型循环里完成全部业务。

不能直接复制示例结果语义：它只 `start_workflow` 并返回 ID，没有等待下游成功；随后修改本地模拟账户 JSON，并返回 money movement complete。工作流 ID 仅由账户对组成，也不能完整区分多次独立转账或保证本地 JSON 更新幂等。这里借鉴的是服务组合边界，而不是转账实现。[示例动作:30–92](https://github.com/temporal-community/temporal-ai-agent/blob/215d55570b45c00199959c0ec7635e6edc5f89e5/tools/fin/move_money.py#L30-L92)

### 3.5 将长流程换代作为显式设计问题

它在 message 数达到 250 时尝试摘要并 Continue-As-New。这个方向值得学习，但“模型上下文压缩”“Temporal history 换代”“业务状态传递”必须分别设计。摘要不能代替未完成动作的精确状态。[helper:145–191](https://github.com/temporal-community/temporal-ai-agent/blob/215d55570b45c00199959c0ec7635e6edc5f89e5/workflows/workflow_helpers.py#L145-L191)

## 4. 源码中不能照搬的边界

| 观察 | 代码依据 | OMA 应采用的做法 |
|---|---|---|
| 审批只是 `confirmed=True`，无工具调用 ID、参数摘要、决定人或有效期 | Workflow confirm:237–240；API confirm:173–178 | pending action ID + digest + approver + expiry，验证后唤醒；区分已受理与已执行 |
| Planner 只 parse JSON，`NextStep` 类型声明不是运行时 schema 校验；缺参只检查已提供键的值是否为 None | Activities parse:156–165；helpers:106–123 | schema-required 字段、类型、enum 和工具绑定均在服务端校验 |
| 业务步骤顺序主要写在 Goal prompt；动态 handler 可按名字找全局 native tool | goals/finance.py；tools/__init__.py；helpers:23–36 | 将可调用集合和业务前置条件强制落实，prompt 只提供语义指导 |
| MCP 请求异常捕获后返回 `success=False`，Activity 正常完成；并非所有错误都会被 Temporal 重试 | Activities:361–429 | 区分可重试依赖故障、业务失败、拒绝与 UNKNOWN，分别处理 |
| 工具结果后续 prompt 无条件写 completed successfully，即使返回 error | prompt generator:184–204 | 根据结构化 outcome 构建上下文，防止失败被叙述成成功 |
| LLM 与工具重试均使用固定 5 秒间隔，最多受 30 分钟 schedule-to-close 约束；没有独立语义纠错/成本预算 | helpers:16–20、39–103；Workflow planner options | 网络重试与业务重规划分开，给模型纠错和工具动作独立上限 |
| MCP server definition 可以包含 env/命令行密钥，并随 Goal/工具参数进入流程 | model definition、mcp_config、API start | OMA Vault 与受控凭据解析，history 只放资源引用；避免敏感 payload/日志 |

具体固定源码：[helpers](https://github.com/temporal-community/temporal-ai-agent/blob/215d55570b45c00199959c0ec7635e6edc5f89e5/workflows/workflow_helpers.py)、[Activities](https://github.com/temporal-community/temporal-ai-agent/blob/215d55570b45c00199959c0ec7635e6edc5f89e5/activities/tool_activities.py)、[prompt generator](https://github.com/temporal-community/temporal-ai-agent/blob/215d55570b45c00199959c0ec7635e6edc5f89e5/prompts/agent_prompt_generators.py)、[native dispatch](https://github.com/temporal-community/temporal-ai-agent/blob/215d55570b45c00199959c0ec7635e6edc5f89e5/tools/__init__.py)、[MCP config](https://github.com/temporal-community/temporal-ai-agent/blob/215d55570b45c00199959c0ec7635e6edc5f89e5/shared/mcp_config.py)、[API](https://github.com/temporal-community/temporal-ai-agent/blob/215d55570b45c00199959c0ec7635e6edc5f89e5/api/main.py)。

### 4.1 Continue-As-New 的状态迁移不完整

helper 仅携带 summary、prompt_queue、agent_goal；新 run 的 `waiting_for_confirm=False`、`current_tool=None`，tool_data/confirmed/tool_results 也未作为精确状态迁移。换代检查发生于 planner 返回并可能刚设置待确认状态之后。

因此，从静态控制流推导：若这一轮达到阈值且正在等待工具批准，新 run 可能失去待执行动作；之后 confirm 仅置位，无法匹配 current_tool/waiting_for_confirm。若 confirmed 保持 true 且队列为空，等待条件还可能持续立即满足而无法推进。自动确认分支也有相似的状态丢失窗口。这里未运行换代路径；summary Activity API/序列化是否另有问题也未验证。[Workflow:184–223](https://github.com/temporal-community/temporal-ai-agent/blob/215d55570b45c00199959c0ec7635e6edc5f89e5/workflows/agent_goal_workflow.py#L184-L223)、[helper:145–177](https://github.com/temporal-community/temporal-ai-agent/blob/215d55570b45c00199959c0ec7635e6edc5f89e5/workflows/workflow_helpers.py#L145-L177)

OMA 若采用，需要版本化的精确 checkpoint：阶段、已验证 action、approval、结果引用、去重信息、输入序号和预算；在安全边界换代。LLM summary 只用于下一轮上下文，不承担业务事实迁移。官方也要求应用显式传递新 run 所需状态。[Continue-As-New](https://docs.temporal.io/develop/python/workflows/continue-as-new)

### 4.2 MCP 支持不能等同于 OMA 的受管 MCP

实际主调用链为 `handle_tool_execution → 按 tool name 调度动态 Activity → dynamic_tool_activity → _execute_mcp_tool`。尽管 Worker 注册了带连接池的 `mcp_tool_activity`，上述主路径没有使用该 pooled 方法。因此不能根据类成员或初始化日志就声称工具调用已复用连接池。[Worker 注册](https://github.com/temporal-community/temporal-ai-agent/blob/215d55570b45c00199959c0ec7635e6edc5f89e5/scripts/run_worker.py#L61-L85)、[dynamic handler](https://github.com/temporal-community/temporal-ai-agent/blob/215d55570b45c00199959c0ec7635e6edc5f89e5/activities/tool_activities.py#L263-L287)

`mcp_list_tools` 对普通字典 inputSchema 使用 `str(dict)`，而下游转换只处理 dict；因此按这些分支组合，schema properties 可能丢失。即使得到 dict，转换也只保留简单 name/type/description，不保留完整 required、nested schema 等约束。`_convert_args_types` 又按字符串外观猜测数字/布尔值，可能改变本应为字符串的 ID。这说明完整 JSON Schema 应在平台保留并执行，不能仅作 prompt 文本。[Discovery](https://github.com/temporal-community/temporal-ai-agent/blob/215d55570b45c00199959c0ec7635e6edc5f89e5/activities/tool_activities.py#L446-L482)、[转换](https://github.com/temporal-community/temporal-ai-agent/blob/215d55570b45c00199959c0ec7635e6edc5f89e5/tools/tool_registry.py#L439-L472)

### 4.3 Multi-agent 需要按真实实现理解

这里的主要机制是同一个 AgentGoalWorkflow 更换 `self.goal`、工具集和提示，而非每个 Agent 都创建一个独立、有各自生命周期的 Workflow/Session。`change_goal` 遍历 code-owned goal_list；`transfer_control` 只返回配置中的 goal。README 也将此模式标作 experimental。

它适合借鉴业务助手的能力切换与转交交互；不能据此推导已经解决 OMA 的并行委派、子会话隔离、取消传播或独立预算。[change_goal](https://github.com/temporal-community/temporal-ai-agent/blob/215d55570b45c00199959c0ec7635e6edc5f89e5/workflows/agent_goal_workflow.py#L301-L315)、[transfer_control](https://github.com/temporal-community/temporal-ai-agent/blob/215d55570b45c00199959c0ec7635e6edc5f89e5/tools/transfer_control.py)

## 5. 对 OMA 的三种架构选择

| 路线 | 变化 | 收益 | 成本/建议 |
|---|---|---|---|
| A：继续 Session 级编排 | Temporal 调用现有 Session API，Harness 不变 | 复用现有多模型、流式、工具、Sandbox 和 ACP；跨步骤恢复 | 作为默认路径；补齐 Session 恢复和证据，不宣称不存在持久性 |
| B：关键动作与长期等待外提 | Agent 提议动作；OMA 校验；Workflow 调用受管动作并等待/核对 | 为重要副作用和审批建立清晰恢复点 | 近期优先，不必将每个 token/model request 都工作流化 |
| C：可选细粒度 durable Harness | Workflow 驱动模型/工具 Activity，OMA 仍持有身份、资源、事件和输出 | 单次模型与工具执行粒度的历史复用 | 只做受限试点；需要重建 streaming、tool policy、checkpoint 和外部 runtime 适配 |

当前 OMA 证据：[runAgentStep](../../apps/workflow-temporal-worker/src/activities/oma-session-activities.ts)、[default loop](../../apps/agent/src/harness/default-loop.ts)、[Harness contract](../../apps/agent/src/harness/interface.ts)、[Session history projection](../../apps/agent/src/runtime/history.ts)、[业务审批 Workflow](../../apps/workflow-temporal-worker/src/workflows/agent-delivery-workflow-v1.ts)。

路线 C 必须回答谁拥有 Agent loop。若引入远端 Workflow 驱动，应新增明确的异步执行协议/执行模式，而不是假定现有 `HarnessInterface.run` 无需变化即可兼容。可以让 Harness facade 启动/附着 Workflow、桥接事件；但需要明确定义何时返回、谁负责 cancel、事件排序和最终持久化，防止两个循环同时推进同一 Session。

即使选 C，仍保留 OMA Session log 作为用户可见对话/审计事实，Temporal history 保存编排事实。Activity 以稳定 execution/decision/action ID 调用受控 OMA 执行 API；大输出只返回 artifact 引用。避免把整个 OMA Session 又当一个 Activity包起来，却误称已经获得单模型调用的细粒度恢复。

## 6. 建议的验证实验与采用门槛

用同一狭窄案例比较 A/B/C，而不是先迁移生产 Harness：Atlas 获取一个异常 → 补充必要信息 → 提议处置 → 等待既有政策要求的决定 → 一个可幂等的业务写入 → 外部核验。

至少观察：

1. 模型决策已记录后杀 Worker：恢复是否重问模型，是否保留相同 decision/action ID。
2. 工具成功但 Activity 完成未上报：是否重复写入，是否进入 UNKNOWN 并核对。
3. 审批等待期间重启、重复审批、修改参数：批准是否只作用于正确动作。
4. Continue-As-New 落在待审批阶段：动作、去重和预算是否精确迁移。
5. API/工具超时：区分 Activity retry、模型重规划与业务失败，避免重试风暴。
6. 同一历史跨 Worker 版本 replay：是否兼容；记录成本、排队延迟、history 大小和事件完整性。

采用 C 的门槛是故障恢复收益明显，且没有损失 OMA 的权限、Vault、流式体验、外部 Harness 接入和审计契约。否则 B 已能获得重要收益，A 继续服务通用交互。

**最终建议：把这个项目当作 durable Agent 运行原理的参考实现，优先学习决策协议、长期等待和业务 Workflow 调用；企业可靠性边界则以 OMA 自有契约补强。**
