# 第三方 Harness 前端接入设计草案

**状态**: draft for review  
**Owner**: console / agent runtime 工作流  
**Last updated**: 2026-07-09  
**范围**: 仅设计，不实现

## 1. 背景

OMA 当前的核心平台能力已经比较明确：

- `SessionDO` 负责会话生命周期、事件日志和恢复
- `buildTools()` 负责平台工具构建
- `model-card` / `resolveModel()` 负责模型解析
- `runtime.broadcast*()` 负责对前端和客户端的事件输出
- `default harness` 负责现有主路径的 agent loop

在这个前提下，第三方 harness 不是平台替代品，而是**可插拔的执行引擎**。

本设计目标是：让前端可以安全、可扩展、可理解地接入第三方 harness，
并且为未来的 `strands`、`deepagents`、`Pi Agent harness` 等统一提供入口。

## 2. 设计目标

1. 让用户在 UI 中明确看到“这个 agent 用哪个 harness 跑”。
2. 让用户能理解该 harness 支持什么能力、缺什么能力、哪些能力是平台提供的。
3. 让第三方 harness 的接入方式具有前瞻性，后续新增 harness 时无需重做 UI。
4. 让 `strands` 这种“当前仅接入基础能力、未来逐步增强”的场景可以自然演进。
5. 保持易用性，不把 harness 选择做成一堆技术参数堆砌。

## 3. 非目标

- 不在前端替换平台默认 harness。
- 不在 UI 里实现 harness 运行逻辑。
- 不要求所有第三方 harness 在 Phase 1 就能力齐全。
- 不把平台能力和 harness 能力混成一类配置项。

## 4. 核心判断

前端不应只提供一个 `harness` 下拉框。

更合理的设计是三层：

1. **Harness Catalog**：有哪些 harness 可用
2. **Capability Model**：每个 harness 能做什么
3. **Agent Binding**：某个 agent 选择了哪个 harness，以及它的配置

这样一来：

- `strands` 可以先以基本能力上线
- `deepagents` / `Pi Agent harness` 可以后续以同样方式接入
- 用户能直观看到兼容性、状态和限制

## 5. 平台能力 vs Harness 能力

### 5.1 平台直接提供的能力

这部分应该被视为 OMA 主干，不属于第三方 harness 的职责：

- Session 生命周期
- 事件日志和恢复
- SSE / WebSocket / 事件广播
- 模型卡和模型解析
- tool 构建、技能挂载、MCP 连接
- runtime / sandbox / vault / memory / persistence
- 事件格式与审计记录

### 5.2 Harness 负责的能力

第三方 harness 只负责“agent loop 如何跑”：

- 如何消费历史事件
- 如何组装上下文
- 如何组织多步推理
- 如何调度工具调用
- 如何处理停止条件 / 重试 / 并发
- 如何把自己的执行结果翻译回 OMA 事件

### 5.3 混合能力

有些能力是平台与 harness 协同完成的，例如：

- 工具调用：平台提供工具，harness 决定何时调用
- 记忆 / 历史：平台提供持久化，harness 决定如何使用
- 中断 / 取消：平台负责信号，harness 负责响应

UI 需要把这些来源标出来，而不是混为一谈。

## 6. 术语

| 术语 | 含义 |
|---|---|
| Harness | 执行 agent loop 的引擎 |
| Catalog | 可用 harness 的清单 |
| Manifest | 单个 harness 的注册描述 |
| Capability | harness 可提供的能力项 |
| Binding | agent 与 harness 的绑定关系 |
| Profile | 某个 harness 的配置实例 |

## 7. Harness Registry 设计

### 7.1 目标

前端需要一个统一来源，能够回答：

- 现在有哪些 harness 可选？
- 哪些是已安装 / 已启用？
- 哪些是实验性 / 稳定？
- 每个 harness 支持什么能力？
- 它有没有专属配置项？

### 7.2 推荐的数据来源

建议由后端提供统一 registry，前端只消费结果。

推荐 API 形态：

- `GET /v1/harnesses`
- `GET /v1/harnesses/:id`

前端不要硬编码 `strands` / `deepagents` / `Pi Agent harness` 的行为规则。
前端只认识 manifest。

### 7.3 Manifest 建议字段

```ts
type HarnessManifest = {
  id: string;
  display_name: string;
  provider: string;
  version: string;
  status: "stable" | "beta" | "experimental" | "deprecated";
  description: string;
  docs_url?: string;
  capabilities: HarnessCapability[];
  config_schema?: JsonSchema;
  ui_schema?: unknown;
  compatibility?: {
    agent_versions?: string[];
    requires?: string[];
    conflicts?: string[];
  };
  enabled: boolean;
  installed: boolean;
};
```

### 7.4 Capability 建议字段

```ts
type HarnessCapability = {
  key: string;
  label: string;
  category: "loop" | "tooling" | "memory" | "multistep" | "delegation" | "streaming" | "observability";
  support: "full" | "partial" | "planned" | "unsupported";
  source: "platform" | "harness" | "hybrid";
  description: string;
};
```

### 7.5 注册方式

有两种注册来源，前端都应该兼容：

1. **平台内置注册**
   - 平台预装 harness
   - manifest 由后端静态或启动时注入

2. **第三方包注册**
   - 通过插件 / 包 / worker 注册 manifest
   - 前端仍然只看统一 catalog

这保证未来接入 deepagents 时，不需要重新设计 UI。

## 8. 前端页面设计

### 8.1 Agents List

建议新增以下展示：

- harness badge
- harness status badge
- capability count / warning icon
- harness filter

用户在列表页应能快速看出：

- 哪些 agent 在用 default harness
- 哪些 agent 在用 Strands
- 哪些 agent 在用实验性 harness

### 8.2 Agent Detail

建议增加一个独立的 `Harness` 信息块，至少包括：

- 当前 harness 名称
- provider
- version
- status
- capability 摘要
- docs 链接
- 配置摘要

如果该 agent 使用的是部分支持的 harness，还要明确列出：

- 已支持能力
- 部分支持能力
- 不支持能力

### 8.3 Agent Create / Edit Dialog

这是最关键的入口，建议采用“分区 + 能力说明”的方式，而不是单纯 dropdown。

#### 推荐布局

1. `Harness` 选择区
2. `Basic` 配置区
3. `Capabilities` 说明区
4. `Advanced` harness 专属配置区

#### Harness 选择方式

建议用卡片式选择，而不是纯 select：

- 卡片标题：`Default OMA`
- 卡片标题：`Strands`
- 卡片标题：`DeepAgents`
- 卡片标题：`Pi Agent`

每张卡片显示：

- 简述
- status badge
- 能力标签
- 是否推荐

#### 选择后的表现

选中某个 harness 后，UI 需要即时刷新以下信息：

- 当前 harness 的能力摘要
- 哪些平台功能会被使用
- 哪些配置可用
- 哪些配置会被隐藏
- 哪些配置是实验性的

### 8.4 Harness Catalog Page

建议新增独立页面，作为 harness 的“发现与管理中心”。

页面要回答四个问题：

1. 我有哪些 harness 可用？
2. 每个 harness 是谁提供的？
3. 它支持哪些能力？
4. 我现在能不能安全使用它？

建议显示：

- 名称、provider、版本、状态
- capability matrix
- docs / change log
- 安装 / 启用状态
- 推荐用途

## 9. 用户体验原则

1. **先理解，再配置**
   - 先让用户知道 harness 是什么，再让他填配置。

2. **默认安全**
   - 默认选项仍然保持 OMA 主路径。
   - 第三方 harness 不应该误导用户无意切换。

3. **能力可见**
   - 用户必须能看到支持与不支持项。
   - 不要只写“支持 Strands”，要写支持到什么程度。

4. **失败可解释**
   - 如果 manifest 不可用、能力不兼容、配置缺失，要明确提示。

5. **渐进披露**
   - 基本信息先出现
   - 高级配置折叠收起
   - 专属 schema 只有在选中对应 harness 时才展开

## 10. Phase 1 / Phase 2 能力边界

### 10.1 Phase 1

目标：把第三方 harness 作为可用选项接入 UI，但只暴露基础能力。

支持：

- 选择 harness
- 查看 harness 简介
- 查看 capability 摘要
- 看到支持 / 部分支持 / 不支持
- 保存 agent 的 harness 绑定
- 识别当前 harness 的 status

建议 Phase 1 仅对 `strands` 做基础支持。

### 10.2 Phase 2

目标：让 harness 的专属能力也能被 UI 结构化表达。

支持：

- harness 专属配置 schema
- 能力详细面板
- 版本兼容提示
- 迁移建议
- 更丰富的 capability 标签和依赖提示
- 支持更多第三方 harness，如 deepagents / Pi Agent

## 11. 能力边界表

| 能力 | 平台 | Harness | UI 表现 |
|---|---|---|---|
| Session / event log | 是 | 否 | 不展示为 harness 能力 |
| 模型卡 / provider | 是 | 否 | 作为平台配置展示 |
| 工具构建 | 是 | 否 | 作为平台能力展示 |
| Agent loop | 否 | 是 | 作为 harness 核心能力展示 |
| 多步规划 | 部分 | 是 | capability badge + 说明 |
| 工具调度策略 | 部分 | 是 | capability badge + 配置区 |
| 历史回放策略 | 是 / 部分 | 是 | 显示支持级别 |
| 中断 / 恢复 | 是 | 是 | 显示平台主干 + harness 协同 |
| MCP / custom tools | 是 | 取决于 harness | 以支持矩阵显示 |
| 多 agent delegation | 是 / 部分 | 取决于 harness | capability matrix |

## 12. 参考 UX 流程

```mermaid
flowchart TD
  A[打开 Create Agent] --> B[选择 Harness]
  B --> C[读取 Harness Catalog]
  C --> D[渲染 Capability 摘要]
  D --> E[填写 Basic / Tools / Skills]
  E --> F[如果有专属配置则展开 Advanced]
  F --> G[保存 Agent]
  G --> H[Agent Detail 显示 Harness 信息]
```

## 13. API / 数据合同建议

前端实现这套设计，至少需要以下数据合同稳定：

### 13.1 Agent 侧

现有 `_oma.harness` 继续作为 agent 记录上的绑定字段。

建议未来额外支持：

- `_oma.harness_manifest_id`
- `_oma.harness_version`
- `_oma.harness_config`
- `_oma.harness_capability_overrides`

### 13.2 Registry 侧

前端渲染时应依赖：

- `manifest.id`
- `manifest.display_name`
- `manifest.status`
- `manifest.capabilities`
- `manifest.config_schema`
- `manifest.docs_url`

### 13.3 兼容规则

- 找不到 manifest 时，仍然显示原始 `harness` key
- manifest 不完整时，允许只展示最小信息
- UI 不应因为第三方 manifest 缺字段而崩溃

## 14. 对 Strands 的特殊说明

Strands 当前只接入基础能力时，UI 应把它视为“可用但不完整”的 harness。

也就是说：

- 不是默认替代品
- 不是全能力承诺
- 是一个增强型可选 harness

Phase 1 的 UI 应该明确展示：

- `Strands` 已接入
- `Strands` 目前支持基础能力
- 未来可以扩展更完整能力

这能避免用户误以为“选了 Strands 就自动拥有所有高级能力”。

## 15. 预期收益

- 更清晰的产品定位：平台负责主干，harness 负责执行引擎
- 更低的后续扩展成本：新增第三方 harness 不需要重做 UI
- 更好的可理解性：用户知道自己启用了什么、失去了什么
- 更好的可运维性：manifest、status、capability 一目了然

## 16. 验收标准

这份设计如果通过，应满足：

1. 用户能在前端明确看到 agent 使用的 harness。
2. 用户能在前端明确看到该 harness 的能力边界。
3. 新增第三方 harness 时，前端不需要为每个 harness 单独写一套页面。
4. Strands 的基础能力和未来完整能力都能用同一套 UI 模型承接。
5. 平台主干能力不会被 harness 概念污染。

## 17. 待确认问题

1. harness registry 是否由后端统一提供，还是前端允许本地静态补丁？
2. harness 配置是否统一走 JSON schema，还是允许每个 harness 自定义渲染？
3. agent 详情页的 capability 摘要要展示到什么粒度？
4. default harness 是否也应该以 manifest 形式纳入 catalog？
5. 是否需要给 harness 增加“推荐用途”字段，例如 coding / research / browser / delegation？

## 18. 评审清单

### Must-have

- 平台能力与 harness 能力分层
- harness registry / manifest / discovery
- harness 状态与兼容性
- 失败降级与兼容策略
- 第三方 harness 与 default harness 共存

### Phase 1

- harness 选择入口
- harness 基本信息展示
- capability 摘要
- `strands` 基础能力说明
- agent detail 页显示 harness 绑定

### Phase 2

- harness 专属配置 schema
- 更完整的 capability matrix
- 版本兼容提示
- 迁移建议
- 多第三方 harness 的统一 catalog

### 可延后

- 推荐用途智能提示
- 运行时观测面板
- harness 级别的使用统计
- 自动迁移助手
- per-harness 文档站内聚合
