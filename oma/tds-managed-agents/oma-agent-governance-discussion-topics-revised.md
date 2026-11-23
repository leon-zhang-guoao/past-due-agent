# From AI Agents to Managed Agents

## 企业级 AI Agent 治理平台的演进方向与架构趋势

> 本文基于 Anthropic《[The evolution of agentic surfaces: building with Claude Managed Agents](https://claude.com/blog/building-with-claude-managed-agents)》，结合 OMA 当前代码实现，整理为线下讨论材料。
>
> Anthropic Managed Agents 是重要的行业信号与参考实现；OMA 的目标不是复制 Claude Managed Agents，而是探索一个企业级、自托管、harness-agnostic 的 Managed Agent Control Plane。

---

## 讨论结构

四个主题采用相同的四层结构：

1. **Industry / Anthropic Direction** — 行业和 Anthropic 正在如何演进
2. **Why It Matters** — 背后的架构原因与企业价值
3. **OMA Current State** — OMA 当前已经具备什么能力
4. **Discussion & Direction** — 下一步值得讨论和建设什么

四个主题形成一条完整的逻辑链：

```text
What should the platform manage?
        ↓
How should agents run?
        ↓
How do we control execution?
        ↓
How do we prove reliability?
```

---

# 01 — From Agent Framework to Enterprise Agent Control Plane

## Industry / Anthropic Direction

Anthropic Managed Agents 的重要变化，不是又提供了一个 Agent Framework，而是把 Agent 的运行从 Framework 层进一步抽象到平台基础设施层。

过去大多数 Agent 系统关注的是：

```text
Prompt
  ↓
Model
  ↓
Tool Calling
  ↓
Agent Loop
```

这仍然是 Agent Framework / Harness 的视角。

但 Agent 进入生产环境后，需要管理的对象明显增多：

```text
Application
    ↓
Agent Version
    ↓
Deployment
    ↓
Session
    ↓
Environment / Runtime
    ↓
Tools / Credentials / Policy
```

Anthropic 将 `Agent`、`Environment`、`Session` 作为核心资源，并将 Harness 与执行环境解耦，使 Agent 能够在生产环境中持续运行、恢复、审计和扩展。

业内也逐渐形成类似的分层：

```text
Agent SDK / Harness
    负责 reasoning loop

Execution Runtime
    负责实际执行

Control Plane
    负责生命周期、Session、身份、资源、策略、审计和评估
```

这与 Kubernetes 从容器运行时演进到 Control Plane 的过程有相似之处：容器本身不是企业平台，真正让容器进入生产的是围绕它建立的生命周期和治理系统。

## Why It Matters

企业未来很可能同时使用多种 Agent Framework 和 Runtime：

* Claude Agent SDK
* OpenAI Agents
* Strands
* DeepAgents
* Coding Agents
* Browser Agents
* ACP-compatible Local Agents
* 企业自研 Agent

要求所有 Agent 使用同一个 Framework，长期来看可能并不稳定。Framework、模型和 Harness 都会快速变化。

企业真正应该稳定下来的，更可能是：

```text
Agent Registration
Agent Version
Deployment
Session
Environment
Runtime
Identity
Policy
Audit
Evaluation
Lifecycle
```

因此，一个值得讨论的判断是：

> **企业不应该统一 Agent Brain，而应该统一 Agent Management。**

## OMA Current State

OMA 已经具备 Control Plane 的主要骨架：

* Agent Registry 与 Agent Version
* Session 与 Session Event Log
* Environment
* Harness Registry
* Sandbox Execution
* ACP Local Runtime
* Vault 与 Credential Store
* Memory Store 与 Dreams
* Eval Runs、Evaluation Plans 与 Eval Evidence
* Webhook / Event Delivery
* Tenant、Workspace 和 Resource Access

当前 Agent Worker 注册了四类 Harness：

* `default`
* `strands`
* `deepagents`
* `acp-proxy`

其中 `acp-proxy` 将 Agent Loop 委派给用户或企业侧注册的 ACP-compatible Local Runtime；它与 Sandbox Runtime 是两种不同的执行路径。

OMA 当前已经不是单纯的 Agent Framework，而是具备了 Harness-agnostic Control Plane 的基本形态。

不过，`Application → Agent → Deployment → Session` 仍未完全统一为一个平台级资源模型。OMA 已经有 App Catalog、Workflow Application、Runtime Binding 和 Deployment Provenance，但 Deployment 还需要进一步成为明确的一等资源。

## Discussion & Direction

下一步值得强化的不是再造一个更强的 Agent Loop，而是标准化平台资源模型：

```text
Application
    ↓
Agent Version
    ↓
Deployment
    ↓
Session
    ↓
Environment / Runtime Binding
    ↓
Tools / Identity / Policy
```

重点方向包括：

* 明确 Agent Version 与 Deployment 的边界
* 记录完整 Deployment Provenance
* 支持 Deployment Promotion、Rollback 和灰度发布
* 将 Environment、Sandbox Provider、Local Runtime 统一抽象为 Runtime Binding
* 让不同 Harness 共享同一套 Session、Policy、Audit 和 Eval 接口

现场可以讨论：

> **企业真正应该标准化的是 Agent 如何思考，还是 Agent 如何被管理？**

OMA 的方向可以概括为：

> **OMA should not become another Agent Framework. OMA should become the Enterprise Control Plane for Managed AI Agents.**

---

# 02 — Session Truth & Agent Runtime Architecture

## Industry / Anthropic Direction

Anthropic Managed Agents 的一个关键架构原则是：

> **Decouple the Brain from the Hands.**

也就是：

```text
Brain
Model + Harness
      │
      ▼
Control Plane
      │
      ▼
Hands
Execution Environment / Runtime
```

Harness 不必和 Shell、Filesystem、Browser、Code Execution 运行在同一个 Container 中。

这种架构带来的价值包括：

* Sandbox Crash 不必导致整个 Agent Session 消失
* Credential 不必直接进入 Sandbox
* Sandbox 可以独立创建、销毁和替换
* Harness 可以独立升级
* Runtime 可以独立扩容
* Execution Environment 可以运行在企业自己的基础设施中

真正把 Brain 和 Hands 串起来的，是 Session。

Anthropic 将 Session 描述为持续的事件流，记录 Model Call、Tool Call 和结果，并持久化运行历史、Sandbox State 与 Outputs，使长时间任务可以暂停、恢复和追踪。

## Session 正在成为 Agent Runtime 的核心对象

Session 不应只是 Chat History，而应成为 Agent 一次运行的 Durable Coordination Object：

```text
Session
 ├─ Model Calls
 ├─ Tool Calls
 ├─ Tool Results
 ├─ Status Changes
 ├─ Runtime Events
 ├─ Human Intervention
 ├─ Policy Events
 ├─ Workspace Reference
 ├─ Artifact Reference
 └─ Evaluation Reference
```

因此可以形成一个重要的平台原则：

> **Runtime is replaceable. Session Truth is durable.**

不过，这里的 Session Truth 更准确地说是：

```text
Session Event Log
    行为和生命周期的 canonical record

Workspace / Artifacts / Outputs
    与 Session 关联的独立持久化对象

Memory / Eval Evidence
    被 Session 引用的长期知识和评估证据
```

Session Event Log 是 Agent 行为的核心事实来源，但不等于所有状态都直接存储在 Session 中。

## Why It Matters

如果没有持久化的 Session Truth，企业很难做到：

* 任务中断后的恢复
* Tool 调用和错误的追踪
* 生产问题的重建
* Agent 行为审计
* Cost 和 Latency 分析
* Eval Evidence 关联
* Memory / Dreams 的历史输入
* Runtime 替换后的上下文延续

Agent Process 可以死，Sandbox 可以销毁，Harness 可以升级，Model 可以切换，但平台必须保留一份可查询、可审计、可关联的运行事实。

## OMA Current State

OMA 当前已经具备：

* Session 元数据和状态机
* Session Event Log
* 实时 Event Broadcast / SSE
* Harness 调度
* Crash Recovery
* Workspace Snapshot / Restore
* Session Outputs 和 Files
* Outcome Evaluation
* Session Memory Store Binding
* Webhook Event Delivery
* ACP Local Runtime Event Bridge

OMA 的执行路径不只有 Sandbox：

```text
OMA Control Plane
       │
       ├── Isolated / Remote Sandbox
       │      ├─ OpenShell
       │      ├─ OpenSandbox
       │      ├─ LiteBox / BoxLite
       │      ├─ BoxRun
       │      ├─ Daytona
       │      └─ E2B
       │
       └── ACP Local Runtime
              └─ 用户或企业侧注册的 ACP Agent Runtime
```

这使 OMA 可以从 Anthropic 的 Brain / Hands 模型进一步抽象为：

```text
Brain
  ↓
Control Plane
  ↓
Execution Runtime
```

## Discussion & Direction

OMA 下一步可以继续强化：

* Durable Session Contract
* Event Schema 与 Trajectory Schema 的统一
* Session Replay，而不只是 Event 浏览
* Runtime Reattach
* Sandbox Replacement 与 Workspace Restore
* 跨 Runtime 的恢复协议
* Session-level Cost / Latency Accounting
* Session Timeline 中的 Policy 与 Approval 事件
* Session、Artifact、Memory、Eval Evidence 的统一关联模型

需要注意：完整的 Deterministic Replay、跨 Runtime 恢复和透明 Sandbox Replacement 目前仍属于演进方向，不应描述为已经完全实现的能力。

现场可以讨论：

> **Agent 的真正运行实体到底是 Process、Container，还是 Session？**

以及：

> **如果 Runtime 可以随时替换，那么平台唯一必须持久化的东西是什么？**

---

# 03 — Execution Governance for Enterprise Agents

## Industry / Anthropic Direction

传统 AI Security 主要关注：

* Prompt Injection
* API Key 泄露
* Data Leakage
* Model Safety

但 Agent 一旦开始执行真实任务，风险模型就发生了变化。Agent 可能会：

* 执行 Shell
* 修改代码
* 查询或写入数据库
* 调用 ERP API
* 发邮件
* 操作 Browser
* 调用 SaaS 和 MCP Server
* 修改文件
* 执行业务动作

风险链条变成：

```text
User
 ↓
Application
 ↓
Agent
 ↓
Session
 ↓
Tool / MCP
 ↓
Credential
 ↓
Enterprise System
```

因此企业关心的不再只是：

> “Prompt 安不安全？”

而是：

> **这个 Agent 被允许做什么？它实际做了什么？它代表谁做的？使用了什么凭证？影响了哪些系统？**

行业正在将 Agent Security 推向：

* Identity-aware Agent
* Tool-level Permission
* Runtime Isolation
* Credential Proxy
* Secret Vault
* Human-in-the-loop
* Policy Enforcement
* Audit Trail
* Session-level Authorization

Anthropic Managed Agents 的重要设计是：Credential 不应直接放入 Sandbox，而应由平台 Vault 保存，并通过代理按需注入。这样可以降低 Sandbox 被攻破或生成代码被诱导后的 Blast Radius。

## Why It Matters

企业级 Agent Governance 的核心问题可以写成：

```text
Who
can use
Which Agent
in Which Session
to call Which Tool
with Which Credential
against Which System
under Which Policy
and with Which Approval
```

因此，Agent Governance 不应只停留在 Prompt Governance，而应进入 Execution Governance：

```text
Principal
  ↓
Application / Agent / Session
  ↓
Tool / Runtime / Credential
  ↓
Policy Decision
  ↓
Allow / Deny / Ask / Escalate
  ↓
Audit Event
```

## OMA Current State

OMA 已经具备多项治理基础：

### Identity and Resource Access

* Tenant / Workspace membership
* Workspace roles
* Resource ownership
* Resource Access Control
* Runtime tenant authorization

### Tool and Capability Control

* Tool `permission_policy`
* `always_allow` / `always_ask`
* `user.tool_confirmation`
* MCP Tool allow / deny policy
* Environment capability fingerprint
* Sandbox capability constraints

### Credential Isolation

* Vault resource
* Credential Store
* Session-scoped credential preparation
* Outbound Credential Proxy
* Sandbox 不直接获得原始 Credential

### Runtime and Network Control

* Environment networking policy
* Sandbox provider selection
* Runtime Binding
* Local Runtime authorization
* Environment Worker Key

### Audit and Event Evidence

* Session Event Log
* Tool Call Event
* Tool Confirmation Event
* Webhook Event Delivery
* Eval Policy Digest
* Runtime / Sandbox capability evidence

因此，更准确的判断不是“OMA 没有 Governance”，而是：

> **OMA 已经具备分散的身份、资源、工具、凭证和运行时控制能力，但还需要将它们统一为可解释、可审计、可版本化的 Execution Governance 层。**

## OMA Future Direction

建议最终形成统一的治理模型。

### Identity

```text
User
Application
Agent
Session
Service Identity
Runtime
```

### Permissions

```text
Application → Agent
Agent → Tool
Session → Tool
Environment → Capability
Runtime → Tenant
Session → Credential
```

### Credentials

```text
Credential Binding
Credential Scope
Credential Lifetime
Credential Proxy
Credential Rotation
Credential Usage Audit
```

### Runtime Policy

```text
Network Access
Filesystem Access
Shell Access
Package Install
External API Access
MCP Server Access
Sandbox Provider
```

### Approval

```text
Low Risk      → Auto Execute
Medium Risk   → Policy Check
High Risk     → Human Approval
```

### Audit

完整回答：

```text
Who
Did What
Using Which Agent Version
In Which Session
Against Which System
With Which Credential
Under Which Policy Version
At What Time
With What Result
```

## Discussion

这里最适合抛出的核心问题是：

> **未来 Agent Governance 的核心，是治理模型输出，还是治理 Agent 行为？**

建议的判断是：

> **企业真正需要治理的是 Agent 的执行行为。**

---

# 04 — From Observability to Agent Reliability and Continuous Improvement

## Industry / Anthropic Direction

很多 Agent 平台已经提供：

* Logs
* Traces
* Token Usage
* Model Call
* Tool Call
* Session Timeline

但这些主要回答的是：

> “Agent 有没有报错？”

企业最终想知道的是：

> **这个 Agent Deployment 是否可靠、可控、成本合理，并且能持续改善？**

因此 Agent Infrastructure 可能经历这样的演进：

```text
Logs
 ↓
Events
 ↓
Tracing
 ↓
Session Timeline
 ↓
Evaluation
 ↓
Assurance
 ↓
Benchmark
 ↓
Promotion / Rollback
 ↓
Continuous Improvement
```

Evaluation 不应只评价 Model，而应评价完整的 Agent Deployment：

```text
Agent
+ Model
+ Harness
+ Prompt
+ Skills
+ Tools
+ Runtime
+ Sandbox
+ Memory
+ Policy
```

## Deployment-level Evaluation

例如：

```text
Deployment A

Agent A
+ DeepAgents
+ GPT
+ OpenShell
+ Skills A/B/C
+ Policy A
```

与：

```text
Deployment B

Agent A
+ Strands
+ Claude
+ OpenSandbox
+ Skills A/C
+ Policy B
```

真正需要比较的是整个 Deployment，而不是单独比较 Model。

指标可以包括：

* Task Completion Rate
* Tool Accuracy
* Reasoning Success
* Retry Count
* Latency
* Cost
* Human Intervention Rate
* Policy Violations
* Sandbox Failure Rate
* Session Recovery Rate
* Eval Flakiness
* Evidence Coverage

这意味着企业需要的是：

> **Configuration-aware Evaluation，而不是单纯的 Model Benchmark。**

## Memory 与 Dreams 的位置

Memory 不应只被理解为“Agent 记住了用户说过什么”。它也可以成为持续改进闭环的一部分：

```text
Session History
      ↓
Evaluation / Evidence
      ↓
Pattern Analysis
      ↓
Memory Consolidation / Dreams
      ↓
Human Review
      ↓
Policy / Skill / Prompt Improvement
      ↓
Next Deployment
```

但需要区分两个层次：

1. OMA 已经有 Memory Store 和 Dreams Pipeline，可以从历史数据中提炼和维护长期记忆。
2. 自动修改 Policy、Skill、Prompt 并自动 Promotion 到生产环境，仍然属于未来的治理与发布能力。

## OMA Current State

OMA 当前已经具备：

* Eval Runs
* Evaluation Plans
* Scenario Templates
* Deployment Provenance
* Harness / Model / Environment 记录
* Tool Definition Digest
* Policy Digest
* Sandbox Capability Fingerprint
* Trajectory / Session Event Evidence
* Assurance Reports
* Outcome Evaluation / Supervisor Loop
* Memory Store
* Dreams Pipeline
* Scheduled Dream Recovery

因此，OMA 已经开始从“Agent + Model”转向“Deployment-level Evaluation”。

不过当前仍主要是：

```text
Session
  ↓
Eval
  ↓
Evidence
  ↓
Memory / Dreams
```

还没有完全形成：

```text
Session
  ↓
Evaluation
  ↓
Benchmark
  ↓
Promotion Decision
  ↓
Automatic Policy / Skill / Config Optimization
  ↓
Deployment Rollback
```

## OMA Future Direction

建议重点建设：

* 将生产 Session 自动转化为 Regression Case
* 将 Policy Violation 自动转化为 Evaluation Case
* 统一 Eval、Trajectory、Session Event 和 Assurance Evidence
* 对不同 Deployment 做可重复比较
* 建立质量、成本、延迟、风险的综合评分
* 支持 Deployment Promotion / Rollback
* 记录 Eval 与 Policy、Skill、Tool、Runtime 的版本关系
* 将 Dreams 结果纳入人工审核和版本发布流程
* 建立 Production Readiness Gate

## Discussion

这一主题最值得讨论的问题是：

> **企业如何证明一个 Agent 已经 production-ready？**

不是：

* Demo 能运行
* 某个模型 Benchmark 更高
* 单次任务成功

而是：

> **这个 Agent Deployment 是否长期稳定、可控、成本合理、符合治理策略，并且能够在真实生产任务中持续达到目标。**

---

# 四个主题之间的完整逻辑链

```text
01
From Agent Framework
to Enterprise Agent Control Plane

What should the platform manage?
        │
        ▼
02
Session Truth &
Agent Runtime Architecture

How should agents run?
        │
        ▼
03
Execution Governance
for Enterprise Agents

How do we control execution?
        │
        ▼
04
From Observability to Agent Reliability
and Continuous Improvement

How do we know agents are reliable?
```

最终可以把 OMA 的目标定位为：

```text
                         OMA

          Enterprise Managed Agent Control Plane

   ┌────────────────┬────────────────┬────────────────┐
   │                │                │                │
Harness          Session Truth    Execution        Evaluation
& Runtime        & Durable        Governance       & Assurance
Abstraction      Runtime          & Policy
   │                │                │                │
   └────────────────┴────────────────┴────────────────┘
                            │
                      Memory / Dreams
                            │
                            ▼
                 Continuous Improvement
```

Anthropic Managed Agents 是一个重要行业参考；OMA 的差异化方向则是：

* Enterprise-oriented
* Self-hostable
* Harness-agnostic
* Runtime-flexible
* Governance-aware
* Evaluation- and assurance-driven

最终定位可以概括为：

> **OMA is not another Agent Framework. OMA is evolving toward an enterprise, self-hostable, harness-agnostic control plane for managed AI agent execution, governance, and assurance.**

