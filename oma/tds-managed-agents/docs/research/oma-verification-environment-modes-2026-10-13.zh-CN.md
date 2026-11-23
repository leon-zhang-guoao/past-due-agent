# OMA Verification 环境分层：UI、API、批处理与 QC

> 后续范围扩展：用户随后要求新增 Rust、Python、Clojure 及 Node+Python+Rust+Clojure 复合型工程镜像。已增加相应 Dockerfile，最新构建范围和验收方式以 [镜像 README](../../deploy/opensandbox-images/README.md) 为准。本文保留此前两镜像方案的调研/复核背景。

日期：2026-10-13

## 结论

Verification 描述的是目的，镜像按执行机制和依赖选择。当前方案收敛为两个实际镜像，通过 OMA 配置区分使用目的：

1. **`oma-engineering-node`**：轻量 Node/JS/TS 工程执行层，同时复用于 REST/API、服务健康检查、NiFi Flow 和文件验证，不带浏览器；无需另建依赖相同的 verification-runtime 镜像。
2. **`oma-verification`**：本次名称专指浏览器能力镜像，供 Web UI 和移动 Web 设备仿真。默认新增 Playwright Test 及匹配浏览器；是否使用 Agent CLI/MCP 按调用方式决定。当前派生镜像继承上游 Python/MCP，尚未完成精简。
3. **QC/用户验收配置**：按依赖复用上述镜像，通过 Agent、权限、数据、网络策略与证据要求区分；不新增 QC 镜像。Dockerfile 并未实现这些平台策略的配置或强制执行。

对于纯 REST API、后台服务或 NiFi Flow，不需要浏览器时，不应选 浏览器镜像 `oma-verification`。Playwright 自身也支持不启动网页的 REST API 测试，所以在已有 Playwright 项目/报告链路且依赖可接受时，可用 `@playwright/test` 的 `request` fixture；否则用轻量 HTTP 客户端通常更合适。选择取决于项目的测试框架统一需求与镜像大小。

## Playwright 的三种不同形态

应避免把“Playwright CLI”当成一个单一产品：官方当前文档分别介绍了测试运行器、面向 Agent 的浏览器 CLI，以及 MCP Server。

| 形态 | 主要用途 | 典型调用 | 对 OMA 的定位 |
|---|---|---|---|
| **Playwright Test**（`@playwright/test`，命令 `npx playwright test`） | 可重复的测试套件：断言、fixtures、并行/worker、retries、reporters、trace | 在项目中编写并执行 `*.spec.ts` | `oma-qc-ui` 的首选；也适合需要稳定、可审计浏览器验收的验证任务。它不是 MCP 服务。 |
| **Playwright CLI**（Agent CLI，包 `@playwright/cli`，命令 `playwright-cli`；项目内也可 `npx playwright cli`） | 编码 Agent 通过 shell 探索/操作浏览器；以快照和命令进行交互，可安装 Agent skills | Agent 在 sandbox 中运行 `playwright-cli open ...` 等命令 | 适合用户委托的临时/探索式 UI verification、复现缺陷、辅助生成或调试测试；不应把一次 Agent 浏览器操作自动视为 QC 回归通过。 |
| **Playwright MCP**（`@playwright/mcp`） | 通过 MCP 工具向 Agent 暴露浏览器导航、快照、点击、表单、截图、网络、存储等操作 | OMA agent 调用 MCP tools | 适合 OMA Agent 原生 MCP 编排、交互式浏览器任务；若已由 OMA SDK/工具集通过 shell 调用，则不必仅为“有 Playwright”额外部署 MCP。MCP Server 与测试运行器仍是不同角色。 |

官方当前 MCP-vs-CLI 对比将 MCP 描述为适用于专门的 agentic loop / exploratory automation，将 CLI 描述为适用于在大型代码库中工作的 coding agent；该文档指出 MCP 用结构化参数调用工具、默认 headed、上下文 token 成本更高，CLI 以 shell 命令运行、默认 headless、输出更精简。两者都有浏览器自动化能力，但都不等同于 `@playwright/test` 测试套件。

**建议默认策略：**

- 对持续集成、发布门禁、回归和高重复性场景：将测试代码与 Playwright Test 的断言、JSON/JUnit/HTML 报告及失败 trace 作为验证事实来源；CI 默认 headless。官方建议 CI 优先稳定可复现（通常 worker 数设为 1），支持分片并行；HTML、JSON、JUnit、blob 等 reporter 可供归档/聚合。
- 对用户或业务验收者希望 Agent “打开页面、按流程操作、解释结果”的场景：在 UI sandbox 里由 Agent CLI 或 MCP 执行探索/验收；需要留下稳定证据时，将探索结果沉淀成测试并交由 Playwright Test 重跑。MCP 默认 headed 有可观察性，但 OpenSandbox 中是否能显示/查看 headed 窗口还取决于容器的显示/远程桌面配置；headless CLI 更适合无人值守。
- 若 Agent 需要的是代码仓库中的已有 E2E 测试，应由 coding/test agent 在 repo 中执行 `npx playwright test`，不需要把 MCP 当作 test runner。

## UI、非 UI 与常见项目类型

| 验证对象 | 是否需要浏览器 | 建议执行方式 |
|---|---:|---|
| Web UI E2E / 用户验收 | 是 | 已有 Playwright Test suite 则运行套件；Agent 探索、复现或临时手工验收可选 Agent CLI；OMA 工具调用以 MCP 为主且需要浏览器工具时选 MCP。 |
| Mobile UI | 视被测对象而定 | Playwright 可通过设备参数仿真 viewport、user agent、触控等，但它不是原生 Android/iOS 应用自动化框架。移动 Web/PWA 可用设备仿真；原生 App 需要另选 Appium/原生设备自动化方案（此判断是工具能力边界的架构结论，需再按目标平台确认）。 |
| REST API / Backend | 否 | 轻量 HTTP 客户端或项目现有 API 测试框架。Playwright Test 的 `APIRequestContext` 可以直接测服务 API，并可在 UI 测试前准备状态、之后校验服务端状态。 |
| NiFi Flow / 数据管道 | 通常否 | 通过 NiFi API、Flow 状态、输入输出记录、队列/错误关系等做 API/数据断言；仅当需求明确验证 NiFi 控制台交互时才加浏览器。具体测试项取决于 OMA 接入的 NiFi 版本和 API。 |
| 批量压缩文件安全检查/解压 | 否 | 基础 zip/unzip 等命令可在适用的工程镜像提供；集中 ClamAV 签名更新、受限解压与报告作为 OMA 共享安全检查点。共用 helper/检查流程可复用于两个镜像，不新增独立归档环境；当前 helper、杀毒和安全批量报告尚未实现。不能只凭装有归档 CLI 就宣称安全。 |

## 面向用户的 Verification 与 QC 的边界

“Verification”与“QC”不是 Playwright 定义的两种环境，以下为面向 OMA 的**设计推论**：

- **用户/业务侧 Verification**：回答“本次目标/业务场景是否按验收条件完成”。更可能是按需启动、任务特定、由 Agent 驱动，面向结果解释和可复查证据；可能包含浏览器验收、API 后置条件、文件检查或人工确认。它不必运行整个回归套件。
- **QC testing**：回答“软件在受控版本和固定测试集上是否达到质量门槛”。更强调可重复的测试定义、固定依赖与数据、明确断言、机器可读结果、失败 trace/日志、回归与发布门禁。Agent 可以辅助分析或修复，但不得用主观的自然语言总结代替退出码和测试报告。
- **实施建议**：先在 OMA 里把两者作为不同 Environment/Agent policy/profile，而非复制出内容几乎相同的镜像。共享 immutable image digest，分别设定工具权限（用户 verification 可只访问待验收应用与证据导出；QC 可访问测试源代码、测试数据和报告目录）、网络白名单、凭证范围、生命周期与保留策略。只有依赖集/攻击面/资源画像确实不同，再拆成不同镜像。敏感生产数据、真实付款/订单/退款等副作用必须使用合成数据或显式审批，这是企业隔离设计建议，不是 Playwright 特性。

## 重要实施细节

- Playwright Test 的浏览器二进制应与依赖版本匹配；官方文档说明每个 Playwright 版本要求特定浏览器版本。CI 镜像应固定 `@playwright/test` 与浏览器版本，不使用浮动的 `latest` 来作为 QC 可复现基础。
- 浏览器只服务于 UI；API 测试运行无需启动浏览器进程，但 Playwright 包的浏览器依赖/下载仍可能带来镜像体积，若 API-only 是主要负载，使用轻量 HTTP 客户端更经济。
- Test runner 支持 `request` fixture，REST API 可单独测试，也可和 UI 测试结合起来准备前置数据及验证后置状态。
- Test runner 可产出多种结构化/可读报告；CI 可配置 worker、global timeout、重试、on-first-retry trace。测试重试应标记 flaky 与最终失败，不应把“重试后通过”隐藏成首次通过。
- Agent CLI 和 MCP 的浏览器会话/认证状态需要按 OMA session 隔离并清理。MCP 的默认持久 profile 适合连续交互，但对跨租户/批量验证应配置隔离 profile；不要将长期登录态共享给不相关任务。

## 参考（官方一手来源）

- [Playwright MCP 与 CLI 对比及 MCP 工具能力](https://playwright.dev/mcp/introduction)
- [Playwright Agent CLI 安装与使用](https://playwright.dev/agent-cli/installation)
- [Playwright Agent CLI 配置、headless/headed 与设备仿真](https://playwright.dev/agent-cli/configuration)
- [Playwright Test CI 指南](https://playwright.dev/docs/ci)
- [Playwright API 测试](https://playwright.dev/docs/api-testing)
- [Playwright 浏览器与版本/安装说明](https://playwright.dev/docs/browsers)
- [Playwright reporters](https://playwright.dev/docs/test-reporters)
- [Playwright retries](https://playwright.dev/docs/test-retries)
- [Playwright Trace Viewer 与 trace 配置](https://playwright.dev/docs/trace-viewer)
- [Microsoft Playwright MCP 仓库](https://github.com/microsoft/playwright-mcp)
