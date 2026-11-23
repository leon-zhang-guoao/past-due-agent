# OMA built-in Skills 扩展建议与行业对照

调研日期：2026-10-15。仅做源码与官方资料调研，没有修改运行实现。

## 结论

OMA 应优先把现有四种文档 Skill 做深，再增加研究、分析、业务规则和知识沉淀类 Skill。数量并不是最主要的差距：Claude Managed Agents 官方预置也是 `pdf/docx/xlsx/pptx`；更明显的问题是 OMA 目前的内置实现仅提供简短指导，尚不是包含工作流、脚本、模板、验证机制的完整能力包。

用户提到的 “deep managed agents” 在本文按 LangChain / LangSmith **Managed Deep Agents（MDA）** 理解；同时参考其开源 Deep Agents harness。Deep Agents Code 的技能目录另行注明，不能视为 MDA 自动提供的云端技能目录。

## 1. OMA 当前源码事实

- `apps/main-node/src/routes/skills.ts:67` 定义四个目录项：`builtin_xlsx`、`builtin_pdf`、`builtin_pptx`、`builtin_docx`，当前均为版本 `1`。
- `apps/agent/src/harness/skills.ts:44` 定义对应 runtime 注册项。每项只有一段 `system_prompt_addition`，提醒模型使用本地工具、检查覆盖度、说明依赖缺失；没有对应的打包脚本、模板或完整文档生产流程。源码明确说它们是 compact routing instructions。
- 同一文件 `resolveCustomSkills` 支持自定义技能摘要和完整文件按需读取，意味着扩展内置技能可以复用已经存在的文件化路线。
- `packages/shared/src/skill-bindings.ts` 当前显式维护四种文档 Skill 的 ID / 版本规则；增加新内置 Skill 时需统一目录、runtime registry、绑定校验和 Console 选择器，不能只加 UI 项。

这些结论描述本地 checkout，并非线上部署观测。

## 2. 官方产品真正提供了什么

| 产品 / 资料 | 已核实的 Skill 能力 | 对 OMA 的启示 |
| --- | --- | --- |
| Claude Managed Agents | 官方预置四种文档技能；支持上传自定义技能以及仓库 `.claude/skills` 发现。附加技能可以选择具体版本。 | OMA 数量与官方基础目录接近，但同名不表示能力实现等价。[官方 Skills 文档](https://platform.claude.com/docs/en/managed-agents/skills) |
| LangSmith MDA | `skills/<name>/SKILL.md` 包装任务步骤和配套脚本 / 模板；启动时给名称和描述，匹配任务后读正文；技能与指令、可更新记忆分开。 | 借鉴的是可复用、按需加载的工作流结构；文档没有声明默认送一整套研究 / 数据分析技能。[MDA Skills 文档](https://docs.langchain.com/langsmith/python/managed-deep-agents-skills) |
| Deep Agents SDK | 技能允许携带 `scripts/`、`references/`、`assets/`；支持多来源与按需加载。当前版本还支持技能加载后才暴露关联 tools，这是它自己的扩展。 | 工作流可跨 Agent 复用；工具是否存在仍由 runtime 决定。[Deep Agents Skills](https://docs.langchain.com/oss/python/deepagents/skills) |
| Deep Agents Code | 当前源码 built-in 目录列出 `remember`、`skill-creator`、`deepagents-thread-inspector` 三项。 | 可借鉴知识沉淀、技能创作、运行诊断三个方向，但它们不是 MDA 通用预置目录。[官方源码目录](https://github.com/langchain-ai/deepagents/tree/main/libs/code/deepagents_code/built_in_skills) |
| Anthropic 公共示例仓库 | 包括 `doc-coauthoring`、`internal-comms`、`frontend-design`、`webapp-testing`、`mcp-builder`、`skill-creator` 等示例。 | 是可参考的设计样例，不能等同于 Claude Managed Agents 全部内置能力。[官方示例目录](https://github.com/anthropics/skills/tree/main/skills) |

MDA 的 planning、filesystem、subagents，以及 runtime 的 streaming、memory、channels、schedules 属于 harness / 平台能力。它们可以被技能调用，但不能通过增加一份 `SKILL.md` 就获得。官方也分别列出了这几类构件。[MDA Overview](https://docs.langchain.com/langsmith/python/managed-deep-agents-overview)

## 3. 推荐扩展清单（OMA 产品建议，并非竞品现成功能宣称）

P0 为优先交付；P1 为第二批；P2 需要先补齐运行环境或外部连接。

| 优先级 | 技能 | 应交付的实际能力 | 依赖 / 边界 |
| --- | --- | --- | --- |
| P0 | 升级现有 `pdf/docx/xlsx/pptx` | 提取、编辑、生成；页 / 表 / 幻灯片覆盖检查；公式与图表检查；可下载成果；渲染后检查排版 | Python / Node 文档库；PDF 渲染器；字体；必要时 LibreOffice。OCR 可作为可选档，不宣称默认具备 |
| P0 | `data-analysis` | CSV / Excel / JSON 清洗、缺失值与重复检查、描述统计、分组分析、口径说明；输出结果、图表和可复跑脚本 | Python、pandas 或 polars、NumPy；默认处理会话文件；数据库需要另配连接 |
| P0 | `research` | 明确问题、搜集一手来源、核对发布日期、区分事实与推断；输出带引用的报告与证据表 | 已授权的 `web_search/web_fetch` 或 MCP；搜索服务不可用时明确降级 |
| P0 | `business-rules` | 把需求提炼为规则 ID、决策表、优先级、例外、边界样例与可追溯依据；发现矛盾和遗漏 | 文件读取即可开始；结构化规则验证脚本；真实规则执行须交给确定性程序 |
| P0 | `charts-and-visualization` | 按数据类型选择图形、标明单位和样本量、检查轴与口径；生成 SVG / PNG / PDF 和图表数据 | matplotlib / Plotly 等；交互图表需要安全的 artifact 预览，不是仅靠文本消息 |
| P1 | `statistical-analysis` | 假设、检验选择、效应量、置信区间、多重比较、回归诊断；保留可复算代码 | SciPy / statsmodels；与基础数据清洗分工，避免重叠触发 |
| P1 | `scientific-computing` | 公式推导、符号 / 单位说明、数值求解与误差检查；输出 LaTeX 和计算脚本 | SymPy / SciPy；页面数学排版由 Console renderer 提供，技能只规范输出 |
| P1 | `structured-extraction` | 将多份文档提取成约定 JSON / 表格，保留页码 / 原文定位、缺失字段与置信说明 | JSON Schema 校验器；OCR 与文档技能按需组合 |
| P1 | `doc-coauthoring` / `report-writing` | 先确定读者与大纲，再迭代证据、正文与一致性；输出统一模板报告 | 模板与文档技能；与单纯“写一篇文章”区分 |
| P1 | `skill-creator` | 把重复流程形成 SKILL.md、参考文件、脚本与样例；验证触发条件和任务效果 | 复用现有技能上传 / 版本机制；先生成可审阅包，发布新版本不改历史绑定 |
| P1 | `memory-curation` | 持久化稳定偏好、项目事实与已验证经验；带来源、日期，去重并处理冲突 | 已附加 Memory Store；读写路径取 provider 挂载 / 环境变量，不硬编码 `/mnt/memory` |
| P2 | `sql-analysis` | schema 探索、指标查询、结果校验与解释 | 数据库 MCP / connector、只读账号、查询超时与行数上限 |
| P2 | `browser-testing` | 表单流程、交互检查、截图与浏览器回归报告 | Playwright / 浏览器 runtime；现有 `web_fetch` 无法替代交互浏览器 |
| P2 | `session-diagnostics` | 分析本会话事件、失败工具、耗时与异常顺序，形成证据充分的诊断 | 受租户 / 会话授权约束的只读事件访问接口；不能让技能随意读取平台内部数据 |

建议第一批新增 `data-analysis`、`research`、`business-rules`、`charts-and-visualization` 四种，并升级现有四种文档能力。统计和科学计算可跟随，以用户实际任务与失败样例决定是否独立拆分。

## 4. 内置技能的交付标准

以下是针对 OMA 的实施建议：

1. 每个 Skill 应有明确输入 / 输出、触发条件、支持与不支持的文件类型、所需工具 / 软件包、SKILL.md、必要脚本和一组真实任务样例。安装依赖应体现在环境镜像或能力档位，不把安装成功当作隐含前提。
2. 沿用现有版本契约：新技能和技能升级均绑定具体不可变版本；已发布 Agent 和既有 Session 不因目录更新而变化。
3. 用单一 manifest 驱动目录、runtime、Console 与绑定规则，减少当前多处硬编码。展示 `OMA built-in` 来源，避免把 OMA 自写实现标成由 Anthropic 提供。
4. 给 Agent 按任务选择技能，保留名称 / 描述的按需发现；不要默认把所有正文堆进 system prompt。Deep Agents 官方特别建议控制重叠描述与技能数量。[官方编写建议](https://docs.langchain.com/oss/python/deepagents/skills#write-effective-skills)
5. 将能力分成“技能工作流”“可用执行环境”“前端成果预览”三个交付项。公式输出与数据分析 Skill 并不能单独修复 Session Detail 数学渲染；浏览器 Skill 也不能单独制造浏览器工具。
6. 引入外部技能时按具体目录核验许可和依赖。Anthropic 官方仓库明确区分 Apache 2.0 示例与 source-available 文档技能；文档技能可参考设计，不能假定可直接作为 OMA 内置重新分发。[仓库说明](https://github.com/anthropics/skills)

## 5. 验证建议

为首批 Skill 各准备少量端到端任务，比较无技能与有技能的结果：完成率、引用正确率、计算可复算率、成果能否打开、文档覆盖度、耗时和 tokens。业务规则覆盖冲突 / 例外 / 缺失输入；数据分析覆盖空值 / 单位 / 重复 / 样本偏差；文档覆盖分页、跨页表格和公式；依赖缺失应给精确说明。

此调研没有通过真实 OMA Session 验证现有文档处理质量，也未对新增 Skill 作效果实验，因此优先级是产品建议，质量差距的直接证据限于目前内置实现的源码形态。
