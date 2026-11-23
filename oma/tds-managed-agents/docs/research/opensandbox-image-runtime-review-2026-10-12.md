# OMA 定制镜像：OpenSandbox 运行时依赖补充核对

核对日期：2026-10-12。范围：上游当前 main 的示例、Docker 容器创建代码及 API schema；没有实际启动企业环境。以下建议与上游事实分别标注。

## 镜像以外的基础设施

| 部署层 | 是否必需 | 所需内容 |
|---|---|---|
| OpenSandbox 生命周期服务 | 必需 | 服务程序、配置、认证、可被 OMA Worker 访问的地址 |
| Docker daemon 或 Kubernetes 运行时 | 必需，二选一 | 示例使用 Docker；Docker 服务必须运行并可被 OpenSandbox Server 连接 |
| OpenSandbox execd 镜像 | Docker/K8s 执行接口必需 | `[runtime].execd_image` 提供注入沙箱的执行 daemon；不是要额外装进两个业务 Dockerfile 的完整 Server |
| egress sidecar 镜像 | 使用 `networkPolicy` 时必需 | `[egress].image`；Docker 网络模式必须是 bridge；策略要由创建请求实际发送 |
| ingress gateway | 条件需要 | 当前 `secureAccess` 只支持 Kubernetes + gateway；Docker direct 不能仅设置此字段获得同等保护 |
| 私有镜像仓库与拉取授权 | 企业发布建议 | 两个业务镜像和 execd/egress 镜像都应可被宿主运行时拉取；创建 API 支持 image.auth |
| 证据存储、测试目标网络、工作流 | OMA 企业场景必需 | 是平台集成内容，不是把工具装进镜像即可得到 |

来源：[AIO 运行要求](https://github.com/opensandbox-group/OpenSandbox/blob/main/docs/examples/aio-sandbox.md)、[Server 配置](https://github.com/opensandbox-group/OpenSandbox/blob/main/server/configuration.md)、[API schema](https://github.com/opensandbox-group/OpenSandbox/blob/main/server/opensandbox_server/api/schema.py)。

## 必须显式确认的启动契约

Docker Server 的 `_create_and_start_container` 将容器 entrypoint 设置为 OpenSandbox `BOOTSTRAP_PATH`，command 设置为创建请求的 bootstrap command；随后 `_prepare_sandbox_runtime` 注入 execd 和 bootstrap，再启动容器。故不能依赖基础镜像原有 ENTRYPOINT/CMD 自动启动业务服务。[container_ops.py](https://github.com/opensandbox-group/OpenSandbox/blob/main/server/opensandbox_server/services/docker/container_ops.py)、[runtime.py](https://github.com/opensandbox-group/OpenSandbox/blob/main/server/opensandbox_server/services/docker/runtime.py)

AIO 示例明确传 `entrypoint=["/opt/gem/run.sh"]`，以 `/v1/shell/sessions` 返回 200 作为 readiness，取得 8080 endpoint 后才创建 AIO SDK client。这三步都是集成职责。[AIO main.py](https://github.com/opensandbox-group/OpenSandbox/blob/main/examples/aio-sandbox/main.py)

OMA 当前创建代码没有传 entrypoint；本地已安装 `@alibaba-group/opensandbox@0.1.11` 的 SDK 默认传 `tail -f /dev/null`（主研究核对）。所以仅替换 AIO 镜像不能推出 AIO 服务已启动。需要 OMA Environment/创建参数表达 `/opt/gem/run.sh` 或经过验证的自定义 wrapper，同时增加 AIO readiness。[OMA runner](../../apps/sandbox-worker/src/opensandbox-session-runner.ts)

## Host SDK 与沙箱包不要混淆

- Playwright 示例的宿主侧只安装 `opensandbox`，使用 commands API 在沙箱执行 Python 浏览器脚本，然后 files API 下载截图；宿主不必安装 Chromium。
- AIO 示例宿主安装 `opensandbox` 和 `agent-sandbox==0.0.18`，源码还 import requests。OMA 用 TypeScript/HTTP 接入时，Python SDK 不是必要条件；需要对应客户端适配。
- 示例 Playwright Dockerfile 已安装 Python Playwright、Chromium 及 OS 依赖、Node/npm、Git/curl/CA、`@playwright/mcp`。安装 MCP 包不等于已启动 MCP 服务；其 main.py 不使用 MCP。
- `oma-verification` 若选择 Node Playwright Test，就需另外显式安装固定版本 `@playwright/test`，让相应浏览器与 runner 版本匹配，添加测试配置、报告和证据脚本。若选择 Python，可采用 Python 测试框架；不必同时强制装两套。

来源：[Playwright main.py](https://github.com/opensandbox-group/OpenSandbox/blob/main/examples/playwright/main.py)、[Dockerfile](https://github.com/opensandbox-group/OpenSandbox/blob/main/examples/playwright/Dockerfile)、[AIO 文档](https://github.com/opensandbox-group/OpenSandbox/blob/main/docs/examples/aio-sandbox.md)。

## Endpoint 与认证

AIO 官方例子直接构造 `http://{endpoint.endpoint}`，没有示范 endpoint headers 的传递。企业部署应按 `get_endpoint` 返回值处理必需 headers，而非假设裸 URL 总是可用。API schema 说明 `secureAccess` 会为 Kubernetes gateway endpoint 返回访问凭据/required headers。Server API key、execd token、AIO 服务访问控制是不同层，不能假设一个 key 自动覆盖全部。

此项需要以你们实际 Server/SDK 版本和部署方式验证；上游 main 的功能不能直接当作已部署环境功能。

本地主研究另核对 SDK 默认资源为 CPU 1、内存 2Gi。这是 SDK 的缺省请求，不证明 OMA Environment 的资源策略已透传；企业 sizing 应根据浏览器并发、构建峰值和测试测量配置。

## 两个定制镜像的建议补齐清单

下表为 OMA 场景设计建议，不是上游已实现内容。AIO 内已有工具应先探测具体版本，再决定升级或安装，避免盲目覆盖已有组件。

| 内容 | oma-verification / Playwright | oma-engineering / AIO |
|---|---|---|
| 固定依赖 | 选定 Node 或 Python 测试栈，固定 runner 与浏览器版本、lockfile | 固定 Node/Python/包管理器版本，按项目加入语言工具链 |
| 标准执行入口 | 测试 runner wrapper：参数校验、超时、退出码、报告目录 | workspace 初始化、构建/检查脚本；若使用 AIO 服务，保持其启动与进程监督契约 |
| 工作目录 | 测试源码、临时数据、输出分开，并验证运行用户写权限 | 明确 OMA homeDir 与 AIO WORKSPACE 的映射，代码、缓存和输出分开 |
| 企业适配 | 按目标系统加入企业 CA、中文字体/locale；分别核验 Node/Python/浏览器信任 | 同左，并验证 Git、包仓库访问与代理配置 |
| 验证与证据 | 确定性 UI/API 断言、JSON/JUnit/HTML reporter、trace/screenshot 设置与收集 | commit/diff、构建及测试日志、制品 digest、结构化交接 manifest |
| 可选工具 | MCP 仅在需要 Agent 交互浏览器时启用；Firefox/WebKit、a11y 按覆盖需求加入 | coding CLI、Java/Go/.NET、数据库客户端按项目选装；不强制再引入 Agent 框架 |
| 不固化项 | 登录 cookie/token、API key、实际测试用户数据 | 仓库凭据、部署密钥、项目业务数据与生产配置 |

Playwright Test 自带 reporter，JSON/JUnit/HTML 是配置项，不要求再部署一个报告服务。测试源码可以通过 Session resource/Git 提供，不必随所有应用版本重新构建公共镜像。[Reporters](https://playwright.dev/docs/test-reporters)

Playwright 包版本必须与 browser binaries 匹配；上游 Docker 指南也讨论了用户、进程回收和共享内存配置。共享内存、CPU/内存和网络是运行时配置，不是 Dockerfile 能完成的设置；企业环境需按实际并发测量。[Docker 指南](https://playwright.dev/docs/docker)

OMA 已有二进制文件读取路径及提升到平台文件存储的基础，不应描述为完全缺少文件回收。需要接通测试结果扫描、失败时保留、上传、manifest 与 Run 关联，验证证据不会随容器清理丢失。[Remote executor](../../apps/main-node/src/lib/remote-sandbox-provider.ts)、[Session file promotion](../../apps/main-node/src/lib/node-session-lifecycle.ts)

建议的验收用例：Playwright 成功与故意失败均正确报告，截图/trace 可下载，取消可停止测试；AIO shell/API/browser 在显式启动后均就绪，工作目录权限正确，鉴权后 endpoint 可用，coding 修改与制品可跨角色交接。应用、数据库、消息队列等被测系统应作为独立 TEST 栈，通过授权地址访问，两个沙箱不会共享 localhost。
