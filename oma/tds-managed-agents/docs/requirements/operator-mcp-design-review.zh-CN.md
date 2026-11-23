# Operator MCP 设计与实施计划评审

评审日期：2026-10-19。范围：通用 Operator MCP 详细设计、实施计划及 on-premise main-node 的相关实现。只记录评审；没有修改业务代码或部署环境。

## 结论

方向成立，可以继续准备 transport、schema 和接口原型；当前文档尚不能作为完整 v1 的实施基线放行。先修订下列四项 P1 契约，并将平台补齐工作排在 MCP 暴露之前，再开始完整 v1 实施。无需重新选择产品方向。

Operator 负责 working with agents、Builder 负责 setup/maintenance、场景结果不透明、Session 与后台执行分离、按来源读取结果、延后 outputs，均与现有领域定义一致。现有 transport 骨架和单项测试只说明 MCP 接入路径可运行，不能证明权限、幂等、结果或 action 契约已交付。

## Standards：平台一致性

### S1 [P1] 修正授权现状判断，并固定 v1 可用的认证和权限模式

定位：`operator-mcp-implementation-plan.zh-CN.md:48,73,86`。

计划把 GET 不调用 `authorizeSession` 解释为需要补齐通用读授权，但忽略了外层边界。`apps/main-node/src/index.ts` 挂载 `resourceAccess.middleware()`；`apps/main-node/src/lib/resource-access.ts` 对 Session 实例及 events 等子路径执行 read/use 决策，并对列表使用授权过滤服务。因此上一轮“Session 读取没有统一资源授权”的结论不准确，应撤回。

实际需冻结的是部署条件：`enforce` 模式阻止拒绝请求，`shadow` 只审计，`legacy` 保留兼容规则。仅透传 credential 不保证私有 Session 隔离。计划应列出 Operator 的后端认证、tenant/principal 解析、Resource Access 模式及失败行为；v1 可固定采用已证实的 OMA API Key，delegated bearer 待正式 resolver 被核实后再声称支持。

修订与验收：复用现有 Resource Access，明确 enforce 为多 principal v1 的启用条件；不要另建与现有策略冲突的授权体系。覆盖两普通 principal（非 admin）的 Agent 发现/use、Session read/use、事件/结果读取；补充撤销 key、失去资源权限及 legacy/shadow 的启用限制。新结果/action 路由也必须经过同一边界。

### S2 [P1] 幂等计划必须包含平台持久模型与可靠派发，不能仅透传 header/event ID

定位：`operator-mcp-implementation-plan.zh-CN.md:19-20,59,84`；详细设计 `5.1`。

详细设计要求 create 按 effective principal + operation + key 去重，但 `packages/http-routes/src/sessions/index.ts:559` 使用 tenant + operation + key。不同 principal 复用 key 可能命中另一主体的 receipt。该流程还在多项输入校验之前 reserve key，计划没有失败清理、处理中恢复或过期策略。

消息问题更直接：`packages/event-log/src/sql/index.ts:70-76` 按 `client_event_id` 去重，不是 event `id`；当前 Operator 仅传 `id`，不能获得其宣称的去重。已有 SQL 去重只看 key，不比较 payload hash；`apps/main-node/src/lib/local-runtime-session-bridge.ts:333-369` 还会入队并生成新的 work ID。即使 event log 去重，仍需防止重复派发。

修订与验收：指定 receipt 表/唯一索引、principal scope、canonical payload hash、平台 message/event ID 映射、accepted_seq、并发冲突、失败恢复和 durable dispatch 边界；重放时重新校验当前授权。覆盖 Node sandbox 与 ACP 两条链的同正文重放、异正文 409、并发重放、不同 principal 同 key、durable accept 后派发前崩溃恢复。create/message/interrupt 分别规定 operation scope，避免事件 ID 相互碰撞。

## Spec：产品契约完整性

### R1 [P1] 结果写入、来源关系和完成通知尚未形成可实施契约

定位：`operator-mcp-implementation-plan.zh-CN.md:24,40,50,60,62,88`；详细设计 `5.2`、`12`。

目前主要规定 reader/provider 名称，缺少通用写入接口、权威存储、revision/digest 分配、generation fence 和投影提交与完成通知的一致性。若结果已提交但持久 seq 没变化，按事件游标等待的客户端可能无法可靠发现结果。普通 Agent 没有指定首个真实结果来源，计划要求的非验证 Agent 结果闭环无法据此实施。

另有身份歧义：receipt 可关联复数 execution refs，而 query 返回单 execution/result；message_id 与 client_message_id 的映射、单消息多执行、跟进消息关联已有执行均未冻结。缺 provider 返回 `not_started` 会把不可观测误报为尚未启动。failed/cancelled/superseded 也没有结构化诊断或副作用字段。

修订与验收：先冻结 writer/reader 类型、来源关联基数、表和唯一约束、授权与写入者权限、结果 revision、状态映射、未知/不支持/未启动的区别。推荐 v1 明确每条任务消息一个 root execution，子执行由 provider 聚合；普通对话 turn 提供可关联的回复结果，声明其不具有业务校验保证，场景结果由其受授权 validator/provider 提交。冻结可靠通知（事务或 outbox）与 subscribe/recheck 流程，并明确事件 cursor 和 projection revision 的关系。加入失败诊断、取消状态和副作用摘要。至少用一个非验证 Agent 通过真实实现完成精确结果读取、旧结果读取、重启恢复和 wait 超时续读。

### R2 [P1] typed action 的持久状态及原子解决协议缺失

定位：`operator-mcp-implementation-plan.zh-CN.md:25,76,80,88`；详细设计 `5.3`。

“typed adapter”还没有定义 action 如何从 tool call/stop reason 产生、action_id 与 tool_use_id 的关系、revision 如何持久化、pending/resolved/expired/cancelled 状态、两种 response schema 或权限映射。CAS 状态修改与 user event 写入若分离，可能发生已解决但没有派发响应的状态。相同决定的重试若先查 pending/revision，又会被自身上次成功拒绝。

修订与验收：固定 tool confirmation/custom tool result 的 discriminated union、action 表或确定性事件派生方案、幂等 receipt 与 CAS 顺序、过期条件和可靠派发。先识别相同已完成重放，再校验新请求的 pending/revision；同时重新验证主体权限。ACP 当前不支持的 action 类型应在能力视图中明确，不可只列出一个永远 unsupported 的工具就通过 v1 验收。覆盖相同决定重放、相反决定冲突、过期 revision、并发解决及解决后重启恢复。

### R3 [P2] 有界响应和 operational view 还缺少可验收的字段/容量约束

定位：`operator-mcp-implementation-plan.zh-CN.md:13,17-18,22-23,28,57`。

目前只限制事件条数，没有规定单事件或完整响应字节上限、允许事件类型/字段、超限时的 cursor 行为及脱敏规则。一个工具结果可能已经很大，分页条数不能保证 MCP 响应有界。Agent operational view 也没有固定字段白名单和版本化说明来源；直接转发现有 Agent detail 会返回 system/config，违反 Operator 设计。wait_ms 限制若没有上游 request deadline，也无法限制 OMA 请求本身阻塞的时间。

修订与验收：定义 Agent/Session/events/result 的 output schema 和字段白名单、容量上限、超限标记与受控补读行为、deadline/abort/error code；确定跳过/截断事件时 cursor 不遗漏可读取内容。使用大工具输出、内部配置字段和上游慢响应做针对性验收。

## 建议实施顺序与放行标准

1. 修订契约：固定认证模式、receipt 与 ID、root execution/result writer/reader、action schema、响应上限和稳定错误。将 typed actions 与真实 source result 保留为完整 v1 的必需能力；开发期 unsupported 不作为完成标准。
2. 平台基础：复用 Resource Access，落实 principal 幂等 scope、receipt 与可靠派发、source links/result 持久化、action CAS、事件/结果通知；明确迁移、索引和具体文件归属。
3. MCP 适配：只暴露已就绪能力，使用 operational view 和 typed output；配置调用 deadline 和有界等待。
4. 验收：平台授权/幂等/并发/崩溃契约测试在前，MCP transport 测试在后；再完成普通 Agent 的 discover→create→send→wait→exact result 及 action/interrupt 真实链路，最后记录 Cursor/OpenCode/Codex 的具体配置与兼容性验证范围。

放行要求：四项 P1 均有明确的数据/接口契约、文件归属和可执行验收；R3 在相应工具对外使用前完成。该修订不需要项目仓库、TEST 目标、部署回执或验证 Profile 的实际值，不阻塞原 session 的验证场景设计。

本轮为静态设计评审，没有运行测试，也没有修改详细设计、实施计划或其他 session 的文件。记录 Standards 2 项、Spec 3 项；最严重的平台问题是 principal 幂等与实际去重路径不一致，最严重的契约问题是结果写入/来源/唤醒链未定义。
