# MCP Catalog 规格交接

更新时间：2026-11-01。

- 已确认：[产品范围](product-brief.md)的目标、Q1–Q7 及六类验收场景。
- 已整理：[规格](spec.md)、[初步影响矩阵与源码证据](engineering-boundaries.md)。
- 当前阶段：Spec 已标记 ready-for-agent；票据 01 目录实现、集成验证与双轴审查
  已完成。票据 02 已由 Codex 开始，现有推荐链路已核对，补了无推荐时的手动
  搜索入口；真实模型基线和完整运行流程仍待验收。证据见 [evidence.md](evidence.md)。
- 已确认测试入口：真实 Console → Node 用户流程为主，鉴权 HTTP 边界补权限负例，
  同一 Ask OMA 流程用真实模型建立推荐质量基线。
- 票据：01 只读目录与真实鉴权；02 Ask OMA 推荐基线、质量缺口修正和显式采用。
  两者可独立开始，集成验收各自纳入对应完整用户流程。
- 票据 01 增加只读 MCP Catalog 页面与实际鉴权 Node HTTP 测试；Console/Main-node
  typecheck、目标测试及 Console build 通过。完整包测试存在不相关失败，记录于 evidence。
- 未执行：票据 02 真实模型评估、部署、数据迁移、push。模型场景见
  [固定场景集](02-model-scenarios.md)；等待本地测试 API Key 配置，不在 Git
  保存密钥。用户确认以 `6f3a1df` 为 ticket 02 code-review 基点。
- 本轮 fallback 与测试/证据提交为 `eec0360`；双轴复审没有代码问题，Spec
  仍要求真实模型场景和完整创建流程证据。下次先检查本地 `.env` 是否就绪。
- 无 API Key 时已用已登录 Codex CLI 对固定合成目录做七种推荐场景、八次独立
  模型输出的探索性模拟；结果见 [evidence.md](evidence.md)。其中一次多系统
  输出把推荐放在 JSON 顶层，按现有 OMA parser 会丢失；同输入复跑格式正常。
  这不替代实际 Ask OMA 入口基线，票据仍为 `in-progress`。
- 工作分支仍为原 checkout；票据 02 本轮只拥有相关 Console 组件/测试与本
  effort 文档，不要混入其他聊天的工作。
- 工作区同时有 SDK/REST 对齐、Operator MCP 设计、sandbox 文档等变动；复工先看
  Git 状态，尤其重读实际 SDK 契约，不要覆盖并行工作。

工作流记录：[workflow-plan.md](workflow-plan.md)。已确认范围和测试边界无需重新访谈。
