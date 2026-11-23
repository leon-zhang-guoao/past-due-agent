# OpenSandbox 示例对 OMA 企业场景的适配研究

研究日期：2026-10-12。OMA 本地基线：`bf0f94c5295c2bc243e419713ccc136f461da47d`。范围以 on-premise `apps/main-node` 和 sandbox-worker 为准。

用户已配置 allinone、playwright 两个 OpenSandbox Environment；本研究以此为输入，未连接实际部署、未运行沙箱，也未验证镜像、网络、SSO 或 MCP。OpenSandbox 上游快照：`c806a49c62ee1fc3baa036165e9044e7b0efd97f`（提交时间 2026-10-12 09:15:52 UTC）；其源码链接已固定到该提交，不能代表企业部署的版本。其他官方文档为读取时内容。本报告区分“官方示例事实”“本地源码事实”和“建议设计”；后者不是现有产品能力承诺。

## 1. 判断与优先级

建议顺序：**E2E 验证 → 有边界的软件交付迭代 → 售后退换货 → O2C / 采购付款全流程**。已有两个 Environment 足以开始前两项的受控 POC，但不能仅凭镜像名称判断企业生产就绪。

OpenSandbox 提供隔离执行环境；OMA 管理 Agent 配置、Session、授权和证据；Temporal 管理跨 Session 的长期业务状态、等待和恢复；ERP、WMS、支付平台、CI/CD 继续负责各自的真实交易。复杂场景的关键增量是这些系统之间的业务契约。

| 场景 | 起步适配度（设计判断） | 主要 Environment | 最有价值的首期范围 |
|---|---|---|---|
| 面向用户的验收验证 | 很高 | playwright | 将自然语言验收条件转成可执行测试，交付步骤、证据、明确结论 |
| 面向测试人员的回归与缺陷复现 | 很高 | playwright；allinone 辅助诊断 | 固定版本测试集，复现失败，分类并生成缺陷报告 |
| Supervisor + Coding + Deployment + Tester | 高；需要编排和权限扩展 | allinone 开发；playwright 验证；部署调用 CI/CD | 一个服务、一项需求、TEST 环境、有限次修复迭代 |
| 售后退换货 | 高；先做规则判断和审批后执行 | allinone 分析；playwright 门户补充 | 一个产品线、一种退货原因、完整 RMA 到退款回执 |
| Order to cash | 中高；依赖系统集成 | API/MCP 为主，两个沙箱作分析/门户执行 | 订单异常协调、对账与人工确认后履约 |
| Order to pay | 中高；先明确业务含义 | 同上 | 若指采购，先做 PO/收货/发票匹配及付款建议 |

“Order to pay”可能指采购订单到供应商付款，也可能指客户下单到支付。下文前者按采购付款设计；后者是 O2C 的支付子流程。采购场景可使用 Procure/Purchase to Pay；包含寻源时是 Source to Pay。[微软官方采购流程定义](https://learn.microsoft.com/en-us/dynamics365/guidance/business-processes/source-to-pay-introduction)

## 2. 哪些 OpenSandbox 示例值得借鉴

| 示例 | 官方实际演示范围 | 对 OMA 的用途与边界 |
|---|---|---|
| [playwright](https://github.com/opensandbox-group/OpenSandbox/blob/c806a49c62ee1fc3baa036165e9044e7b0efd97f/docs/examples/playwright.md) | Headless Chromium 访问页面、读取内容、截图并下载 | E2E 的执行基础；示例没有完整测试集、业务断言或发布门禁 |
| [aio-sandbox](https://github.com/opensandbox-group/OpenSandbox/blob/c806a49c62ee1fc3baa036165e9044e7b0efd97f/docs/examples/aio-sandbox.md) | 创建 agent-infra AIO，经其 SDK 调用 shell/files/browser；文档描述导航，实际脚本主要读取文件和截图 | 开发、探索、交互调试；AIO 服务需额外接入，不能由镜像推导为 OMA 工具已可用 |
| [code-interpreter](https://github.com/opensandbox-group/OpenSandbox/blob/c806a49c62ee1fc3baa036165e9044e7b0efd97f/docs/examples/code-interpreter.md) | 专用 CodeInterpreter SDK 执行多语言代码；还有 K8s Pool 路径 | 数据清洗、对账、报表及规则验证；不提供 ERP 交易或业务编排 |
| [claude-code](https://github.com/opensandbox-group/OpenSandbox/blob/c806a49c62ee1fc3baa036165e9044e7b0efd97f/docs/examples/claude-code.md)、[codex-cli](https://github.com/opensandbox-group/OpenSandbox/blob/c806a49c62ee1fc3baa036165e9044e7b0efd97f/docs/examples/codex-cli.md) 等 coding CLI | 在沙箱运行外部 coding runtime；具体输出/恢复机制取决于 CLI | 借鉴 coding runtime 隔离与结构化输出；接入 OMA 还需权限、事件、取消和恢复适配 |
| [langgraph](https://github.com/opensandbox-group/OpenSandbox/blob/c806a49c62ee1fc3baa036165e9044e7b0efd97f/docs/examples/langgraph.md) | 创建、准备、执行、检查、清理，以及失败时换命令重试 | 借鉴显式状态转移；不能把短流程示例等同于长期业务事务 |
| [deep-agents](https://github.com/opensandbox-group/OpenSandbox/blob/c806a49c62ee1fc3baa036165e9044e7b0efd97f/docs/examples/deep-agents.md) | 将文件和 shell 工具映射到沙箱，写脚本并执行 | 与 OMA Harness/Executor 分层相关；不意味着应替换 OMA 为另一套 Agent 框架 |
| [harbor-evaluation](https://github.com/opensandbox-group/OpenSandbox/blob/c806a49c62ee1fc3baa036165e9044e7b0efd97f/docs/examples/harbor-evaluation.md) | 每个 Trial 独立沙箱，执行 Agent 和 verifier，收集 reward、日志、artifacts | 借鉴独立评估与证据目录；现示例的 oracle/hello task 不是企业验收套件 |
| [K8s PVC](https://github.com/opensandbox-group/OpenSandbox/blob/c806a49c62ee1fc3baa036165e9044e7b0efd97f/docs/examples/kubernetes-pvc-volume-mount.md)、[Docker PVC](https://github.com/opensandbox-group/OpenSandbox/blob/c806a49c62ee1fc3baa036165e9044e7b0efd97f/docs/examples/docker-pvc-volume-mount.md)、[OSSFS](https://github.com/opensandbox-group/OpenSandbox/blob/c806a49c62ee1fc3baa036165e9044e7b0efd97f/docs/examples/docker-ossfs-volume-mount.md) | 挂载不同类型持久卷 | 适合源代码、依赖缓存、文件交换；业务事实与最终证据仍应保存到平台/业务系统 |
| [aks-kata](https://github.com/opensandbox-group/OpenSandbox/blob/c806a49c62ee1fc3baa036165e9044e7b0efd97f/docs/examples/aks-kata.md)、[agent-sandbox](https://github.com/opensandbox-group/OpenSandbox/blob/c806a49c62ee1fc3baa036165e9044e7b0efd97f/docs/examples/agent-sandbox.md) | 特定 K8s 运行时/基础设施集成 | 在强隔离、规模化阶段评估；不是两个现有环境已具备的能力 |
| [desktop](https://github.com/opensandbox-group/OpenSandbox/blob/c806a49c62ee1fc3baa036165e9044e7b0efd97f/docs/examples/desktop.md)、[windows](https://github.com/opensandbox-group/OpenSandbox/blob/c806a49c62ee1fc3baa036165e9044e7b0efd97f/docs/examples/windows.md) | 桌面或 Windows 执行路径 | 企业旧客户端确有需求时单独研究，浏览器 E2E 不需要先引入 |

Playwright 示例 Dockerfile 安装 Python Playwright、Chromium、Node/npm 和 `@playwright/mcp`，但没有显式安装 Node `@playwright/test`。若选择 TypeScript Test runner，需要构建固定版本测试镜像；安装 MCP 包也不代表 MCP 服务已经启动并被 OMA 注册。[官方 Dockerfile](https://github.com/opensandbox-group/OpenSandbox/blob/c806a49c62ee1fc3baa036165e9044e7b0efd97f/examples/playwright/Dockerfile)

AIO 实际脚本使用 OpenSandbox 获取端口 endpoint，再构造 `agent_sandbox` 客户端。应额外验证 endpoint 认证、服务健康和工具映射；脚本与文档的操作描述也有差异，采用时以固定版本源码与实际运行证据为准。[AIO 脚本](https://github.com/opensandbox-group/OpenSandbox/blob/c806a49c62ee1fc3baa036165e9044e7b0efd97f/examples/aio-sandbox/main.py)

Harbor 示例当前文档提示 OpenSandbox backend 需从 git 安装，应核对所选发布版本并固定依赖；其示例范围是预构建单容器任务，不支持 compose 任务。可以借鉴 verifier 和 artifacts 协议，OMA 不必因此引入第二套业务编排。[Harbor 示例限制](https://github.com/opensandbox-group/OpenSandbox/blob/c806a49c62ee1fc3baa036165e9044e7b0efd97f/docs/examples/harbor-evaluation.md)

Code Interpreter 的价值是结构化代码执行接口；普通 Python/Node 数据处理可先用 OMA bash + files，避免为了一个 SDK 名字新增环境。需要 notebook 内核、连续代码上下文或丰富结果类型时，再接专用 SDK 和启动契约。官方脚本显式设置 code-interpreter entrypoint，本地 OMA create 路径没有这个参数。[官方脚本](https://github.com/opensandbox-group/OpenSandbox/blob/c806a49c62ee1fc3baa036165e9044e7b0efd97f/examples/code-interpreter/main.py)

## 3. OMA 已有基础和需要补齐的部分

以下结论来自本地源码，不等同于实际部署验收。

| 检查点 | 当前证据 | 对落地的影响 |
|---|---|---|
| 沙箱执行 | [OpenSandboxSdkClient](../../apps/sandbox-worker/src/opensandbox-session-runner.ts) 包装生命周期、exec 和 files，可按 metadata 查找已建实例 | 两个环境可以承载脚本；无 AIO 浏览器、CodeInterpreter SDK、服务 endpoint 自动桥接证据 |
| 环境策略 | create 只提交连接、image、`timeoutSeconds:null`、metadata；[runbook](../async-sandbox-linux-runbook.md) 明确尚未映射 Environment network/resource policy | 应核对部署侧实际限制，后续补配置传递及有效策略验证；`useServerProxy` 是连接路由选项，不是企业出站授权 |
| 持久化与恢复 | [Remote provider](../../apps/main-node/src/lib/remote-sandbox-provider.ts) 有 attach，但 checkpoint 返回 null，restore 创建新实例 | 容器仍在时重连与容器丢失后恢复是两种能力；不能承诺文件、浏览器状态、解释器状态随重建恢复 |
| 多步交付 | [agent-delivery-v1](../../apps/workflow-temporal-worker/src/workflows/agent-delivery-workflow-v1.ts) 有计划、并行研究/风险、审批、执行、review | 可以扩展为软件交付编排；目前 reviewer 后直接 completed，没有确定性测试结果门禁或修复循环 |
| 业务履行 | [request-fulfillment-v1](../../apps/workflow-temporal-worker/src/workflows/request-fulfillment-workflow-v1.ts) 有验证、并行准备、审批或过期、履行和验证 | 是业务 POC 骨架；验证结果来自 Agent JSON，不是银行/ERP/物流回执 |
| 多角色绑定 | [Catalog](../../packages/workflow-engine/src/types.ts) 和 [Activities](../../apps/workflow-temporal-worker/src/activities/oma-session-activities.ts) 显示每 workflow_type 一个 Agent，各步骤共用 | 逻辑角色尚未形成四个独立权限域；需要角色到 Agent Deployment/Environment 的绑定 |
| 全 Run 版本冻结 | [OmaClient.createSession](../../apps/workflow-temporal-worker/src/oma/oma-client.ts) 只传 Agent ID | Session 自身冻结版本，但 Run 各步骤未显式冻结同一版本；建议开始时固定角色配置、环境指纹和制品版本 |
| 审批 | request-fulfillment 固定 300 秒；agent-delivery 实际无限 condition 等待 | 长期订单流程应定义每个 gate 的审批人、权限、对象摘要、期限和升级规则 |
| 独立验证入口 | [evaluation-plan-v1](../../apps/workflow-temporal-worker/src/workflows/evaluation-plan-workflow-v1.ts) 可执行 sandbox_command，并检查退出码/输出 | 可作为验证执行接入点；仍需可信 verifier、结构化报告与外部业务事实 |
| MCP 代理 | [main-node MCP route](../../apps/main-node/src/routes/mcp-proxy.ts) 向绑定传递受信 tenant/session/server 身份 | 复用受管 MCP 接入企业 API；不能推导任意 Chromium 流量和登录态都经 Vault 注入 |

详细的 Temporal 边界也见仓库已有[研究](temporal-agent-automation-foundations-2026-10-10.md)。审批等待不应保持浏览器、shell 或编码进程存活；长期状态留在 Workflow，恢复执行时重新开 Session/沙箱并查询业务事实。

## 4. E2E verification：最适合的第一个产品场景

### 用户和测试人员使用同一证据链

用户提交“某角色完成某业务后应该发生什么”，系统形成待审验收条件；测试人员补充数据、权限、边界和异常用例。运行结果提供步骤、预期/实际、截图、trace、失败原因和可下载报告。业务用户看到验收结论；测试人员可打开对应脚本和完整证据。

建议分成两种模式：

1. **探索/生成**：Agent 理解页面、发现路径、生成或修复脚本，输出候选用例。
2. **回归/门禁**：执行审核并固定的测试版本，确定性断言决定结果。Agent 分析失败，但不能自行放宽断言、删除失败步骤或修改预期结果来使测试通过。

Playwright 支持自动重试断言与 trace 回放，可据此构建稳定验证和诊断；这些是 Playwright 本身的能力，需在测试套件中配置。[断言](https://playwright.dev/docs/test-assertions)、[Trace Viewer](https://playwright.dev/docs/trace-viewer)

### 推荐流水线

```mermaid
flowchart LR
  U[用户需求 / QA 用例] --> C[固定验收契约和数据]
  C --> G[Agent 生成候选脚本]
  G --> R[审核和版本固定]
  R --> P[playwright 运行]
  P --> V[UI + API + 业务状态断言]
  V --> E[证据包和验收结果]
  E -->|失败| D[分类与缺陷复现]
  D --> F[修复候选]
  F --> R
```

首批建议用例：关键用户路径、角色权限差异、表单/数据校验、重复提交、后端延迟、跨系统结果一致性。测试用例应包含 `scenario_id`、角色、前置数据、输入、预期状态、超时、清理策略；这些是建议契约字段，不是现有 OMA API payload。

仅看到“成功”按钮或绿色提示不算业务 E2E。订单用例需要查询已创建订单及行项；退款用例需要确认退款回执和余额/退款记录。若首期用 mock，应标记为集成模拟测试；真实系统 E2E 应另建套件，并说明未覆盖系统。

**证据包建议**：Run/Session ID、Agent/skill/tool policy 版本、image digest、测试集版本、目标应用 commit/部署版本、测试数据 ID、首次失败及全部重试、退出码、JUnit/JSON 报告、截图、trace、API 回执、人工审批。浏览器证据按租户隔离、脱敏和设定保留期限；storageState/cookie 也属于凭证资产。

**判断与衡量**：分别报告测试通过率、首次通过率、flaky 率、失败归因、证据完整率、执行耗时/成本。区分产品缺陷、用例缺陷、依赖故障和 OMA 平台故障；平台失败不能记成业务测试通过。若评估的是 Agent 生成用例的能力，使用独立 Capability Suite 和预置缺陷，不要与被测应用的测试通过率混为同一个指标。

**运行前验收**：确认 Chromium 能启动、runner/浏览器版本匹配、企业 DNS/CA 和目标域可达、测试账号的 SSO/MFA 路径、UI/API 权限、退出码可靠、报告可从沙箱提升到平台、重复执行和清理互不污染。Playwright Chromium-only 示例不证明 Firefox/WebKit 覆盖。

## 5. Supervisor + Coding + Deployment + Tester 软件项目闭环

建议把 Supervisor 的规划能力与 Temporal 的执行状态机分开。Supervisor 可以提出下一步，重试次数、部署目标、审批条件和验收标准由固定流程约束。

| 角色 | 输入与输出 | 运行与权限建议 |
|---|---|---|
| Supervisor | 需求、约束、验收契约 → 有限计划、迭代决策、升级原因 | 只读项目和证据；不能直接生产部署或改变验收标准 |
| Coding Agent | 固定 commit、任务、失败证据 → 分支/commit、测试、说明 | allinone；代码写权限和项目依赖访问 |
| Deployment Agent | 不可变 build/image digest → TEST 部署 ID、URL、状态、恢复信息 | 调用受管 CI/CD API/MCP；限定项目和 TEST 环境；后续生产部署走独立策略 |
| Tester Agent | 同一 build、冻结用例、测试数据 → 独立验证与缺陷证据 | playwright；测试账号和只读业务状态；不能更改候选代码、放宽门禁 |

推荐状态：需求与验收冻结 → 开发 → 静态/单元/集成验证 → 构建不可变制品 → TEST 部署 → E2E → 验证通过则生成 Test Candidate；验证失败则分类 → 有界修复 → 重跑。需求不明确、依赖持续故障、预算或迭代次数耗尽时进入等待/升级状态，不循环“再试一次”。

复杂项目按服务或子任务使用独立工作区；跨 Agent 交接 Git commit、artifact URI、digest 和部署 ID，不共享一个可任意修改的目录。两个 Environment 也不代表共享 localhost：编码沙箱内 `localhost:3000` 无法由另一个沙箱直接访问。使用受控 preview endpoint 或部署到共同可访问的 TEST 环境。

CI/CD 自身完成 build/deploy 最容易管理权限与幂等；没有必要为了 Deployment Agent 在开发沙箱挂 Docker socket 或集群管理员 kubeconfig。外部 coding CLI 若被接入，需要映射输出、使用量、暂停、取消、CLI session ID 与 OMA Session ID；不能把 CLI resume 当作 OMA 的完整恢复。

首期建议演示一个“订单重复提交缺陷”：先固定重复提交产生重复订单的失败证据 → Coding 修复 → 部署指定 commit 的 TEST 版本 → Tester 以固定断言证明订单仅创建一次 → 生成 Test Candidate。第二批再增加多服务依赖和故障注入。

## 6. 复杂业务流程：业务状态机 + Agent 异常处理

下面是建议蓝图，需按企业自身 ERP、审批制度和交易规则细化。OpenSandbox 运行分析/自动化工具；ERP/WMS/支付系统保留交易事实。API/MCP 优先，Playwright 补充没有接口的门户以及用户可见验证。

### 6.1 采购订单到供应商付款

建议范围：采购申请 → 审批 → PO → 收货/服务验收 → 发票提取 → PO/验收/发票匹配 → 异常处理 → 付款审批 → 执行 → 回执与对账。收货属于仓储领域，但企业验收链仍需纳入相应凭证。采购和寻源范围以实际流程为准。[官方流程参考](https://learn.microsoft.com/en-us/dynamics365/guidance/business-processes/source-to-pay-introduction)

Agent 适合发票信息提取、缺项追问、差异解释和异常归类。金额、币种、数量、容差、累计付款额与授权由规则/系统校验；allinone 执行计算，也可后续用 Code Interpreter。结论必须关联原始 PO、验收凭证、发票和规则版本。

关键异常：部分收货、发票价差、重复发票、供应商账户变更、审批过期、付款已受理但返回超时。最后一种进入查询/对账状态，不能直接重付。

首期落地“匹配和付款建议”；随后在测试 ERP + 支付模拟网关做完整回执闭环；生产阶段按企业政策开放特定交易范围。

### 6.2 Order to cash

建议端到端范围：客户订单 → 信用/价格/库存校验 → 履约 → 发货 → 发票 → 收款 → 应收核销 → 差异处理。这里同时涉及订单、仓储和财务领域；不能只验证网页下单成功。[官方 O2C 及相关流程](https://learn.microsoft.com/en-us/dynamics365/guidance/business-processes/order-to-cash-overview)

Supervisor 协调 Sales、Fulfillment、Receivables、Verifier 等能力。Agent 处理非结构化订单与异常，系统 API 执行订单、库存、发票和收款动作；playwright 验证客户门户和没有 API 的操作；代码工具做对账与关联。

关键异常：缺货/拆单、信用冻结、取消与出库竞态、部分付款、币种/金额差异、重复收款事件。每个订单维护业务状态和关联凭证；分批发货/开票不能用一个“完成”字段抹平。

首期可做“订单履约异常工作台”：自动查询并解释订单、库存、物流和应收差异，形成可审操作方案，审批后执行并回读结果。

### 6.3 售后退换货

建议范围：用户申请 → 查询订单/交付事实 → 资格校验 → RMA → 退货物流 → 仓库验收 → 处置 → 退款或换货 → 客户可见结果与财务核对。退款和换货分支分别追踪；应允许部分商品、部分退款和分批退货。[官方 sales returns 参考](https://learn.microsoft.com/en-us/dynamics365/supply-chain/sales-marketing/sales-returns)

Agent 适合理解原因、整理照片/附件、查询政策、准备客户沟通与异常升级；退货窗口、商品范围、累计已退金额等由版本化规则校验。沟通动作须有对应业务授权。

推荐测试：同一 RMA 重复请求不重复退款；仓库验收数量与申请不同进入异常；退款返回超时先查支付平台；换货缺货进入明确等待；退货关闭后外部迟到事件仍可审计。

售后适合作为首个业务闭环，因为可以围绕一个 RMA 覆盖用户门户、规则、审批、物流事件、退款回执与独立验证。但若系统接口或测试数据不齐，也可以先选 IT 请求履行，而不是假设售后总是成本最低。

### 共用的业务执行协议

1. **唯一业务标识**：订单/RMA/发票 ID 定位状态，event ID 去重；同一实体跨触发源并发需业务锁或版本条件。
2. **受管操作记录**：operation ID、参数 digest、授权、结果、外部 receipt、执行时间；稳定幂等键提交到支持它的目标系统。
3. **不确定结果**：明确 `UNKNOWN / RECONCILING`，超时后查询是否已成功；目标 API 不支持幂等时采用查询、业务唯一约束与人工解决。
4. **补偿是业务动作**：取消预留、撤销未履约订单、冲销/退款依各系统规则执行；无法补偿就进入人工处理，不能宣称跨系统原子回滚。
5. **审批绑定具体对象**：金额/对象/制品 digest、scope、有效期、审批人及职责分离；审批后内容变更重新判定授权。
6. **长期等待**：物流、审批和收款事件留在 Workflow；不保持浏览器容器数天常驻。
7. **独立验证**：从真实系统回读交易状态；LLM 解释结果，规则决定完成。Memory 用于知识，不作为付款/库存事实账本。

Temporal Activity 可以被重试，外部动作需设计幂等；审批可采用 Signal + 超时等待。两者都不会自动解决业务正确性。[Activity 语义](https://docs.temporal.io/activity-definition)、[审批模式](https://docs.temporal.io/design-patterns/approval)

## 7. 建议落地路线和完成条件

| 阶段 | 交付内容 | 退出条件 |
|---|---|---|
| 0：两个环境验收 | 运行时能力记录、DNS/CA/账号/网络验证、固定镜像版本、证据提升路径 | allinone 和 playwright 的实际可用能力有证据；配置声明与有效策略可区分 |
| 1：Verification Agent | 用户/QA 输入契约、固定 E2E runner、独立断言、报告和 trace | 成功、业务失败、平台失败均正确分类；可从冻结输入复现 |
| 2：软件闭环 | 四角色绑定、制品交接、TEST 部署、有限修复、最终 Test Candidate | 验证对象等于部署制品；测试不能自行改变验收；取消/重启不丢审计 |
| 3：退换货 POC | RMA 状态机、规则、审批、物流事件、退款/换货回执 | 重复事件、响应丢失、部分退货、超时审批均有确定状态和证据 |
| 4：采购/O2C 扩展 | 企业 API adapters、金额/数量规则、操作台账、对账和补偿 | 同一交易重试不重复写；长期等待可恢复；生产权限按职责划分 |

需要补齐的平台能力优先级：角色→固定 Agent Deployment/Environment 的绑定；测试结果与业务回执门禁；不可变 artifact 交接；外部副作用台账/幂等/查询；长期审批策略；沙箱网络/资源/启动/服务能力的实际映射。新增镜像和框架在这些契约之后按需求决定。

逐项官方示例的源码范围、文档与代码差异、SDK 和企业执行底座限制，见[官方示例证据笔记](opensandbox-examples-source-notes.md)。

首期无需先搭建完整 ERP 或引入另一套编排框架。建议用“重复提交订单验证 + 修复 + TEST 部署”证明 IT 闭环，再让同一验证机制覆盖“退货申请 + 审批 + 退款回执”。这样两个现有 Environment 都有明确职责，而且证据链能继续服务业务部门。

未解决的部署信息：两个镜像的 digest/版本及有效能力；OpenSandbox Server/SDK 版本；目标系统和接口；测试租户/数据清理；浏览器登录与凭证通道；Temporal 是否启用；企业审批政策。它们影响实施估算，本研究不据此给出未经验证的工期或生产就绪结论。
