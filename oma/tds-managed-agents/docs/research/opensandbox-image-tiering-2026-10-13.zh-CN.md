# OpenSandbox 镜像分层研究：从 AIO / Code Interpreter 到 OMA 专用镜像

> 后续范围扩展：用户随后要求新增 Rust、Python、Clojure 及 Node+Python+Rust+Clojure 复合型工程镜像。已增加相应 Dockerfile，最新构建范围和验收方式以 [镜像 README](../../deploy/opensandbox-images/README.md) 为准。本文保留此前两镜像方案的调研/复核背景。

日期：2026-10-13
范围：仅依据 OpenSandbox、agent-infra 和 opensandbox-group 官方仓库当前公开的 README、Dockerfile、示例及构建文件。镜像大小采用用户 VM 提供的 `docker images` 结果，不视为 registry 压缩传输大小。

## 结论

OMA 不应把 `ghcr.io/agent-infra/sandbox:latest`（VM 上约 8.81 GB）或 `opensandbox/code-interpreter:v1.1.0`（VM 上约 7.08 GB）当作所有任务的默认 sandbox。它们面向“开箱即用”的多功能/多语言场景。建议把环境按任务能力拆成专用镜像；保留 AIO 作为按需的交互式完整工作台，把多语言 Code Interpreter 留给确实需要多语言 Jupyter 的任务。

基于当前已接入的 OpenSandbox server、OMA sandbox-worker 和 SDK，当前实际构建范围收敛为 `oma-engineering-node` 与浏览器版 `oma-verification` 两个镜像。基础归档工具是两者的共同能力；受限解压、恶意软件扫描和批次报告作为共用 helper/检查流程设计，不另设归档扫描 Environment。该安全流程尚未实现，不能把建议当作已部署能力。

## 上游镜像各自承担的任务

### agent-infra AIO

上游将 AIO 定义成单容器集成环境，提供 Browser、Shell、File、MCP、VSCode Server，并统一文件系统；仓库的能力说明还列出 VNC、Jupyter、Terminal、端口预览、浏览器/文件/shell/MarkItDown MCP，以及浏览器和 Node/Python 代码执行。其 Compose 配置暴露多个服务端口（浏览器、Jupyter、Code Server、MCP、VNC 等），默认 `shm_size: 2gb`；仓库 Kubernetes 示例给出 2 GiB memory / 1 CPU limit，而 Compose 当前示例另有 8 GiB / 4 CPU 上限。用户 VM 中观测的镜像大小是 8.81 GB。

这些功能适合“需要通过 UI、终端、文件、浏览器和 IDE 联合操作”的 agent 工作台，但不代表每个自动化任务都需要这些常驻服务。可通过环境变量禁用 Jupyter 和 Code Server，但这不等于从 image 移除了相应文件和依赖。该仓库目前公开的 `docker/` 目录只有 `.gitkeep`，README 展示的是已发布镜像，不提供可审计的完整 AIO Dockerfile/构建 recipe。因此，不宜把“从 AIO 派生并删除不用组件”作为可复现的精简策略；更稳妥的是从有公开构建定义且兼容 OpenSandbox/execd 的基础开始构建所需能力。

### OpenSandbox Code Interpreter

官方独立镜像仓库 `opensandbox-group/sandbox-images` 当前支持的环境是 `code-interpreter`。它基于 Ubuntu 24.04，包含 Python、Java、Node.js、Go 多版本、版本切换、Jupyter 和多语言 kernels，README 还列出 amd64 的 clone3 workaround。支持语言版本包括 Python 3.10–3.14、Java 8/11/17/21、Node 18/20/22、Go 1.23/1.24/1.25；入口启动 Jupyter。独立仓库提供 `code-interpreter-base` 与主 image 两级构建、构建脚本、回归测试、smoke tests、多架构构建和签名发布流程。

这是一种“通用、多语言执行”的产品取舍，不是轻量 Node/TypeScript runner。OMA 若常见工作只需 JS/TS，不应为没用到的 Java、Go 多版本及 Jupyter kernel 支付拉取/缓存/漏洞扫描与维护成本。Code Interpreter 适合异构代码片段评估、Notebook 或确实需要 Python/Java/Go 的共享任务，不应被误当作所有工程 agent 的最小底座。

### OpenSandbox Playwright 示例

OpenSandbox 示例的 Playwright Dockerfile把 Playwright Python 包、Chromium 浏览器二进制、Playwright MCP 所需 Node.js/npm 和非 root `playwright` 用户放在一个 image 中。示例用途是 headless 浏览器访问网页、取标题/正文并截图；用户本机列出的 image 为 1.58 GB。OMA 的 E2E 自动验收需要浏览器二进制和测试运行器，但是否需要 Python 包、MCP 服务端应取决于实际调用形态：如由 Node Playwright 测试套件通过 OpenSandbox SDK 执行，可测试仅保留一个一致版本的 `@playwright/test`/Playwright + Chromium 及必要系统依赖；如 OMA 或 agent 依赖 MCP/SDK 所要求的 Python 侧接口，则保留相应层并做 smoke test，不要仅凭上游例子的名字假设接口兼容。

浏览器会增加环境依赖，但当前没有用户镜像的层大小测量，不能量化各组件占比。浏览器 image 是 UI 专项；下载/解压工具作为通用能力复用，无需另建归档镜像。当前派生 Dockerfile 继承上游 Python/MCP，并新增 Node runner，属于兼容过渡方案，尚未实现只含一套 Playwright 的精简镜像。

### OpenSandbox Codex CLI 示例

该示例让 OpenSandbox sandbox 内部运行 `@openai/codex` CLI：Python 示例程序通过 OpenSandbox SDK 创建 sandbox，向容器传入 `OPENAI_API_KEY`、`OPENAI_BASE_URL` 和 `OPENAI_MODEL`，然后通过 shell 执行 `codex exec`；JSONL 输出还可取得 thread id 并用 `codex exec resume` 继续同一 CLI 会话。示例选择 `opensandbox/code-interpreter:v1.1.0` 的直接理由是该镜像已有 Node.js，随后才在每个 sandbox 启动时执行 `npm install -g @openai/codex@latest`。这验证了“Codex CLI 可以作为 sandbox 中的 coding agent 运行”，但不证明 OMA 的一般 Node/TypeScript 工程执行镜像需要基于 Code Interpreter，也不证明应把 Codex CLI 放进每种工程环境。

因此需区分两个角色：`oma-engineering-node` 是 OMA harness/toolset 调用的仓库操作与 Node 项目执行运行时；只有 OMA 明确要在 sandbox 内运行 `codex exec` 时，才增加固定版本 CLI，可作为工程镜像可选变体，不要求另建 Environment。当前 Dockerfile 未安装 CLI。Codex 的工作语言仍取决于实际工具链；能写 Python/Java 不表示 Node 镜像可构建这些项目。会话、事件、取消和 OMA Vault 代理认证兼容性仍需验证，示例直接传入 API key 不能证明 OMA 安全凭证机制已对接。OpenSandbox 示例说明 `--yolo` 关闭 Codex 自身 approvals/sandbox，默认 runc 不应这样配置；普通 sandbox 模式也要在实际 VM 上通过 smoke test。

## 给 OMA 的建议镜像层次

| 镜像 | 当前能力 | 适用任务 |
|---|---|---|
| `oma-engineering-node` | Node LTS/npm、Git、Shell、curl/jq/ripgrep/fd、原生依赖构建工具、基础归档工具；TypeScript/测试框架/包管理器版本由项目 lockfile 提供 | 编码、review、bug fix、单测、构建、开发集成测试；无 UI 的 API/NiFi/文件验证 |
| `oma-verification`（浏览器能力） | 匹配版本的 Playwright Test、Chromium 与系统依赖、非 root 用户、基础归档工具；过渡父镜像仍继承 Python/MCP | UI E2E、回归、业务用户验收或 QC；同一套测试的 API 前后置断言 |

AIO 与多语言 Code Interpreter 保留现有按需用途，不计入本次新增镜像范围。QC、用户验收和共用文件安全检查描述的是流程/权限能力。当前两份 Dockerfile 仅提供基础归档命令；受限解压、ClamAV 调用、签名更新与批量报告均未实现。

以上是按能力角色拆分，不要求每个业务流程步骤都对应一个独立 OpenSandbox image。比如 order-to-cash、order-to-pay、退换货编排可运行在 OMA agent/tools 与业务 API/MCP 层；只有涉及下载/解析附件、修改代码、浏览器验证的步骤才分别调度合适的沙盒。Supervisor、coding、deployment、tester 的分工首先是 agent 配置、工具权限和审批策略，容器镜像只需满足该阶段的执行依赖。

## 实施顺序

1. **先做 `oma-engineering-node`**：从确定版本、可复现的 OpenSandbox-compatible runtime/base 出发；不以 AIO 为父镜像。先给当前通用工程任务列依赖 allowlist；不加入仓库统计未证实需要的构建工具。
2. **再收敛 Playwright**：把已验证的 OMA SDK/execd 启动方式保留，测 Node Playwright 是否能覆盖真实 E2E 测试；如现有集成依赖 Python Playwright/MCP，就先保留再测更窄的组合。
3. **建立共用文件安全 helper/检查流程**：覆盖上传和 sandbox 内下载的不可信输入。受限解压作为通用保护；是否调用杀毒按来源风险策略决定，签名集中更新，扫描超限/未覆盖不能标记为 clean。helper 可以分发到多个镜像；强制边界还需平台或执行权限约束，不能只依赖 agent 自愿调用。
4. **AIO 保留给真正用其全套能力的 sessions**，通过任务路由按需选择，而不是要求所有 task 都共享其 8.81 GB 镜像。
5. **所有 image 采用固定版本 tag/digest、构建 SBOM/漏洞扫描并有真实 OpenSandbox 启动/exec smoke test**；按镜像验证 OMA 实际使用的 `CMD/ENTRYPOINT` 与 OpenSandbox create request 的命令覆盖，防止只验证 Docker 可启动却无法由 OMA 调用。

## 证据边界与后续需实测项

- `docker images` 中的 SIZE 是用户本地 Docker 视角的镜像大小；不同 daemon、架构、层共享和 registry 压缩传输使数字不宜跨环境直接等同。此文只把 8.81 GB、7.08 GB、1.58 GB 当作用户当前 VM 的本地观测值。
- AIO README 公开了能力、配置和服务列表，但对应上游 GitHub `docker/` 目录当前只有占位文件；因此公开证据不足以枚举 image 内每个二进制/包、估算“删掉某组件能省多少 GB”，也不建议猜测精简派生方案。
- `sandbox-images` 是新拆分出的官方仓库，README 当前称只支持 Code Interpreter；它提供的是可学习的 image 构建、分 base/main、测试和签名发布模式，不能据此推断 Playwright/AIO 都会由此项目统一构建。
- image 大小、启动时延、运行时是否需要特权/额外 seccomp、实际网络和 OMA 命令启动兼容性都要在 OMA VM 上 build/pull/run/smoke-test；本地桌面环境没有访问该 VM Docker daemon 的证据。

- 当前 worker 默认 workdir 是 `/sandbox`，两份 Dockerfile 已预创建可写目录；实际 UID、挂载目录权限与网络/资源策略仍需 SDK + Session 验收。`opensandbox --version` 是 CLI 版本，不能代替 Server/SDK 版本信息。

## 一手来源

1. [agent-infra/sandbox README：AIO 功能、服务、API、部署配置](https://github.com/agent-infra/sandbox/blob/main/README.md)
2. [agent-infra/sandbox `docker-compose.yaml`：端口、shm、资源配置和环境变量](https://github.com/agent-infra/sandbox/blob/main/docker-compose.yaml)
3. [agent-infra/sandbox `docker/` 目录](https://github.com/agent-infra/sandbox/tree/main/docker)
4. [OpenSandbox 示例：AIO Sandbox](https://github.com/opensandbox-group/OpenSandbox/blob/main/docs/examples/aio-sandbox.md)
5. [OpenSandbox 示例：Playwright](https://github.com/opensandbox-group/OpenSandbox/blob/main/docs/examples/playwright.md)
6. [OpenSandbox 示例：Code Interpreter](https://github.com/opensandbox-group/OpenSandbox/blob/main/docs/examples/code-interpreter.md)
7. [OpenSandbox 示例：Codex CLI](https://github.com/opensandbox-group/OpenSandbox/blob/main/docs/examples/codex-cli.md)
8. [OpenSandbox Codex CLI 示例程序](https://github.com/opensandbox-group/OpenSandbox/blob/main/examples/codex-cli/main.py)
9. [OpenSandbox 官方 `sandbox-images` README：支持范围、镜像能力、语言版本和测试/发布方式](https://github.com/opensandbox-group/sandbox-images/blob/main/README.md)
10. [OpenSandbox 官方 `sandbox-images/Dockerfile`：Code Interpreter 主层额外安装的 kernels/Jupyter 组件](https://github.com/opensandbox-group/sandbox-images/blob/main/Dockerfile)
11. [OpenSandbox 官方 `sandbox-images/Dockerfile_base`：Code Interpreter base layer](https://github.com/opensandbox-group/sandbox-images/blob/main/Dockerfile_base)
