# OMA 沙箱需求与交付结果复核

> 后续范围扩展：用户随后要求新增 Rust、Python、Clojure 及 Node+Python+Rust+Clojure 复合型工程镜像。已增加相应 Dockerfile，最新构建范围和验收方式以 [镜像 README](../../deploy/opensandbox-images/README.md) 为准。本文保留此前两镜像方案的调研/复核背景。

日期：2026-10-13。本次复核以会话中用户的最新约束为准，覆盖两份 Dockerfile、镜像 README 和两份 2026-10-13 分层研究文档。早期研究文档保留为上游调研记录；本文件与镜像 README 表达当前方案。

## 当前决定

新增镜像范围只有 `oma-engineering-node` 和浏览器版 `oma-verification`。没有独立归档扫描镜像/Environment。AIO 和 Code Interpreter 保留现有用途；QC、用户验收、Agent 角色以及文件安全处理是配置/流程能力，不因此分别新增镜像。

本次确认删除目标文件已不存在，并检索工作区确认其旧名称没有残留引用。未连接用户 VM，也未删除 VM 上的镜像、容器或运行中的 Environment。

## 需求对照

| 用户需求 | 复核结果 | 当前交付状态 |
|---|---|---|
| 复用已工作的 Server/worker/SDK 与两个 ENV | 镜像定制建立在现有接入之上；CLI 版本不等于 Server 版本 | 本次未改动接入或现有 ENV |
| 避免 AIO/Code Interpreter 过大 | Node 工程镜像从 `node:22-bookworm-slim` 构建；Playwright 派生仍继承 Python/MCP 和浏览器层 | 工程定义更聚焦；浏览器精简及大小测量未完成 |
| 编码、review、bug fix、执行与开发测试 | 工程镜像提供 Node 与常用工具；TypeScript、包管理器和测试依赖跟随项目 | Dockerfile 已提供；项目依赖和 VM 运行未验收 |
| Web UI、mobile UI 验证 | Playwright Test + Chromium 适用于 Web UI/移动 Web；原生 App 另需设备/框架 | Web 定义已提供；原生 App 未实现 |
| REST/backend/NiFi 无 UI 验证 | 可复用无浏览器工程镜像，通过被测服务 API/数据结果做断言 | 运行时可承载；实际场景测试脚本未实现 |
| Agent 浏览器操作与确定性测试 | Test runner、Agent CLI、MCP 分别承担套件/探索/工具协议职责 | 新增 Test runner；Agent CLI 未安装；继承 MCP 包不等于服务已接入 |
| 用户 Verification 与 QC | 按验收目标、断言、数据、权限和证据区分，可共享镜像 | 设计已明确；平台 profile 和发布门禁未在本次实现 |
| 通用压缩和解压 | 两个镜像统一提供 file/tar/gzip/bzip2/xz/zip/unzip | 工具已写入 Dockerfile；不提供自动安全放行 |
| 批量归档的安全检查与报告 | 共用受限解压/helper，不新增归档 ENV；杀毒按风险策略调用并统一维护签名 | helper、限额、ClamAV 集成和批量报告均未实现 |
| Codex CLI 是否更适合做基础 | 上游示例是 Node 环境内安装 CLI；可按 coding runtime 需要增加工程镜像变体 | 当前未安装 CLI；认证代理/事件/取消/会话集成未验证 |
| supervisor → coding → deployment → tester 闭环 | 镜像承载阶段依赖；交接、部署、版本和回滚由 OMA 工作流/目标基础设施负责 | 不应将两个 Dockerfile 当作完整闭环交付 |
| order-to-pay/cash、退换货业务流程 | 通过业务 API/MCP 和状态/规则验证编排；有 UI 步骤才用浏览器 | 未实现具体业务集成/流程；不需要每个业务步骤一张镜像 |

## 本次发现与修正

1. **工作目录/权限不一致**：worker 默认 `OPENSANDBOX_WORKDIR=/sandbox`，原工程 Dockerfile 用 `/workspace`，且 WORKDIR 不保证非 root 写权限。两者现预创建其运行用户拥有的 `/sandbox`；工程另保留 `/workspace`。实际 SDK 用户与挂载权限仍需实测。
2. **匹配浏览器但缺少系统依赖保障**：派生镜像原仅下载 Chromium，不能保证旧父镜像系统库满足新版本。改用固定 runner 的 `install --with-deps chromium`；没有虚构浏览器已启动成功。
3. **文档中能力和实现混淆**：把共享安全流程、QC profile、证据链和自动路由明确为设计/待实现内容。工具安装不能等同于安全检查或流程闭环。
4. **镜像名称过度扩散**：两份分层文档收敛为两个实际镜像。API-only 复用工程运行时；QC 和用户验收复用镜像、区分配置；Codex CLI 可选变体不强制另建 ENV。
5. **浏览器精简与认证集成表述过强**：明确 Playwright 派生仍继承 Python/MCP；Codex 示例直接传 key 不代表 OMA Vault 代理已对接。用户现有 AIO 正常运行，源码调研不能反推线上故障。

## 验证边界和剩余工作

本次进行了工作区引用检查、依赖清单与 worker 创建代码对照、Dockerfile RUN 命令的 shell 语法检查以及上游源码/官方文档复核。没有 VM Docker build、容器启动、OpenSandbox SDK 或 OMA Session 验收结果。

正式切换 Environment 镜像前，需要固定实际 base digest，并在 VM 测目录/SDK 文件写入、Node 依赖构建、测试通过与故意失败、Chromium、报告/trace 回收和中断。资源/网络设置需要验证是否由实际 runtime/worker 生效；当前 worker 创建路径未显式传这些策略。不能用镜像名称代替隔离边界。

不可信归档处理仍是用户需求中的未完成项。共用 helper 应覆盖上传及 sandbox 内下载，拒绝危险路径/链接/特殊文件，限制文件数、展开量、压缩比、嵌套、CPU/时间/磁盘，输出逐文件状态。扫描和解压超限、签名缺失/过期、加密包或未支持格式必须保持“未完成检查”，不能当作 clean。若 helper 可被任意 shell 绕过，平台强制约束还需额外设计。

## 依据

- 本地 worker：[runtime-adapter.ts](../../apps/sandbox-worker/src/runtime-adapter.ts)、[opensandbox-session-runner.ts](../../apps/sandbox-worker/src/opensandbox-session-runner.ts)。
- [OpenSandbox Playwright Dockerfile](https://github.com/opensandbox-group/OpenSandbox/blob/main/examples/playwright/Dockerfile)：上游同时包含 Python Playwright、Node/npm、MCP 和 Chromium。
- [Playwright Docker 指南](https://playwright.dev/docs/docker)：浏览器与系统依赖、自定义镜像和版本匹配要求。
- [固定 Playwright Test 1.59.1 package.json](https://github.com/microsoft/playwright/blob/v1.59.1/packages/playwright-test/package.json)：依赖 Playwright 同版本，要求 Node >=18。
- [OpenSandbox Codex CLI 示例](https://github.com/opensandbox-group/OpenSandbox/blob/main/docs/examples/codex-cli.md)：运行时 CLI 安装、环境变量认证、resume 与沙箱模式。
- [ClamAV 扫描文档](https://docs.clamav.net/manual/Usage/Scanning.html)：病毒库、单次扫描与超限跳过语义。
