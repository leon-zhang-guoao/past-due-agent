---
name: atlas-agent-creator
description: Create or update an Atlas-backed business agent using a system prompt, a complete business Skill, and Atlas Semantic Contract EDN. Use for new data-analysis, monitoring, or reporting agents in OMA or another Atlas MCP host, and for extending an existing agent across those three artifacts.
---

# 创建 Atlas Agent

交付同一业务契约下的 `agent/SYSTEM_PROMPT.md`、完整的 `skill/<业务名称>/` 和 `atlas/<图名称>.edn`。已有项目沿用其路径。复用现有 Atlas 图时，在交付中记录明确的模型文件、图版本、所需 resolver 和 EQL 样例，保持单一模型来源。

| 交付物 | 负责什么 |
|---|---|
| 系统提示词 | Agent 的职责、意图路由、语言、可信工具和数据边界、业务 Skill 的入口。可用 [Prompt 骨架](assets/system-prompt.md) 起草。 |
| 业务 Skill | 意图到查询范围的转换、EQL 调用、结果读取与绑定、缺口处理、报告口径和交付。用 [业务 Skill 骨架](assets/business-skill.md) 编写 `SKILL.md`，按实际分支将查询样例、字段契约和输出格式放入 `references/`。 |
| Atlas EDN | 实体、身份、字段、数据源逻辑槽位、resolver/binding、可复用的过滤、聚合、分母和排序。使用已发布图或生成目标 Atlas 版本接受的 Semantic Contract。 |

## 工作流

1. **确定业务契约。** 从需求、现有 Agent、批准的数据源或 Graph schema 收集代表性问题。为每条路径确定实体身份、事实粒度、日期或实时口径、过滤、指标单位与分母、结果范围、缺失和权限语义。遇到会改变业务结论的歧义，依据现有契约核实，仍缺证据时把该部分标为待确认。每种主要意图至少能对应一条可检验的输入与期望输出。
2. **设计查询能力。** 先核对已有图能否组合出查询。需要新能力时，按可复用操作建模，例如识别、过滤、汇总、比较、排名和明细；每个操作明确必填输入、输出、类型与完整性条件。新增或改动图、EQL 或结果读取时，读 [Atlas 契约和调用](references/atlas-contract.md)。从一条可运行的 EQL 样例验证 resolver 路径，再扩到请求涉及的模式。升级现有 Agent 时，保留仍有调用者依赖的接口和口径。
3. **编写 Prompt 和业务 Skill。** 将稳定事实计算放在 Atlas，将执行和输出规则放在业务 Skill，由 Prompt 引导到对应规则。对自由问题保留受支持的组合能力，对监控、固定报告等提供明确路由。把业务 Skill 实际用到的 EQL、字段说明和模板一起交付；路径、MCP 工具 schema、必填输入、字段、枚举和版本均应对应同一份图。事实来源、源查询覆盖、结果读取覆盖和最终交付范围分别校验。
4. **验收并交付。** 在 [部署与验收](references/deploy-and-validate.md) 中按请求选择本地检查和目标环境验证。目标为 OMA 时，读 [OMA 打包、绑定与运行验证](references/oma-runtime.md)，交付每个业务 Skill 的可上传 ZIP，并记录 Agent／Skill／Atlas 图版本和所需环境绑定。仅在任务包含部署时执行目标环境的导入、发布或 Agent 注册。交付产物路径、实际验证结果及缺失依赖。

参考 PastDue 现有实现、定位版本差异或处理旧包时，读 [PastDue 对照与来源](references/pastdue-reference.md)。只验证通用实现时，可从 [最小只读图](assets/support-case.edn) 和契约引用中的合成数据例子开始。
