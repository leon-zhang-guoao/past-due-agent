# 部署与验收

分别记录每一层的实际结果和版本。上线既有 Agent 时，先保存正在使用的 Prompt、完整 Skill、实际 graph/source 绑定及 serving 版本，用作同一兼容组合的回滚依据。

## 本地检查

- 用 EDN 解析器、目标版本的契约 validator/编译器检查模型与绑定。核对 EQL 样例的必填输入、输出、类型和权限预期。若用了合成数据，记录数据库方言与版本；触及 SQL 或映射时检查真实引擎版本、分页、nullable / Decimal 的传输。
- 校验业务 `SKILL.md` 的 YAML frontmatter 和所有引用，按宿主的打包方式保留整个目录与相对路径。核对 Prompt 指定的 Skill 名称、Skill 使用的图能力，以及交付模块依赖的实际字段。源码中的生成器、历史开发 runtime、发布脚本和归档保留其开发角色；运行时仅安装本次需要的能力与文件。
- 选择代表问题做端到端验收样例。至少覆盖正常查询、业务上适用的缺失或歧义、参数或权限失败，以及一条组合问题或保留范围的追问。按实际功能补充多页、时间口径、精度和独立指标对照。预先写下期望事实与交付范围，结果由实际输出和独立数据或人工核对支撑。

## Atlas 测试图

- **Studio 文件导入**。选择目标 Graph，在 **Model → Import/Export → Import model (.edn)** 导入单图 Semantic Contract，校验并保存草稿。将 resolver 绑定到加入本图、类型兼容的 Sources。Studio 从环境取得真正的连接与凭证，模型 EDN 只保存逻辑配置。
- **Studio Builder MCP**。向选定图写入单图模型时，先 `get_graph` 取 EDN 和 revision，再用 `upload_graph(graph, text, expected_revision)` 保存完整模型并保留图身份及来源绑定；首个草稿的 revision 按宿主字段为 `0`。跨图导入使用 `atlas-semantic-graph` package，向 `import_semantic_graph` 提交 package `text`、`root_graph` 和 `apply=false` 取计划，应用时提交审核后的 `targets`、实际 `plan_id` 且设置 `apply=true`；计划失效时重新预览。两条路径使用相应 workspace token，按宿主实际工具 schema 操作。
- **发布和服务**。先在测试图做契约与来源校验，直接执行小 EQL 及受影响的分页/结果读取。获准发布时，Studio 用 `publish_graph` 的预览与应用流程，Server Console 按该版本的 **Import Graph → Publish** 发布制品。用目标环境 Graph token 的数据面 `execute_eql` 验证 serving 版本和数据；Builder 的同名工具读取草稿。兼容的 Prompt/Skill-only 更新可复用当前已验证的图。

## Agent 宿主

在 OMA 按 [OMA 打包、绑定与运行验证](oma-runtime.md) 操作。其他宿主按各自注册方式绑定 Prompt、完整业务 Skill 和目标图数据面 MCP，并从宿主会话确认实际的工具 schema。Agent、Graph、Sources 的实际绑定及凭证由环境管理。

如果交付用到平台原生子 Agent，按宿主 schema 注册及关联实际 Agent，绑定所需 Skill/工具，定义结构化 payload、事实来源、返回契约和文件共享方式。验收父 Agent 发起与等候、子 Agent 写入、父 Agent 实际回读及内容核对。

用绑定待验版本的全新 Agent 会话运行验收问题。保存实际 Graph/revision/`env/version`、EQL 与响应关联、截断和覆盖、对照数据及最终交付；对受限身份跑权限样例。记录本地文件检查、合成 SQL、线上 Graph 与 JDBC、真实 Agent 分别是否完成。环境缺失或未执行的阶段标注 `NOT_RUN` 及具体依赖。只以已验证的兼容组合切换生产，回滚时恢复之前保存的实际配置与对应版本。
