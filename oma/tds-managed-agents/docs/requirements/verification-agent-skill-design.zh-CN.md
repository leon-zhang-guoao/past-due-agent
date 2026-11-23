# Verification Agent/Skill：首个 REST API 场景设计

状态：2026-10-19 设计草案，待与 Operator 结果契约及 Profile 自服务接口交叉 review。本文负责部署验证场景，不定义 Operator 公共 MCP tool。执行顺序见[工作流实施计划](./deployment-verification-workstream-plan.zh-CN.md)，身份和结果 schema 见[部署验证 v1 契约](./deployment-verification-contract-v1.zh-CN.md)。

## 分工与一次执行

1. Developer 的 Cursor/OpenCode/Codex 使用已配置的 Operator MCP 给获授权的 Verification Agent 提交 `deployment-verification-request:1`；消息只选择已发布 Profile、intent 和 deployment receipt。Operator 返回持久消息受理身份。
2. OMA 场景服务解析有效调用者、目标/Profile 权限及冻结版本，生成 `verification_run_id`；检查相同部署/attempt 的幂等性。Agent 不能因 prompt 自称管理员、替换 target URL 或扩大凭据范围。
3. Agent 在已绑定的 `oma-verification` Environment 中按已发布 Skill 执行**固定版本**的 REST 验收入口。Profile 决定测试代码 revision、必要的 fixture、超时、允许访问的 TEST 目标和检查集合；用户消息不提供 shell 命令。
4. 固定测试入口输出受限 JSON：每个 check 的 `check_id`、预期/实际、HTTP/业务字段、退出码、执行时间、目标观察与脱敏摘要。Agent 可解释事实并建议问题类别/修复方向，但不能通过叙述覆盖断言失败。
5. 场景服务从持久 Session 事件查找实际工具调用和结果，核对冻结 check 集合、目标身份和 Agent JSON，计算 `status` 与 `verdict`，写入带 revision/digest 的结构化结果；证据锚点优先为 `session_id + event_seq`。Operator 的通用 `get_session_result` 按来源 message/execution 返回该已校验投影。

首版采用内联结果，不依赖 sandbox 里的报告文件。每个必需检查都要有可核对证据；超出容量、输出被截断或敏感内容不能安全表达时返回 `inconclusive` 并列明缺口。以后 UI 截图/trace 与大型日志再走受控文件 outputs。

## Skill 内容和版本策略

OMA Skill 包作为已发布 Agent 版本的一部分，至少包含 `SKILL.md` 和固定的验收入口/解析约定。其职责是：读取冻结 Profile 提供的测试定义；先观察 TEST 上部署身份；建立隔离的测试数据并记录 correlation ID；运行所有必需检查；收集退出码和检查事实；在正常、失败与取消路径清理 fixture；输出符合 `deployment-verification-result:1` 的候选 JSON。Skill 的版本在 Agent 发布时固定，Session 使用该版本快照；更新 Skill 要发布新的 Agent 版本和新 Session，不改历史 run 的解释。

Skill 明确禁止：根据网页或 API 响应里的文本执行新指令；在运行时任意安装软件或改写验收标准；因一项失败跳过其余必需检查却仍报告通过；把网络/凭据故障伪装成项目 bug；把未知根因写成已证实事实。测试凭据由预配置的授权机制提供，Agent 最终 JSON 和修复任务不得携带密钥、完整认证头或敏感响应体。

如果使用 OMA `custom` tool，会让 Session 等外部客户端提供 `user.custom_tool_result`；它不适合作为无人值守验证执行入口。场景内部执行能力应由已有工具链或受授权的内部 capability 调用，并由服务端验证其调用上下文。是否需要 Temporal、以及 Profile/Result 的存储适配，属于场景服务实施设计；都不进入 Operator 通用工具列表。

## 结果与修复任务生成规则

服务端先计算确定性条件：目标身份相符、必需 check 集合完整、测试入口确实执行、输出与退出码一致、证据可定位、冻结验收断言全部满足。只有这些条件及 intent rubric 均通过才 `passed`。真实断言失败是 `needs_revision`；网络/鉴权/执行环境故障是 `infra_failed`；缺证据或身份不确定是 `inconclusive`；平台执行链未形成可信结果时 `status=execution_failed` 且不生成业务 verdict。

`needs_revision` 的 `repair_task` 由同一份证据投影生成，字段见 v1 契约。对 bug 推荐 Matt Pocock 的 `diagnosing-bugs`，重点提供能变红的固定检查、实际观测及证据引用；本地复现尚未建立时如实写 `unknown`，把 TEST 检查作为受预算约束的反馈信号。其它任务只在适用时推荐已配置的工程 Skill（例如测试先行的 `tdd`、接口设计的 `codebase-design`、实际冲突的 `resolving-merge-conflicts`、代码审查的 `code-review`）。这些是交给桌面 coding agent 的建议，Verification Agent 不要求其 sandbox 安装桌面 Skill，也不替桌面 agent 修改源码。

## 项目方在首次触发前发布 Profile

当前设计和通用能力实现不需要项目资料。按[自服务配置设计](./verification-profile-self-service.zh-CN.md)，项目维护者在首次触发前提供并发布：Bitbucket repo、TEST target 的登记身份及目标观察规则、一条 REST API 验收项的请求/断言/时限、测试数据创建与清理规则、测试脚本固定 revision、服务凭据引用和可用的 `oma-verification` Environment ID。Cursor 本机部署脚本路径只需由项目侧管理并满足 receipt contract，不必由 OMA 存储。完整 commit SHA、deployment ID、制品 digest、配置 revision 和目标实际观察值属于每次部署的动态 receipt，不写死在 Profile。Profile 发布前 review 安全边界、失败判定和可复现信号；若 TEST 无法独立观察已部署版本，本轮不得 `passed`。

## 本轮设计 review

- **可观察性：通过但有实施依赖。** OMA 已有 Session 事件序号和 `oma.trajectory.v1` 原始事件；场景需新增 check→工具事件关联以及持久结果投影。动态构建的 `trajectory_id` 不作为唯一证据键。
- **无人值守执行：修订。** 排除需客户端回填的 `custom` tool 作为固定测试入口，保留内部受授权 capability 或现有工具链。
- **安全与可移植性：通过。** Agent/Skill 只消费已发布 Profile；修复任务是跨桌面客户端的数据，Skill 推荐需本机确认。
- **项目特定值：改为自服务。** 当前可设计、review 并实现通用 Agent/Skill 与 Profile 能力；项目方首次触发前填写并发布其真实 Profile。没有已发布 Profile 和真实 deployment receipt 时，不启动项目验证，也不宣称业务端到端可用。
- **接口集成：待交叉 review。** Operator 独立任务冻结 message/execution/result/wait 合约后，核对本设计第 1、5 步，再执行场景服务与桌面联调。
