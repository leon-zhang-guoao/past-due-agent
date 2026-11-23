# OpenSandbox 官方示例证据笔记

研究日期：2026-10-12。官方 main 检索时的 commit：`c806a49c62ee1fc3baa036165e9044e7b0efd97f`，提交时间 `2026-10-12T09:15:52Z`（[GitHub commit](https://github.com/opensandbox-group/OpenSandbox/commit/c806a49c62ee1fc3baa036165e9044e7b0efd97f)）。下列链接固定到该版本；网页检索部分使用 main，有缓存更新时间差异。本文没有实际运行远程沙箱，不能将文档宣称视为已在 OMA 环境验证。

## 最值得 OMA 借鉴的示例

| 示例 | 官方实际演示 | 对 OMA 的适配判断（研究建议） |
|---|---|---|
| Playwright | 无头 Chromium 访问页面、输出 title/body 摘要、截图并下载 | 最适合优先建设用户验收、测试人员 E2E；需要另补测试断言、数据准备、结果报告、trace、业务后置条件 |
| AIO Sandbox | OpenSandbox 生命周期 + agent-sandbox 二级 SDK，shell/file/browser | 适合交互式复现、业务网页操作；需桥接服务端点、认证 headers、证据回收 |
| LangGraph | 明确状态节点、有限重试、结果总结、finally 清理 | 借鉴编排结构；不是多角色软件项目完整交付模板 |
| Deep Agents / Google ADK | 框架的文件和 shell 工具接入 OpenSandbox | 借鉴工具适配；已有 OMA harness 时不必额外引入编排框架 |
| Claude Code / Codex CLI | CLI 安装、无头运行、结构化输出、多轮 resume | 可作为 coding agent 外部 runtime；需管理会话持久化与事件转换 |
| Harbor | 每 trial 一个沙箱，独立 verifier、reward、日志和产物 | 借鉴客观验收与回归评测；先补企业任务和真实 agent adapter |
| Code Interpreter | 特定镜像 + 专用 SDK，执行多语言片段 | 适合业务数据核验、计算、对账；不是工作流引擎 |

上表事实证据分别见下文；“适合”“需补”均为针对 OMA 的设计判断。

## 1. Playwright：浏览器执行起点，不是现成 E2E 平台

- `main.py` 用 `commands.run` 执行 Python Playwright：默认 `https://example.com`，读取标题和 body，保存全页截图，并通过 `files.read_bytes` 下载。源码没有测试断言、JUnit/HTML 报告、视频或 trace，也没有订单/付款测试流程。[main.py](https://github.com/opensandbox-group/OpenSandbox/blob/c806a49c62ee1fc3baa036165e9044e7b0efd97f/examples/playwright/main.py)
- Dockerfile 基于 Debian 12，安装 Python Playwright、Chromium、Node/npm 和 `@playwright/mcp`，使用 `playwright` 非 root 用户；默认命令为 bash，并未启动 MCP 服务。安装项未固定 Playwright/MCP 版本。[Dockerfile](https://github.com/opensandbox-group/OpenSandbox/blob/c806a49c62ee1fc3baa036165e9044e7b0efd97f/examples/playwright/Dockerfile)
- 文档提供预制镜像，也支持本地构建；文档是 Python 浏览器示例，不应由“有 Node/npm”推断已具备 `@playwright/test` 测试套件。[Playwright 文档](https://github.com/opensandbox-group/OpenSandbox/blob/c806a49c62ee1fc3baa036165e9044e7b0efd97f/docs/examples/playwright.md)

**建议：** 既有 OMA playwright 环境可以先执行确定性的 Python pytest/Playwright 或专门预装的 Node 测试 runner。agent 负责读需求、生成和修复测试；独立 runner 依据断言与退出码判定。UI 成功还要由 API/数据库只读核验业务状态。截图作为证据，不能独立证明业务完成。

## 2. AIO：镜像存在不等于工具已进入 OMA

- 文档配置硬编码 localhost:8080、`ghcr.io/agent-infra/sandbox:latest`、服务端口 8080、超时 300 秒；同时需要 OpenSandbox 和 `agent-sandbox==0.0.18`。[AIO 文档](https://github.com/opensandbox-group/OpenSandbox/blob/c806a49c62ee1fc3baa036165e9044e7b0efd97f/docs/examples/aio-sandbox.md)
- 源码指定 `/opt/gem/run.sh`，通过 `get_endpoint(8080)` 等待 AIO shell 服务，然后使用 `AioSandboxClient` 调 shell、file、browser。文档称访问 Google，但所读源码没有导航步骤，实际只是 shell `ls`、读取 `.bashrc`、截图。示例把 endpoint 拼成 HTTP URL，没有透传 endpoint 的认证 headers。[main.py](https://github.com/opensandbox-group/OpenSandbox/blob/c806a49c62ee1fc3baa036165e9044e7b0efd97f/examples/aio-sandbox/main.py)

**建议：** allinone 可用于用户与 agent 协同复现和业务网页操作；OMA 应明确通过 bash 驱动，还是通过 AIO API/MCP 驱动。后者需服务端点、健康检查、认证透传和授权工具列表，不能仅靠选择镜像完成。

## 3. Code Interpreter：计算与核验能力

- 文档使用 `code-interpreter:v1.1.0` 镜像、`opensandbox-code-interpreter` 包；镜像来源是独立 `sandbox-images` 仓库。[Code Interpreter 文档](https://github.com/opensandbox-group/OpenSandbox/blob/c806a49c62ee1fc3baa036165e9044e7b0efd97f/docs/examples/code-interpreter.md)
- 源码创建沙箱时指定 `/opt/code-interpreter/code-interpreter.sh`，随后 `CodeInterpreter.create(sandbox=...)`，执行 Python、Java、Go、TypeScript 片段并收集日志/结果，最后销毁沙箱。没有业务 API 集成或流程状态机。[main.py](https://github.com/opensandbox-group/OpenSandbox/blob/c806a49c62ee1fc3baa036165e9044e7b0efd97f/examples/code-interpreter/main.py)

**建议：** 用于订单明细、税费/折扣、发票、银行流水、退货退款金额的只读核验。若仅跑 Python 脚本，OMA 现有 bash 就可起步；使用持久解释器上下文或结构化执行结果时才补专用 SDK。金额核验应使用十进制定点计算和明确舍入规则。

## 4. Agent 框架示例：小任务适配，不是企业闭环

- LangGraph 有 create → prepare → run → inspect → cleanup，run 出错时有限重试；实际脚本计算 `137 * 42`，默认最多两次执行，fallback 是 python3/python 命令切换，inspect 让 Claude 总结。没有 supervisor/coder/deployer/tester 角色分工、Git PR、发布或业务审批。[LangGraph 源码](https://github.com/opensandbox-group/OpenSandbox/blob/c806a49c62ee1fc3baa036165e9044e7b0efd97f/examples/langgraph/main.py)
- Deep Agents 用 `OpenSandboxBackend` 包装 `SandboxSync`，示例任务是写并执行前十个 Fibonacci 数；采用 `python:3.12`，退出时销毁。[Deep Agents 源码](https://github.com/opensandbox-group/OpenSandbox/blob/c806a49c62ee1fc3baa036165e9044e7b0efd97f/examples/deep-agents/main.py)
- 文档称其 backend 已通过 live-server conformance suite 86/86；这是适配器合规性宣称，不能等价为 OMA 企业流程测试覆盖率。[Deep Agents 文档](https://github.com/opensandbox-group/OpenSandbox/blob/c806a49c62ee1fc3baa036165e9044e7b0efd97f/docs/examples/deep-agents.md)
- Google ADK 创建一个 Agent，只有 run/write/read 三个工具，以 `InMemorySessionService` 保存会话；三个 prompt 是写算术脚本、执行、写读 notes。没有耐久工作流或多角色业务流程。[Google ADK 源码](https://github.com/opensandbox-group/OpenSandbox/blob/c806a49c62ee1fc3baa036165e9044e7b0efd97f/examples/google-adk/main.py)

**建议：** 对 OMA 应复用既有 session/event log/harness/Temporal 设计；借鉴状态边界和错误清理，而不是重复引入第二套会话与编排系统。order-to-cash、采购到付款、退换货必须另建领域状态机、业务适配器、授权和补偿步骤。

## 5. Coding CLI：外部执行器与多轮会话

- Claude 示例在运行时安装 `@anthropic-ai/claude-code@latest`，支持 print mode JSON、提取 session_id、明确 resume；文档提醒管道式交互运行可能阻塞，非交互工具权限需要预配置。示例凭据由环境变量传入。[Claude Code 文档](https://github.com/opensandbox-group/OpenSandbox/blob/c806a49c62ee1fc3baa036165e9044e7b0efd97f/docs/examples/claude-code.md)
- Codex 示例安装 `@openai/codex@latest`，演示 `exec --json` 的 thread_id 和 `exec resume`、output schema；文档讨论 read-only/workspace-write 与 never approval，并限定完全绕过内层沙箱只能用于外部强化隔离环境。[Codex CLI 文档](https://github.com/opensandbox-group/OpenSandbox/blob/c806a49c62ee1fc3baa036165e9044e7b0efd97f/docs/examples/codex-cli.md)

**建议：** 企业镜像应预装固定 CLI 版本。把 CLI session id 与 OMA session 映射；原始 JSON/JSONL 进入审计，工作目录与 CLI 历史跨需要恢复的沙箱持久化。部署角色另设权限，不能把 Coding CLI 的工具免审批等同为生产发布授权。官方环境变量示例不应直接替代 OMA Vault 的代理注入契约。

## 6. Harbor：最接近独立 verification，但任务仍需建设

- 文档描述每 trial 一个沙箱，执行 agent 后执行 task verifier，记录 reward、logs、artifacts；内置任务是最小 `hello-opensandbox`，默认 oracle 运行参考解。[Harbor 文档](https://github.com/opensandbox-group/OpenSandbox/blob/c806a49c62ee1fc3baa036165e9044e7b0efd97f/docs/examples/harbor-evaluation.md)
- 配置实际设置 `n_attempts: 1`、`n_concurrent_trials: 1`、agent 为 oracle，任务路径 `./tasks/hello-opensandbox`，启用 `use_server_proxy`。这是评测可运行性 smoke test，尚非真实开发 agent 评测。[config.yaml](https://github.com/opensandbox-group/OpenSandbox/blob/c806a49c62ee1fc3baa036165e9044e7b0efd97f/examples/harbor-evaluation/config.yaml)
- OpenSandbox backend 仅支持预构建镜像，不能现场构建 Dockerfile，不支持 docker-compose 多容器任务；CPU/memory 有映射，storage_mb 被忽略。文档称 backend 尚未进入发布版，建议 git 安装：这是本文读到的文档状态，实际落地须核对 Harbor 所锁版本。[限制和安装说明](https://github.com/opensandbox-group/OpenSandbox/blob/c806a49c62ee1fc3baa036165e9044e7b0efd97f/docs/examples/harbor-evaluation.md#opensandbox-specific-notes)

**建议：** 企业 E2E 先建立 task contract（输入、fixture、动作、可验收结果）和独立 verifier，再考虑接 Harbor。真实软件项目常涉及 app/db/queue 多服务，应用测试栈应在隔离测试环境运行，Harbor/Playwright 单容器通过授权地址访问；不要承诺 Harbor 示例已包含多服务交付闭环。

## 7. 企业执行底座：隔离、网络、持久化

- 默认 runc 与 gVisor/Kata/Firecracker 隔离强度不同；secure_runtime 是 server 层设置，不是镜像属性。Kubernetes 同集群多 runtime profile 要独立 server endpoint；共享 workload namespace 的多 server profile 本身不是租户边界。Pool 模式 runtime 来自预热 Pod 模板。[Secure Container 指南](https://github.com/opensandbox-group/OpenSandbox/blob/c806a49c62ee1fc3baa036165e9044e7b0efd97f/docs/guides/secure-container.md)
- AKS Kata 示例组合专属 Kata VM、默认拒绝 egress、Vault 代理替换虚拟 API key、ingress secureAccess；gateway token 与 routing headers 由 `get_endpoint()` 返回。该示例自带 demo API key/signing key，公开暴露前应换为正式 secret。[AKS Kata 示例](https://github.com/opensandbox-group/OpenSandbox/blob/c806a49c62ee1fc3baa036165e9044e7b0efd97f/docs/examples/aks-kata.md#security-model)
- Kubernetes PVC 示例验证沙箱销毁后重建仍可读 marker；支持已有 PVC、server-managed 持久或随沙箱删除的 PVC。Pool 必须在模板预挂载，不能同时传单沙箱 volumes；共享写依赖存储 access mode，自动删除 PVC 不允许第二沙箱共享。[Kubernetes PVC](https://github.com/opensandbox-group/OpenSandbox/blob/c806a49c62ee1fc3baa036165e9044e7b0efd97f/docs/examples/kubernetes-pvc-volume-mount.md)
- Docker 的 `pvc.claimName` 映射为 named volume；示例演示读写、只读、共享和 subPath，文档给出 Python、TS、Java SDK 写法。[Docker PVC](https://github.com/opensandbox-group/OpenSandbox/blob/c806a49c62ee1fc3baa036165e9044e7b0efd97f/docs/examples/docker-pvc-volume-mount.md)
- OSSFS 示例覆盖挂载对象存储、跨沙箱共享和不同 subPath；host-volume 示例依赖 server 的主机路径 allowlist。[OSSFS](https://github.com/opensandbox-group/OpenSandbox/blob/c806a49c62ee1fc3baa036165e9044e7b0efd97f/docs/examples/docker-ossfs-volume-mount.md)、[Host Volume](https://github.com/opensandbox-group/OpenSandbox/blob/c806a49c62ee1fc3baa036165e9044e7b0efd97f/docs/examples/host-volume-mount.md)

**建议：** 测试 runner、coding workspace、deployment executor、业务数据核验分权限；证据存储以 run id、commit SHA、测试目标版本关联。共享目录不代替锁、事务或业务系统状态。跨天审批/售后流程状态存 OMA/工作流数据库，沙箱按步骤启动并释放；PVC、快照保存文件不等于恢复进程/业务事务。既有镜像是否支持强化 runtime、gateway、内网 DNS、固定浏览器版本必须实测。

## 适配顺序

1. **E2E verification pilot：** 既有 playwright 镜像 + 一条可重复的用户业务路径 + 确定性断言 + API 后置核验 + trace/report 证据；加入一条失败/异常路径，验证 agent 的修复循环。
2. **IT 闭环 pilot：** supervisor 明确任务和验收，coding agent 提交可追踪改动，tester 独立运行，deployment agent 部署独立测试环境；验证不通过有界返回 coder，通过后才走发布门禁。
3. **业务流程 pilot：** 用 allinone 处理无 API 的辅助网页操作，用 code-interpreter/bash 做对账；以业务系统适配器执行订单、审批、发货、付款/收款/退款写操作，流程编排保存耐久状态和幂等键。

这些是建议路线，不是官方示例已提供的功能；现有 OMA 的差距请以主研究报告的代码核验为准。
