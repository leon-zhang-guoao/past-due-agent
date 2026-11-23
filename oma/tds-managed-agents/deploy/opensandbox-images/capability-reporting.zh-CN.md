# 向 OMA Environment 上报自定义镜像能力

OMA 现有 sandbox-worker 会在轮询 Environment 工作时提交 provider、镜像引用、工作目录等 runtime facts。原先这些字段不包含镜像里的语言、库、浏览器和文件工具，Environment 选择器也没有展示它们。本目录新增六份版本化的**声明能力清单**，由各 Environment 的 worker 上报。

| 镜像 | 能力清单 |
|---|---|
| `oma-engineering-node` | `capabilities/oma-engineering-node.json` |
| `oma-engineering-python` | `capabilities/oma-engineering-python.json` |
| `oma-engineering-rust` | `capabilities/oma-engineering-rust.json` |
| `oma-engineering-clojure` | `capabilities/oma-engineering-clojure.json` |
| `oma-engineering-multilang` | `capabilities/oma-engineering-multilang.json` |
| `oma-verification`（建议显示名 `oma-verification-browser`） | `capabilities/oma-verification.json` |

清单的分类是 runtimes、tools、browser、file_formats、network_clients、intended_use、limitations。这里列出镜像**有意提供的主要能力**，不是所有 apt/npm/pip/Cargo 传递依赖的逐文件库存。Network clients 表示客户端命令可用，**不表示**目标主机连通、SSH 身份已配置或远端账户有权限。文件工具存在也不表示压缩文件完成安全扫描。

对应的 `workers/*/worker.env.example` 含单行 `OMA_IMAGE_CAPABILITIES_JSON='…'`。worker 启动时验证 schema、字段、长度与上报请求头大小；无效清单使 worker 启动失败，避免悄悄发布不完整信息。不要把密钥、内网地址、账户或部署命令写入清单。构建脚本从 JSON 源文件重新生成五个工程镜像的 worker.env 示例，避免手工维护两份内容。

worker 轮询时把清单与既有 runtime facts 一起上报，纳入 capability fingerprint。服务端保存原始绑定，面向 Console 的接口仅放行固定字段和清单白名单。`GET /v1/environments`、`GET /v1/environments/:id` 附带 `reported_image_capabilities`，新建 Session 的 Environment 选择器展示运行时和浏览器摘要，并标明当前匹配 worker 是否在线；离线时标记为 stale report。Environment 详情页展示完整分类。未连接 worker 或未提供清单的旧环境，仍可以按原流程使用，选择器只显示已有的名称/描述。

**变更流程：** 先构建镜像并完成相应 smoke，再更新 JSON 清单和该镜像的 worker.env，重启专属 worker。首次增加 `image_capabilities` 为兼容性新增字段；已绑定环境随后改变清单、镜像引用或其他固定 runtime fact 时，OMA 会拒绝不同 fingerprint 的 worker，需要先停旧 worker，再由有权限的操作员在 Environment 详情页重置 runtime binding，最后启动新 worker。高可用 worker 应使用相同 image digest 与清单。清单是随 worker 发布的声明，不会自动扫描 Docker image；实际版本和命令可用性由构建及 OMA Session 验收确认。

当前还没有 VM 访问，因此这轮没有在 OpenSandbox Server 上构建、部署 worker 或验证真实 Environment 页面。现有 AIO/Playwright Environment 不会因仓库里新增示例而自动更新：必须在对应 VM 使用新 worker 代码和匹配的 env 配置后才会上报。
