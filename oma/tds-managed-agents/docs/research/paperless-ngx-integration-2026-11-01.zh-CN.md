# Paperless-ngx 与 OMA 集成能力研究

日期：2026-11-01。范围：仅查阅 [Paperless-ngx 官方 API 文档](https://docs.paperless-ngx.com/api/)、[使用文档](https://docs.paperless-ngx.com/usage/)、[配置文档](https://docs.paperless-ngx.com/configuration/)及上游仓库 `dev` 分支源码。`dev` 会变化，实施时须以目标实例的 `X-Version`、`X-Api-Version` 和实例提供的 `/api/schema/view/` 复核。下文的“建议”是 OMA 设计推断，不是 Paperless 已提供的能力；未连接 Paperless 实例、未做运行验证。

## 结论

Paperless 提供搜索、分页列表、原件/归档件下载、元数据操作和异步上传，足以支撑 OMA 的文档检索与受控写入。最关键的边界是：**Paperless 权限以其用户及对象为准；上传成功只表示消费任务已启动；工作流 webhook 不是完整的变更日志；API v9/v10 的任务与元数据形状不同**。[认证与上传](https://docs.paperless-ngx.com/api/#authorization)、[API 版本](https://docs.paperless-ngx.com/api/#api-versioning)、[权限与工作流](https://docs.paperless-ngx.com/usage/#permissions)

| 能力 | 官方确认的行为 | 对 OMA 的建议或待验证点 |
| --- | --- | --- |
| 认证 | REST 支持 Basic、浏览器 Session、`Authorization: Token <token>`、可配置的 Remote User，以及 `django-allauth` 在 `api/auth/` 下的 headless OIDC。用户可在 My Profile 生成/重生成 token，也可向 `/api/token/` 提交用户名密码取得 token。[API 认证](https://docs.paperless-ngx.com/api/#authorization) | 首版服务端连接优先采用独立 Paperless 用户的 token，并在 OMA 凭据边界保管；不要把 OIDC ID/access token 直接当作 Paperless REST token。Headless OIDC 的授权码、会话与第三方客户端交互须按目标版本单独验证。Paperless 的 OIDC 登录需配置 `PAPERLESS_SOCIALACCOUNT_PROVIDERS` 和相应 `PAPERLESS_APPS`；组同步在用户登录时发生。[SSO 配置](https://docs.paperless-ngx.com/configuration/#authentication-sso) |
| 身份与权限 | 全局权限决定 API 资源的 view/add/change/delete；对象还有 owner、view、change，标签权限不会自动授予带该标签的文档。新用户默认无权限（组继承除外）；无 owner 对象可被其他用户看到。API 可通过 `owner`、`set_permissions` 修改对象授权，`full_perms=true` 返回完整授权；更改授权要求 owner 或 superuser。上传入口还检查 `documents.add_document`。[使用文档权限](https://docs.paperless-ngx.com/usage/#permissions)、[API 对象权限](https://docs.paperless-ngx.com/api/#permissions)、[上传视图源码](https://github.com/paperless-ngx/paperless-ngx/blob/dev/src/documents/views.py#L3138-L3146) | OMA 若共用一个 Paperless token，Paperless 只会看到该连接用户，无法自然保留 OMA 最终用户的 Paperless 可见范围。按用户连接，或明确采用受限服务账户及 OMA 自身的二次授权；不得以高权限账户搜索后仅靠提示词过滤。 |
| 搜索/列表 | `GET /api/documents/` 支持 `text`（标题+内容简单搜索）、`title_search`、`query`（全文语法）、`more_like_id`；结果分页并含 `count/next/previous/results`，搜索命中含 `__search_hit__`。`custom_field_query` 支持按字段类型进行 `exact`、`in`、`range` 等查询。官方使用文档列出 `tag:`、`correspondent:`、`asn:` 等高级搜索字段。[API 搜索](https://docs.paperless-ngx.com/api/#searching-for-documents)、[自定义字段过滤](https://docs.paperless-ngx.com/api/#filtering-by-custom-fields)、[搜索语法](https://docs.paperless-ngx.com/usage/#searching) | 搜索工具保留分页和原始命中分数/高亮；不要把 `text` 与 `query` 视为同一语义。通过当前连接身份请求并保持结果对象权限。 |
| 文件读取 | `GET /api/documents/{id}/download/` 返回二进制；源码规定默认优先归档件（若存在），`?original=true` 取原件，`?version={version_id}` 可选文件版本。`metadata/` 可取原件/归档件 checksum、大小和 MIME 等信息。[版本 API](https://docs.paperless-ngx.com/api/#document-versions)、[下载视图源码](https://github.com/paperless-ngx/paperless-ngx/blob/dev/src/documents/views.py#L1233-L1308)、[metadata schema](https://github.com/paperless-ngx/paperless-ngx/blob/dev/src/documents/views.py#L3483-L3551) | 工具参数明确区分 `original` 与 archive，并记录 root ID、version ID、checksum。归档件可能不存在；默认下载不应被称为“原件”。 |
| 上传与任务 | `POST /api/documents/post_document/` 为 multipart，必需 `document`，可选 `title/created/correspondent/document_type/storage_path/tags/archive_serial_number/custom_fields`；`tags` 可重复传 ID。HTTP 200 返回消费任务 UUID，**不是文档 ID 或 OCR 成功**；用 `/api/tasks/?task_id={uuid}` 查询最终状态与文档 ID。[上传 API](https://docs.paperless-ngx.com/api/#file-uploads) | OMA 应保存任务 UUID，轮询到终态，再以返回的文档 ID 读取文档；请求超时后的重试需处理重复创建风险，不能仅凭未收到 200 断言未入库。 |
| 任务状态 | 上游任务模型的状态为 `pending`、`started`、`success`、`failure`、`revoked`；v10 任务响应含 `task_id/status/result_data/related_document_ids`，任务列表分页，v9 为旧字段名与非分页列表。非 staff 用户的任务查询限本人及无 owner 的系统任务；`PaperlessTask` 全局 view 权限也影响任务 API。[任务模型](https://github.com/paperless-ngx/paperless-ngx/blob/dev/src/documents/models.py#L688-L758)、[v10 序列化](https://github.com/paperless-ngx/paperless-ngx/blob/dev/src/documents/serialisers.py#L2390-L2430)、[查询权限](https://github.com/paperless-ngx/paperless-ngx/blob/dev/src/documents/views.py#L4069-L4151)、[使用文档全局权限](https://docs.paperless-ngx.com/usage/#permissions) | 连接预检应分别验证文档和任务权限。轮询设置超时及错误呈现；任务记录看不到时保留 UUID 并报告权限/可见性问题，不伪造成功。 |
| 元数据 | 根文档共享标题、标签、correspondent、document type、storage path、自定义字段和权限；文件版本分别保有文件、MIME、checksum、归档信息与提取文本。API 支持文档 PATCH 和异步 bulk edit；上传可指定相关对象 ID 与自定义字段 ID→值。[版本 API](https://docs.paperless-ngx.com/api/#document-versions)、[批量编辑](https://docs.paperless-ngx.com/api/#bulk-editing)、[上传 API](https://docs.paperless-ngx.com/api/#file-uploads) | 先读取相关对象及字段定义，再写 ID；保留“未设置”与显式清空的区别。自定义 select 字段 v7 后写入 option ID，而非旧版索引。[API 变更](https://docs.paperless-ngx.com/api/#api-changelog) |
| webhook / 事件 | 工作流触发器有 Consumption Started、Document Added、Document Updated、Scheduled；Webhook 动作向指定 URL 发送 POST，可配置正文、JSON/form 编码和请求头；网络目标可受端口/本地地址配置限制。[工作流触发与动作](https://docs.paperless-ngx.com/usage/#workflows) | 可用作增量同步提示，但文档未声明删除事件、严格顺序、至少一次投递或重放协议。若 OMA 需要完整索引，采用 webhook 加周期性分页对账；接收端按文档 ID/更新时间幂等处理。这是集成设计推断。 |
| 版本与删除 | API 默认版本当前为 10、支持 9/10；请求可带 `Accept: application/json; version=10`，响应含 `X-Api-Version` 与 `X-Version`，无效版本返回 406。文件新版本可用 `update_version/` 上传；非根版本可单独删除，根文档删除会把版本一起移入回收站。文档删除先软删除，默认 30 天后清空；清空后数据库和归档件移除，配置的清空目录最多保留原件。[API 版本](https://docs.paperless-ngx.com/api/#api-versioning)、[文件版本](https://docs.paperless-ngx.com/api/#document-versions)、[版本行为与回收站](https://docs.paperless-ngx.com/usage/#document-trash)、[回收站配置](https://docs.paperless-ngx.com/configuration/#trash) | 客户端固定并检测 API 版本；删除工具须把“移入回收站”和“永久清除”区分。同步时删除不能只依赖 Document Updated webhook。 |

## 限制与待实测

- 查阅的官方 [API](https://docs.paperless-ngx.com/api/) 与 [配置](https://docs.paperless-ngx.com/configuration/)页面没有给出可跨部署承诺的统一 REST 请求速率上限或上传文件字节上限。**这不是“无限制”的证据**：反向代理、部署资源、文件类型、解析器和任务队列均可能形成实际约束。实施前在目标实例检验允许的 MIME、测试文件大小与并发，并对 429/413/5xx 采用有界退避。源码在上传验证时会按 MIME 拒绝不支持的类型。[上传验证源码](https://github.com/paperless-ngx/paperless-ngx/blob/dev/src/documents/serialisers.py#L2126-L2142)
- 官方文档说明 v3 起默认仍消费重复内容并标记重复；配置 `PAPERLESS_CONSUMER_DELETE_DUPLICATES=true` 则拒绝并使任务失败。OMA 不可把 checksum 去重语义写死为永远拒绝或永远允许。[重复文档](https://docs.paperless-ngx.com/usage/#duplicate-documents)
- 未验证目标实例 OIDC headless 的会话换取方式、token 轮换、任务记录保留期、webhook 失败重试，以及代理层请求上限。此报告为集成可行性研究，不构成这些运行属性的保证。

## OMA 现状与集成判断（源码静态核查）

OMA Node 的 Session `file` resource 已可经 [文件挂载器](../../apps/main-node/src/lib/node-session-file-mounter.ts)把平台 Files 的字节送入 sandbox；显式附加和消息引用才会进入 Session，Workspace 文件库不会自动暴露给 Agent。Session 另有 [沙盒路径提升为 OMA File 的接口](../../packages/http-routes/src/sessions/index.ts)（`POST /v1/sessions/:id/files`）和 [outputs 列表/下载](../../apps/main-node/src/lib/node-outputs-adapter.ts)，Console [Session outputs 面板](../../apps/console/src/pages/session-detail/Panels.tsx)可以下载已到达平台输出目录的文件。不过 [external worker 能力](../../apps/sandbox-worker/src/capabilities.ts)目前对 OpenSandbox/OpenShell 报 `session_outputs_mode=unsupported`，所以远程 sandbox 的文件仍需可靠回收链。已有的[产物回收设计](../zh-CN/sandbox-secret-and-artifact-implementation-plan.zh-CN.md)包含分块、完整性、幂等、权限和清理，但标注尚未实现。以上只证明代码现状，不代表目标部署已验证。

| 影响路径 | 建议及排除理由 |
| --- | --- |
| Console / API / SDK | 增加 Paperless 文档选择、来源引用、发布状态和下载链接；若增加 REST 能力，同时提供 SDK 类型/方法，并按仓库要求做 Builder MCP 影响判断。 |
| 平台自有文档 Agent | 其内部 Session 创建也应能解析受控 Paperless 引用；不能只改普通用户的 Session 创建或 Console 附件选择。 |
| Dossier 解析 app | 背景已澄清：Dossier 在 UAT 通过 OMA SDK 使用 OMA Agent，本研究不设计其解析触发、结果回写、人工复核或重跑流程。仅确认 OMA 的 Paperless 资源能力不会假设 Dossier 的业务流程，也不会改变现有 SDK Session 用法。 |
| Package 发布/测试、计划任务、集成与评估 | 定时任务、工作流或评估生成的 Session 若要复用来源引用，应遵循同一权限、版本快照及输出状态契约；SDK 改动需 changeset。 |
| Delegation / 本地运行时 | 委派 Agent 不应因上游 Agent 的服务 token 获得更广 Paperless 可见范围；本地运行时需通过 OMA 授权边界取文档，不能仅凭路径或 ID 绕过授权。 |
| Cloudflare 路径 | 按 `CONTEXT.md` 的 on-premise main-node 默认范围，本次设计不推定 Cloudflare 等价实现。 |

建议把两个能力明确放在 OMA **资源管理**层：**输入**为 `Paperless root ID + version ID + 原件/归档件选择` 的受控引用，在 Session 启动或使用时按权限解析，记录 checksum 和来源，并将需要的字节以短期副本挂载；搜索工具可以稍后增加，搜索结果必须由调用身份可见。**输出**先把远程 sandbox 的选定文件可靠回收到 OMA 的短期产物存储，再由 OMA 服务端在明确的“发布到 Paperless”动作中上传，等待消费任务终态后记录 Paperless 文档 ID。Paperless 适合作为经选择的 PDF、Office 和其他支持文档的长期系统；原始日志、临时文件、任意二进制和大数据产物仍需要独立的临时产物存储与清理策略。Office 文件是否可消费取决于目标实例的 Tika/Gotenberg 配置；参见[官方文件类型说明](https://docs.paperless-ngx.com/faq/#what-file-types-does-paperless-ngx-support)。

### 资源模型建议

1. **Paperless Connection** 是 Workspace 管理的外部连接配置：实例地址、API 版本、凭据引用、可用范围和健康状态。它不等同于某个 Dossier app，也不把凭据放进 Agent prompt、Session 事件或 sandbox。
2. **External Document Resource** 是 OMA 记录的 Paperless 文档引用：connection、root ID、version ID、original/archive、checksum、文件名、MIME、大小、来源时间和授权范围。OMA 不必长期复制文件；执行时生成有保留期限的受控缓存。Agent 可配置允许使用的连接/工具，具体文档由 Session 明确绑定或经授权搜索选取。
3. **Session Artifact** 是 OMA 从 sandbox 回收的文件：带 session、sandbox generation、路径、checksum、大小、回收状态、过期时间。它先是 OMA 短期产物，再经发布操作成为 Paperless 文档；若上传失败，保留可重试状态，不能把 HTTP 200 当作归档完成。
4. **Publish Record** 记录目标 connection、目标 owner/权限和元数据、Paperless 消费任务 UUID、最终文档 ID/版本、失败原因与幂等键。Session 删除与 Paperless 文档删除是不同生命周期；不可由前者自动推断后者。

短期落地可在服务端把选定 Paperless 文档临时转成现有 OMA File resource，复用当前挂载链；但需额外保存外部来源引用、版本与清理状态。长期可把 `external_document` 作为独立资源类型，避免把 Paperless 文档当成普通 OMA 上传文件。当前 `POST /v1/sessions/:id/files` 会先通过 `readSandboxFile` 取完整字节，[remote adapter](../../apps/main-node/src/lib/remote-sandbox-provider.ts) 的 `readFileBytes` 使用命令输出/base64；它可用于受控小文件试点，不能代替大文件、批量文件的可靠产物回收协议。

SSO 只证明两套系统能分别认证用户。第一阶段可用最小权限的 Paperless 服务账户建立受控的 OMA 平台连接，限定可操作的文档集合；如果 OMA Console 要按每个用户浏览其 Paperless 文档，需要单独设计每用户授权/连接和撤销、组映射及权限变更后的再校验。不能把服务账户的全库搜索结果交给普通 Agent 再靠提示词筛选，也不能假设 OMA 的 Azure AD token 可直接调用 Paperless REST。凭据应停留在 OMA 服务端或可信代理，不随资源副本进入 sandbox。

## MCP 与 Memory 同步模式的借鉴（2026-11-02 补充）

OMA 的 [内置 MCP 目录](../../packages/integrations-core/src/mcp-registry.ts)列出 Airtable、Notion 等 endpoint；目录本身是发现元数据，不代表 Workspace 已授权或 Agent 已绑定。Agent 配置保存 server URL 与工具 allow/deny，Session 保存 Agent snapshot；Node [MCP 代理](../../apps/main-node/src/lib/node-mcp-binding.ts)按执行 Agent/Session 与 Vault 凭据解析目标，并在 `tools/call` 处检查工具策略。这可借鉴到 Paperless 的“连接发现、凭据、Agent 可用操作”层。Airtable 和 Notion 官方 MCP 都强调调用者的原系统权限；见 [Airtable MCP](https://support.airtable.com/articles/9897799762-using-the-airtable-mcp-server) 和 [Notion MCP](https://www.notion.com/help/notion-mcp)。Paperless REST 如需作为 MCP 提供给 Agent，可以做受限的搜索、元数据及受控文档选择工具；**MCP 不承担 Session 文件挂载和 sandbox 二进制回收**，也不能因为目录项存在就假设授权完成。

OMA 的 [RemoteSandboxExecutor](../../apps/main-node/src/lib/remote-sandbox-provider.ts)已实现 `memory_mount_mode=synchronized`：初始从 OMA 取 Memory 文件写入 sandbox；之后在 `exec`、文件写入等操作后和销毁前，对挂载目录生成路径/SHA-256 manifest；变化的文本文件经 `readFileRemote` 读取，再用 `content_sha256` 或 `not_exists` 前置条件写回 Memory；本地删除会尝试删除 OMA 中的对应 Memory。因而不只是“Session 结束时回写”。这个模式可复用**受控目录、manifest、变更检测、并发前置条件、生命周期触发和失败显式报告**。

产物回收不能直接复用 Memory 的文本通道或删除语义：当前 Memory 逐文件读取正文，远程二进制 `readFileBytes` 是将整个文件经命令输出/base64 返回；大 PDF、Word、Excel 和批量输出需要有界分块或流式文件传输、完整文件 hash 验证和平台暂存。sandbox 中删除文件也不应自动删除已发布的 Paperless 文档。建议按“选定输出 → manifest → 二进制回收至 OMA 短期产物 → 校验/登记 → Paperless 异步上传并确认 → 到期清理暂存”实现；在实际回收链通过验收前，external worker 继续报告 outputs `unsupported`。

### 建议的最小实施切分

| 顺序 | 交付与验收边界 |
| --- | --- |
| 1. 通用产物回收 | 参考 Memory 的目录 manifest 和执行生命周期触发，但新建受 Session/tenant/sandbox generation 约束的二进制分块读取与平台暂存。按 `(session, generation, relative_path, sha256)` 幂等登记完整文件；文件不存在、超限、中断和重试必须有明确状态。不能把 [operation result 的 TEXT 字段](../../apps/main-node/src/lib/sandbox-operation-store.ts)当成大文件通道；现有 [4 MiB 批量写入上限](../../packages/execution-plane/src/types.ts)只约束平台到 sandbox 的一个方向。验收需通过真实 external worker 读回 PDF、DOCX、XLSX 和随机二进制的 hash，并在销毁前完成或报告回收失败。 |
| 2. Paperless 平台连接 | 在 main-node 服务端保存实例配置和凭据引用，连接探测固定 API 版本并检查文档/任务权限。输入引用按版本取原件或归档件，授权通过后短期 materialize 到现有 File 挂载链。无权限、版本缺失、源文档删除、续跑时权限变化都要有可见结果。 |
| 3. 发布目标 | 只接受已回收且完整的 `artifact_id`，服务端上传到 Paperless，跟踪任务 UUID 至成功/失败，并记录目标文档 ID。失败保留短期暂存供有界重试；OMA Session 生命周期与 Paperless 文档生命周期分开。 |
| 4. 可选 Agent MCP 工具 | 若需要自然语言检索，可提供 `search_documents`、`get_document_metadata`、`attach_document` 等受限工具；发布工具应以已授权的 `artifact_id` 为参数，不能让 MCP 文本响应承担文件字节。只在 OMA 真正提供可用 endpoint 后才加入内置目录；目录记录不代替凭据、授权或健康验证。 |

新增公开 REST 能力时，按[验证规则](../agents/verification.md#rest-sdk-and-builder-mcp-contracts)同步 SDK 并单独判断 Builder MCP 的配置任务影响。Dossier 当前通过 SDK 发起 Session 的路径应作为兼容性测试对象，而非本集成的业务逻辑实现对象。
