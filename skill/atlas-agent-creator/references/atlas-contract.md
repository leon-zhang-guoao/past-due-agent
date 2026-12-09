# Atlas 契约和调用

先核对目标 Atlas 版本和 Graph 上已暴露的能力。下面基于 Open Atlas Studio 源码中的 `atlas-semantic` `2.0.0`。契约格式、图发布版本及 revision、服务中的 `env/version` 和 Agent 发布版本各有自己的含义。

## 编写模型

- 单图文档的顶层键为 `:contract`、`:workspace`、`:graph`、`:vocabulary`、`:execution`、`:ownership`、`:publication`。Graph 成员列表、对应 registry 和 ownership 必须一致。依赖其他图时使用确切版本及内容哈希，随部署制品提供完整的依赖闭包。
- Entity 与 Resolver ID 用字符串，属性用全限定 keyword。定义非空的标量、非 nullable 身份，必要时使用复合键。定义属性类型、可空性和单位，集合引用声明目标及 cardinality。用 Term 表达跨属性共享语义，以显式关系和身份规则建模。
- 确定事实粒度后定义 resolver 的 `:input`、`:output` 和 `:result/cardinality`。必填依赖放 `:input`，执行时可选控制按宿主支持放 `:params` 与 `:binding/parameter-map`。在 EQL 中，身份和必填依赖从 `:entity` 或可达路径供给，执行控制作为属性或 Join 参数。验证可选参数省略和显式给值两条路径。
- 每个 resolver 或 operation 在 `:selection` 中有一个选定 binding，映射匹配所需输入和输出，SQL 绑定参数使用占位符。逻辑 Source Slot 声明 kind 和 effects，连接在环境的 Source Registry 中配置并显式映射。对只读分析用 `:read` resolver 与只读权限。
- `:many` 使用一个根集合锚和已声明的分页与排序，或目标版本支持的 `:collection`。顺序需能稳定定位重复值和跨页记录。确需全量结论时，提供来源侧聚合、范围、预期数量与覆盖证据，按业务需要提供稳定身份、分页游标或一致性标记。
- 在 `:publication` 中声明由文档实际使用的能力。为新接口提供可执行样例和预期字段。写入 `:graph/query-examples` 时，`:example/eql` 是 EQL 向量文本，`:example/entity` 单独存必填输入；业务 Skill 中的 MCP 执行请求使用下面的完整 envelope。

## 通过 Atlas MCP 取数

1. 从业务 Skill 已核验的样例开始，用当前连接的 `list_entities`、`list_attributes` 或 `search_attributes` 定点解决缺失的输入或属性名。使用全限定 keyword。普通标量直接放入 EQL 向量，集合用 join。按实际 tool schema 提交 `execute_eql`，`query` 是 EDN 字符串。
2. 小结果可从同一调用的完整内联响应取数。需要 retained result 时，在当前接口支持下传 `retain_result: true`，每个源分页请求单独绑定其实际执行响应、handle、图/环境、身份、筛选和采集时间。保留已有完整证据，缺多少字段或页就补多少。
3. `analyze_result` 的结果选择器只发送 `query`、`result_handle`、`result_handles` 三者之一，其余字段省略。重用单个结果时发送真实 `result_handle` 和必要的 `sql`，工具支持时可指定 `analysis_version: 2`。省略 `sql` 可发现 retained 表的列与行数；实际查询用该工具的 DuckDB，按已核验的列名从 `data` 投影，或在该结果范围内分析。源端事实计算仍由 Graph 控制。跨 handle 分析需匹配调用方、图及版本，并核对每份结果覆盖。
4. 检查源端分页、部分失败和覆盖；另检查 retained 响应中的行或单元格截断、类型与实际身份。跨页按唯一键与游标推进，核对预期数量和可能的范围漂移。读取的分页完整性只覆盖该次源响应；多个采集也各有自己的时间。把真实零值、空集合、未找到、无权限、部分失败和不可验证的数据分别呈现。
5. 根据实际错误做有依据的更正。例如 schema 拒绝时校对字段；handle 确认过期才重查；若来源错误或无法确认关联，保留独立证据并明确受影响范围。替代查询须保持原范围、粒度、分母和时效语义。宿主参数异常时，收集能取得的模型参数、实际发出的请求和原始响应；宿主拦截与参数序列化是宿主能力。

## 最小例子

[示例 EDN](../assets/support-case.edn) 假定测试 SQL 源已有 `cases` 表。可在临时合成数据库使用以下 fixture，再将 `support-db` 绑定到获准的只读测试连接。

```sql
CREATE TABLE cases (id INTEGER PRIMARY KEY, title VARCHAR(200) NOT NULL);
INSERT INTO cases (id, title) VALUES (42, 'Reset test account');
```

```json
{"query":"{:entity {:support.case/id 42} :query [:support.case/title]}"}
```

ID `42` 经 `case-by-id` 返回标题 `Reset test account`。用 ID `99` 验证未匹配分支。合成 fixture 适合校对绑定和返回，实际部署仍需用目标连接执行同一路径。
