# 03: 从已有 Agent 版本起草

Category: enhancement
Status: ready-for-agent
Execution: done
Blocked by: 01
Spec: ../spec.md

## What to build

用户可从有权读取并复用的 Agent 版本预览配置并生成独立草稿，继续接收 Skills 和 MCP 连接建议。

## Acceptance criteria

- [x] 预览明确来源版本、可采用的内容和需要重新绑定的依赖。启动 Session、复用配置和编辑原 Agent 分别按各自权限校验。
- [x] 起草后可编辑并通过现有流程保存，来源 Agent 及其版本保持原状。
- [x] 后续建议补齐任务缺口并保留人工编辑。来源被归档或权限撤回时提示可继续使用的选项。

## Verification

从候选进入真实起草和保存边界，覆盖授权差异、身份隔离及历史版本。 公共 API 变更按仓库要求核对 REST 与 SDK 一致性，并记录 Builder MCP 影响决定。

## Comments

- 由已评审的首期拆分生成。
- 已实现候选版本预览、采用前再次授权检查及独立 Package 草稿。集成验收通过。

### 影响与契约

| 路径 | 影响 |
|---|---|
| Console、Node REST、SDK | 候选固定版本。预览检查源 Agent 的读取权限和创建新 Agent 的权限。试用仍检查 Session 使用权限，更新源 Agent 走原更新授权。旧 Builder 请求可省略 `draft_context`。 |
| Package 发布与测试 | 已采用的文本和用户配置通过现有 Package 验证与发布。新 Package 不含更新目标、授权继承或源 Agent 引用。源归档后可继续编辑和发布已采用的草稿。 |
| 历史版本、权限撤回与恢复 | 使用已有版本快照，采用前按当前源访问权限和归档状态查询。不存在的旧版本或已失效的候选返回 404，Console 提供继续当前草稿和选择模板的选项。Builder 会话仍经私有事件日志保存。 |
| 平台内置 Agent、文档提取、定时及后台、集成、评估、委派、本地运行时 | 变更由 Console/SDK 发起，沿用现有 Builder Session 与 Package 保存路径。复制只采用名称、描述和指令。Skills、MCP、模型/运行时、Callable Agents 和其他配置须在新稿中按需配置。以上运行边界无数据或服务契约变化。 |

- REST `GET /v1/ask_oma/builder/agents/:id/versions/:version/draft-preview` 对应 `oma.askOmaBuilder.previewAgentDraft(id, version)`。返回来源、可编辑文本及需要配置的依赖类别和数量。非法版本 400，缺创建权限 403，源不可用或无读取权限 404。
- REST Builder start/turns 与 SDK 输入同时支持可选的 `draft_context`。服务限定缺口长度和已选 ID，并与当前授权目录比对。名称和指令仅在采用后用于本地表单，随后按现有 Package API 保存。
- Builder MCP 决定为 **no tool change**。此操作服务于私有 Business Builder 对话中用户选定候选及起草的流程。现有 MCP 工具负责 Package 配置、校验和发布，继续使用配置好的服务 API Key。

### 验证

- Console `AgentFormDialog.business-mode.test.tsx`（48 项通过）覆盖从候选打开指定版本、采用前撤权时保留原草稿、采用后手动编辑、推荐刷新时保留手改以及 Package 提交。
- Node `ask-oma-builder-runtime.test.ts` 使用实际 on-prem Node HTTP 与 SQLite、不同 API Key 角色和本地模型替身，验证固定历史版本、Workspace 隔离、私有及归档记录、撤权重查、独立试用/读取/编辑权限、预览不返回绑定值、后续上下文的目录校验，以及源归档后经 SDK 创建、验证并发布独立 Agent。与相邻诊断及 Package 路由共 32 项通过。
- Main Node 和 Console 类型检查通过。SDK 生成类型新鲜度、构建和类型测试通过，HTTP 契约 46 项通过、1 项既有跳过，Node SDK 测试 11 项通过。Console 与真实 Node HTTP 分别通过组件和进程级验证，未跑端到端浏览器调试。没有部署或数据迁移。
- 集成提交 `992ccc7` 与提交 `b613d09` 的 `apps/`、`packages/` 和 `.changeset/` 内容一致。重跑上述 Node、Console 和 SDK 检查，结果一致。Node HTTP 测试使用本地回环监听。
