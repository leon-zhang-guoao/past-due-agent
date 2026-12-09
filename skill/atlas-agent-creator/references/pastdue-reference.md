# PastDue 对照与来源

以下路径相对 `past-due-agent` 项目根目录；模板和通用流程可独立于该仓库使用。

| 需要核对 | 项目资料 |
|---|---|
| 三层职责、运行主路径 | `AGENT_SKILL_EDN_DESIGN.md`、`DESIGN.md`、`agent/SYSTEM_PROMPT.md`、`agent/INVOCATION_EXAMPLES.md`、`skill/pastdue-analysis/SKILL.md`。 |
| 指标与执行 | `skill/pastdue-analysis/references/metric-definitions.md`、`data-contract.md`、`atlas-query-playbook.md`、`interactive-planning.md`、`result-reader.md`、`completion-contract.md`、`report-format.md`，以及同目录完整 `.eql` 样例。 |
| 实际模型和发布身份 | `atlas/charts/pastdue.edn` 是组合图。`atlas/sources.edn` 是环境连接模板；`atlas/charts/source.edn` 与 `atlas/charts/*.attr.edn` 是参考。选择同一版本的 Prompt、Skill 与图，核对 `skill/pastdue-analysis/references/release-manifest.edn`、`releases/pastdue-agent-v3.7.2.zip` 与实际部署版本。 |
| 部署、测试和历史修复 | `docs/CURRENT_3_7_0.md`、`docs/DEPLOYMENT_V3.md`、`docs/VALIDATION_V3.md`、`ACCEPTANCE_TESTS.md`、`tests/fixtures/live-question-cases.json`、`scripts/validate_bundle.py`、`scripts/build_release.py`。历史文档按各自适用版本使用。 |
| 可选 HTML 委派 | `docs/HTML_SUB_AGENT_3_5_1.md`、`skill/pastdue-html-report/SKILL.md`、`skill/pastdue-html-report/references/sub-agent-contract.md`。 |

## 可借鉴的设计

- PastDue 以共享的识别、筛选、聚合、比较、排名和明细接口支持交互问题，同时为监控、历史、测试和固定报告保留预设。`docs/COMPOSABLE_ANALYSIS_3_5.md` 展示集合筛选与 Top N 扩展时如何保留候选分母。新领域根据自己的业务契约定义时间、阈值、预设、身份及分母。
- PastDue 使用专门的实时概况与身份识别，复用集合指标查询。`docs/diagnostics/source-failure/IDENTITY_ENV18_REV11_FIX.md` 展示如何区分本地 SQL 复现、真实源端错误和最终回答的指标误读。入口 Prompt 标为 3.7.2，当前组合图发布 3.7.2 / revision 11；部分入口文档仍描述早期版本。
- `docs/diagnostics/source-failure/SCHEMA_DISCOVERY_AMPLIFICATION_3_6_3.md` 展示定点 schema 发现、宿主结果分页和源执行的不同成本。`docs/RESULT_READER_FIX_3_3_7.md` 展示如何核对真实 handle 和交付完整性。移植时从实际宿主确认工具和限制，沿用机制并选用本领域规则。

## Atlas 和 OMA 核对点

`atlas/open-atlas-studio/` 中，`docs/contracts/ATLAS-SEMANTIC-CONTRACT-V2.zh-CN.md`、`docs/help/contract-format.md` 与 `docs/help/external-ai.md` 说明模型契约和导入。`modules/common/dialect/src/open/atlas/common/semantic_contract.clj` 定义契约校验，`modules/common/dialect/fixtures/semantic-v2.edn` 提供最小 fixture。`modules/studio/tools/src/open/atlas/studio/tools/impl/semantic_declarations.clj` 区分单图草稿与 package 导入，`modules/server/mcp/src/open/atlas/server/mcp/impl/tools.clj` 定义数据面工具参数和结果读取。

`oma/tds-managed-agents/` 提供 OMA 的 Console、Node API 与执行代码。按 [OMA 打包、绑定与运行验证](oma-runtime.md) 选择部署入口。PastDue 的 `releases/pastdue-analysis-skill-v3.7.2.zip` 同时包含分析和 HTML 两个 Skill；用选定版本的各自完整目录单独打包。HTML 路径下父 Agent 要先读交接契约才会调用子 Agent，子 Agent 的包在其运行时挂载。部署时核对父 Agent 在调用前能读取该契约，例如将共享契约随父包提供并更新引用，或明确给父 Agent 绑定对应包。按实际挂载路径验收。
