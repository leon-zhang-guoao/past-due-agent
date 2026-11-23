# 部署验证 v1：身份、结果和状态契约

日期：2026-10-15。状态：拟议契约，尚未实现。适用首个 REST API 项目；执行环境复用服务器端已运行的 `oma-verification`。本文是 [Operator MCP 详细设计](./operator-mcp-agent-collaboration-detailed-design.zh-CN.md) 的场景契约，不向 Operator 增加部署专用工具。

## 1. 实现前提和最小数据链

先交付通用 Operator MCP 的 Agent 发现、Session 创建、消息受理、指定消息/执行的状态与结果读取，以及有界等待。Cursor、OpenCode 和 Codex 先配置获得授权的 Operator MCP；首个自动闭环客户端是 Cursor。没有可用 Operator 入口时，不将 REST 脚本模拟成已完成的桌面协作链路。

首版由验证 Agent 的已发布 Skill 在 `oma-verification` 内执行固定 API 验收脚本。脚本以受约束 JSON 输出检查事实，Agent 最终回复一个结构化 JSON 结果；OMA 验证、持久化并通过通用 Session result 视图返回。无需先在 sandbox 内生成 report 文件，也无需先实现 Session outputs 文件回收。`agent.message` 的原文只作原始记录；最终可消费的 `result.data` 必须经过服务端校验与投影。大体积日志、二进制 trace、截图与长期归档以后再接 outputs；当必需证据无法在响应大小限制内表达时，本轮为 `inconclusive`，不能静默省略后判通过。

项目具体的仓库、TEST 目标、测试入口和验收项不要求在平台设计阶段提供。先实现通用[Profile 自服务配置与发布](./verification-profile-self-service.zh-CN.md)；项目维护者在首次触发前完成 draft、校验、review 和不可变 revision 发布。每次运行的 commit、部署 ID、制品与观察值仍由当次部署脚本生成 receipt，不能预先写死在 Profile。

OMA 内部完成事件唤醒 Operator 的有界等待；outbound webhook 是可选通知。等待超时只返回仍在运行及恢复游标，不改变 run 结果。

## 2. Deployment receipt：证明 TEST 实际部署了什么

Cursor 调用已批准的 TEST 部署脚本。脚本成功并在目标上核对后输出一份机器可读回执：

```json
{
  "schema_ref": "deployment-receipt:1",
  "project_ref": "orders-api",
  "repo_ref": "BITBUCKET/ORDERS/orders-api",
  "commit_sha": "0123456789abcdef0123456789abcdef01234567",
  "target_ref": "orders-test-vm",
  "deployment_id": "orders-test-20261015-00042",
  "artifact_digest": "sha256:artifact-digest",
  "config_revision": "test-config:7",
  "deployed_at": "2026-10-15T16:00:00Z",
  "observation": {
    "method": "GET /version",
    "observed_commit_sha": "0123456789abcdef0123456789abcdef01234567",
    "observed_artifact_digest": "sha256:artifact-digest"
  }
}
```

字段含义和不变量：

| 字段 | 规则 |
|---|---|
| `project_ref`、`repo_ref` | OMA 中预先授权的项目与 Bitbucket 仓库身份；客户端文本不授予权限 |
| `commit_sha` | 完整不可变 Git SHA；工作区未提交内容不作为可发布候选 |
| `target_ref` | OMA 中预先登记的 TEST 目标；不可提交任意 URL/主机作为执行目标 |
| `deployment_id` | 每次实际部署生成的新身份；同 SHA 重新部署也必须不同，且目标上的后续部署使旧 run 失效 |
| `artifact_digest`、`config_revision` | 记录实际安装的制品与影响业务行为的配置；后续重新构建或改配置需重新验证 |
| `deployed_at`、`observation` | 部署脚本声称完成的时间与目标实际版本观察；不能只凭本地脚本退出码判定目标已切换 |

首个项目如果目标暂不能暴露版本端点，应采用已有、可审计的部署清单或制品 digest 核对方式，并在 Profile 中固定观察方法。没有任何独立观察，run 只能 `inconclusive`，不能 `passed`。回执不包含密钥、完整响应体或敏感配置。

## 3. Verification request 与 run identity

Cursor 向已授权的 Verification Agent Session 提交普通消息，消息正文包含固定 schema 的任务数据：

```json
{
  "schema_ref": "deployment-verification-request:1",
  "request_id": "client-stable-idempotency-id",
  "deployment_receipt": { "schema_ref": "deployment-receipt:1", "...": "见上节" },
  "verification_profile_ref": "orders-api-test:3",
  "intent_ref": "order-cancel-acceptance:2",
  "parent_repair_task_id": null
}
```

`request_id` 用于客户端受理重试；相同调用者、Session 和 request ID 携带不同正文时返回冲突。OMA 在授权校验后固定 Profile、验收标准、Agent/Skill 版本和 Environment ID，再创建 `verification_run_id`。创建 Session 或发送消息成功只证明请求被受理，不证明 run 已启动；若 Agent 未调用已绑定验证能力，结果是 `not_started` 或明确失败。

Run 的业务去重键包含 `project_ref + target_ref + deployment_id + artifact_digest + config_revision + verification_profile_revision + intent_revision + attempt`。服务端分配不可猜测的 `verification_run_id` 并记录来源 `session_id + message_id`。重复提交同一 attempt 返回原 run；显式重测同一部署使用新的 attempt，保留旧证据；修复后的新部署使用新的 `deployment_id` 和 run，并引用上一轮 `repair_task_id`。同一 Session 可以关联多个 run，因此结果读取必须指定 message 或 run/execution ID。

### 为什么不直接使用现有 `eval_run_id`

现有 Eval Run 是**评测 Agent** 的对象：记录被评测 Agent/Environment、suite、task/trial、分数及评测复核状态。这里的 Verification Run 是**验收一个已部署应用候选**的对象：记录部署回执、目标、冻结验收计划、每次执行和修复链。两者可以都使用 OMA 的 ID 生成基础设施，但不共用同一个 ID 或 `eval_runs` 记录；否则 `score`、trial、`awaiting_evaluation_review` 等评测语义会被误用为应用部署验收。如果将来专门评测 Verification Agent 的质量，可以在那个 Eval Run 中引用一个或多个 `verification_run_id`，反向关联亦可选。`verification_run_id` 也不等于 Temporal workflow ID、Session ID 或 message ID。

## 4. 两层状态

`run.status` 只描述执行生命周期：

```text
queued → running → completed
                 ↘ execution_failed
                 ↘ cancelled
                 ↘ superseded
```

`completed` 表示验证过程已产生可评估结果，和业务通过是两回事。`verdict` 的英文意思是“判定/裁决”；在此专指**本次部署是否满足冻结的验收条件**，中文界面称“验收结论”。`run.verdict` 仅在 `completed` 时出现：

| verdict | 含义 | Cursor 行为 |
|---|---|---|
| `passed` | 目标身份、全部必需检查及证据完整，intent 验收通过 | 停止自动迭代，提供报告和候选身份供人工复核 |
| `needs_revision` | 证据表明项目行为不符合固定验收标准 | 在授权预算内读取修复任务、修复、产生新部署回执并新建 run |
| `infra_failed` | 环境、网络、认证或工具故障，使检查未能可靠执行 | 暂停编码修复；保留原因，排障或重测 |
| `inconclusive` | 缺少必要证据、目标身份不确定、验收项未运行或结果超出可表达范围 | 暂停并补证据/计划；不得进入人工发布门禁 |

`execution_failed` 表示平台执行链本身没有形成可验证结果；不能把该状态映射为 `needs_revision`。部署目标若被新部署覆盖，未完成的旧 run 标记 `superseded`，旧结果不能写回当前候选的绿色状态。`Session.status = idle` 只说明模型当前未运行；后台 run 可能仍在运行。

不要把 `trajectory.outcome=success` 当作 `verdict=passed`：前者只表示 Session 运行到 idle 且没有 Session 错误；应用验收仍可能失败。类似地，`eval_run.score` 是 Agent 评测指标，不是部署通过率。

## 5. 首版内联结果和报告

Skill 要求 API 验收脚本输出固定结构，至少包括每个必需检查的 ID、状态、预期、观察、HTTP 状态或业务字段、时间、执行退出码、目标身份与证据摘要。Agent 最终回复仅包含一个 `deployment-verification-result:1` JSON 对象。示例：

```json
{
  "schema_ref": "deployment-verification-result:1",
  "verification_run_id": "vr_01",
  "deployment_id": "orders-test-20261015-00042",
  "candidate": {
    "commit_sha": "0123456789abcdef0123456789abcdef01234567",
    "artifact_digest": "sha256:artifact-digest",
    "config_revision": "test-config:7"
  },
  "status": "completed",
  "verdict": "needs_revision",
  "checks": [
    {
      "check_id": "cancel-order-returns-cancelled",
      "required": true,
      "status": "failed",
      "expected": "HTTP 200 and order.status=cancelled",
      "actual": "HTTP 200 and order.status=pending",
      "observed_at": "2026-10-15T16:02:15Z",
      "evidence": {
        "method": "GET /orders/{id}",
        "correlation_id": "oma-vr-01",
        "response_excerpt": "{\"status\":\"pending\"}",
        "event_ref": { "session_id": "sess-verification-01", "event_seq": 47 }
      }
    }
  ],
  "summary": "The cancel API accepted the request but did not reach the required state.",
  "repair_task": {
    "id": "rt_01",
    "kind": "bug",
    "repo_ref": "BITBUCKET/ORDERS/orders-api",
    "source_commit_sha": "0123456789abcdef0123456789abcdef01234567",
    "failed_check_ids": ["cancel-order-returns-cancelled"],
    "reproduction": {
      "profile_ref": "orders-api-test:3",
      "check_id": "cancel-order-returns-cancelled",
      "invocation_ref": "orders-api-test:3#cancel-order-returns-cancelled",
      "red_signal": "GET /orders/{id} returns status=pending after the specified limit",
      "local_reproduction": "unknown",
      "missing_reproduction": "No local fixture or command has been established yet"
    },
    "expected": "Order reaches cancelled state within the defined limit.",
    "actual": "Order remained pending.",
    "evidence_refs": [{ "session_id": "sess-verification-01", "event_seq": 47 }],
    "change_scope": { "repo_ref": "BITBUCKET/ORDERS/orders-api", "production_deploy_allowed": false },
    "recommended_skills": [{ "name": "diagnosing-bugs", "reason": "A repeatable acceptance check failed; establish a red-capable feedback loop before changing code." }],
    "acceptance": "The same pinned check passes on a new deployment."
  }
}
```

服务端解析并校验整个对象：schema/大小、run 与 deployment 身份、Profile 中必需 check 集合、检查计数与状态、测试工具事件及退出码、证据存在性。仅凭 Agent 自述 `passed`、没有对应测试工具证据或结果被截断时，不能通过。内联大小上限、摘要截断规则与敏感字段脱敏在实施时固定为版本化 contract；超限时返回 `inconclusive` 并说明缺什么，不在首版假装生成了可下载报告。OMA 将验收 JSON 与面向人的摘要从同一份已校验数据提供给 Operator；原始 Agent 消息可用于审计，不是 verdict 的权威来源。示例中的 `verification_run_id`、`repair_task.id` 和 `event_ref` 由服务端写入或逐项核对后才进入最终投影，Agent 不自行分配可信身份或证据指针。

### 与现有 Trajectory 的关系

沿用 `oma.trajectory.v1` 作为 Session 原始事件与工具调用的审计/证据来源，不复制整个 Trajectory 到 `deployment-verification-result:1`。后者是面向本次部署的**已校验业务投影**：冻结候选、逐项检查、验收结论、修复任务和简短证据引用。Trajectory 的 `outcome` 和可选 `reward`/分数不能替代业务结论；原始事件中也可能有不宜直接发给桌面 Agent 的内容，Operator 仅返回按项目权限和脱敏规则允许的证据摘要或受控引用。

当前 `buildTrajectory()` 每次构建都会新生成 `trajectory_id`，因此首版不以动态读取所得的 `trajectory_id` 作唯一、长期稳定的证据锚点。以持久 `session_id + event_seq`（或持久工具调用/执行 ID）定位原始事件；若后续持久化某一版 Trajectory，再附加该快照的 `trajectory_id` 和 digest。验证结果服务端应检查关键 `check_id` 对应的工具调用、退出码和输出，不能只信 Agent 生成的 JSON。

### 面向桌面 coding agent 的修复任务

`repair_task` 只在 `needs_revision` 时存在，是给 Cursor、OpenCode、Codex 消费的版本化**任务数据**，不是给某一客户端写死的 prompt。最小字段包括问题类别、repo 与失败候选、失败检查及冻结计划引用、最小重现入口和红灯信号、预期/实际、脱敏证据引用、允许修改的范围以及重新部署后的验收条件。不能重现时显式标记 `local_reproduction: unknown` 和缺口；不得编造本地命令或把可能的根因写成事实。Jira issue 是可选映射，不是首版必需字段。

Verification Agent/Skill 应按问题类型推荐适用的工程 Skill。对 `kind=bug` 优先推荐 Matt Pocock 的 `diagnosing-bugs`：桌面 Agent 先从受控证据构建能在该问题上变红的反馈回路，再提出可证伪假设、定位和修复；若 TEST 环境才可重现，就用固定验收检查作为红灯，并按预算运行。其他任务可按适用性推荐已配置的工程 Skill，例如明确要求测试先行时的 `tdd`、接口设计的 `codebase-design`、实际冲突的 `resolving-merge-conflicts`、改动审查的 `code-review`。推荐项是能力提示，**不是声称桌面已安装 Skill，也不授予额外权限**；客户端须确认本机 Skill 可用并遵循其适用条件，不可用时按修复任务中的事实和验收条件继续。Verification Agent 负责输出可复现事实和推荐理由，真正的源码诊断与修改由桌面 coding agent 完成。

## 6. 完成、停止与恢复条件

一次自动迭代由 Cursor 驱动；每次真实部署对应一个 run。Cursor 仅在 `needs_revision` 且当前工作区、部署回执、授权范围均匹配、剩余轮数/总时长允许时继续修复。建议首版上限由项目 Profile 与 Developer 任务共同确定，平台记录已用次数；Hook 的 `loop_limit` 只是本地补充，不能代替平台迭代预算。

到 `passed` 时，自动迭代停止并提交冻结候选、完整检查摘要和结果 revision 给人工 double review；人工审批与 production 部署不由普通 Operator Session 自动完成。到 `infra_failed`、`inconclusive`、`execution_failed`、`cancelled`、`superseded`、用户中断、授权失效、等待预算耗尽或修复轮数耗尽时，保存当前位置和下一步原因，不将其标记为通过。

Operator 的通用有界等待以 `session_id + message_id/execution_id + after_seq + wait_ms` 定位对象；内部结果事件唤醒等待，超时返回当前状态及游标。客户端断线重连后先按持久 ID 读取已有状态，再决定是否继续等待或提交新候选，不能把网络重试当成新部署。事件送达及 `agent.message` 先于或后于投影提交时，读取端以已提交的投影 revision 为准；不从事件到达顺序推断 verdict。

## 7. 实施顺序与首条链路验收

1. 定稿上述 v1 契约及 REST API Profile schema、自服务校验/发布流程；项目方在首次触发前再发布真实验收项。
2. 交付通用 Operator MCP 最小可用接口：鉴权、发现/创建/发消息、按源执行读状态与结构化结果、幂等、有限等待及断线恢复；以普通 Agent 验证其通用性。
3. 发布 Verification Agent/Skill，绑定已部署的 `oma-verification`，执行固定 API 验收并输出受限 JSON；OMA 校验并持久化结果投影，发布内部完成事件。
4. 接入 Cursor 原对话、部署回执、有限等待与自动修复；Hook 只负责关联和提前停止时的有限续接。
5. 接 Jenkins/Bitbucket 必需状态和人工复核。大文件 outputs、浏览器 trace、Jira 和 outbound webhook 按实际需求扩展。

首条链路至少演示同一验收项的真实失败、自动修复后新部署的通过、同 SHA 重部署、重复请求、旧 run 晚到、工具故障、缺证据、等待超时和中断恢复；报告和修复任务均能通过 Operator 读取。以上是验收条件，非当前已实现功能。
