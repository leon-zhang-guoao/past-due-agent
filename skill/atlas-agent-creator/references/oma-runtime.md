# OMA 打包、绑定与运行验证

以目标实例的 on-premise Node 路径 `apps/main-node` 为基准。Atlas 提供已发布图的 MCP 数据面，OMA 管理 Agent、Skill、凭证和 Session。把图导入 Atlas，把 Prompt 与业务 Skill 绑定到 OMA Agent。

## 1. 打包和上传业务 Skill

- **一个 Skill 一个 ZIP。** `SKILL.md` 使用大写文件名和 UTF-8，位于 ZIP 根目录或唯一顶层 Skill 文件夹内。随包保留它引用的 `references/`、`assets/` 或实际使用的脚本。项目发布包可以携带多个 Skill；上传时从所选发布版本逐个取出完整目录打包。以包内相对路径为准检查引用。跨 Skill 引用需要同一执行环境实际挂载目标包，或随当前包提供所需的独立契约。
- **元数据用单行。** OMA 上传入口按行提取 frontmatter 的 `name` 与 `description`，写成单行值。自定义 Skill 默认在 Prompt 上下文提供说明和入口路径，完整正文与参考文件由宿主挂载。让 Prompt 明确要求相关请求先读已绑定 Skill 的 `SKILL.md`；以宿主提示的位置为准，确认所选 harness 有可读文件的工具。
- **按版本绑定。** 在 Console Skills 上传，或调用 `POST /v1/skills/upload`，以 multipart `file` 传 ZIP；更新用 `POST /v1/skills/{id}/versions/upload`。记下返回的 Skill ID 和具体版本。只有确实需要宿主自动准备脚本依赖时，才按目标实例支持的 `skill-runtime.json` 管理；普通 Prompt、参考文件和 EQL 查询无需脚本依赖。

在 `skill/` 目录中可用 `zip -r ../inventory-analysis-oma.zip inventory-analysis -x '*/.DS_Store'` 创建单 Skill ZIP。替换示例名称，并在打包前核对目录只包含部署所需的文件。

## 2. 配置 Agent 和会话

使用 Console，或通过 `POST /v1/agents` 创建、`PUT /v1/agents/{id}` 更新。以下为 Agent 配置片段，填入工作区已配置的模型和正式上传的 Skill 版本。只读分析的 `allowed_tools` 根据图实际公开的工具和 Skill 使用场景裁剪。示例选用 OMA 内置文件工具中的 `read`。

```json
{
  "name": "库存分析",
  "model": "<workspace-model-id>",
  "system": "<agent/SYSTEM_PROMPT.md 的正文>",
  "tools": [{"type":"agent_toolset_20260401","default_config":{"enabled":false},"configs":[{"name":"read","enabled":true}]}],
  "skills": [{"skill_id":"<skill-id>","type":"custom","version":"<skill-version>"}],
  "mcp_servers": [{"name":"open_atlas","type":"http","url":"<graph-data-plane-mcp-url>","allowed_tools":["execute_eql","list_attributes","analyze_result"]}]
}
```

1. MCP URL 使用部署方为目标图提供的数据面地址。`allowed_tools` 填上游工具名，例如 `execute_eql`；OMA 可能向模型暴露成 `mcp__open_atlas__execute_eql` 等别名。按需加入 `list_entities`、`search_attributes`、`compute_metric` 等已公开能力，凭证的图访问范围由 Atlas 管理。
2. 用 OMA Vault 的 `static_bearer` 保存 Atlas Graph token，`mcp_server_url` 对齐 Agent MCP URL。Node 按规范化的 origin 和完整路径匹配凭证；同主机的不同图路径分别配置。给新会话选用对应 Environment 和 `vault_ids`，验证 MCP 发现及最小查询。交付物只放逻辑名称或占位符。
3. 保存配置产生新的 Agent 版本；指定 `{ "agent": { "id": "<agent-id>", "version": 3 }, "environment_id": "<env-id>", "vault_ids": ["<vault-id>"] }` 创建验收会话，`3` 换成实际返回的版本。上传新 Skill 版本之后，需要以该版本更新 Agent，再创建新 Session。既有 Session 绑定旧 Agent 配置快照，Atlas 数据面仍调用目标图的实际 serving 版本。回滚时分别核对 Agent/Skill 与 Graph 的兼容组合。

使用 **OMA Builder MCP** 时，先查 `list_models`、`list_harnesses`、`list_skills`，把已上传 Skill 的版本引用写入 Agent Package，再按 `create_package_draft`、`validate_package`、`publish_package` 处理。该 Package 保存 Agent 定义、Skill 引用与连接需求；文件上传、Atlas EDN 导入以及 Environment、Vault 和运行会话绑定各走自己的入口。

## 3. 验证执行与交付

- **Skill 入口。** 在 Session 里确认 Agent/Skill 版本、`SKILL.md` 读取和关键参考文件可用。跑一条已知 EQL，再用代表性问题检验意图、查询范围和交付；按需覆盖歧义、空值、无权限和多页。
- **三个读取层次。** Atlas 源分页决定图查询范围；Atlas `result_handle` 指向该次查询的保留结果；OMA 的 `result:<session>:<seq>` 引用只用于找回同一会话的原始工具事件。默认 Node harness 可以通过实际暴露的 `read_tool_result` 按返回的 `next_offset` 继续回读（当前源码单页最多 2 KiB，offset 按 UTF‑16 计）。使用窄投影、小结果与定点 schema 发现，优先保留已核对的字段；回读后的页还要检查 Atlas 的行/单元格截断和源覆盖。
- **故障归因。** 在 Session 事件用 `agent.mcp_tool_use` 的 `id` 和 `agent.mcp_tool_result` 的 `mcp_tool_use_id` 关联调用；有 Atlas handle 时另核对其真实来源。区分 MCP 注册或凭证不匹配、请求拒绝、Atlas 源执行失败和 OMA 回读遗漏。需要区分宿主参数与实际上游请求时，使用能取得的 Atlas 原始请求或代理观测；单靠模型所见的预览无法确定这一点。
- **仅在需要子 Agent 时。** 通过 `callable_agents` 绑定真实 Agent ID，确认所选 harness 暴露 `call_agent_*`。当前 Node 原生委派在同一 Session 的子线程里运行，共享 sandbox，子 Agent 使用独立上下文及自己的工具配置。给出明确 payload 和返回结构，记录 `session.thread_created` 实际子 Agent 版本并回读交付文件。要求锁定子 Agent 版本时，核对目标 harness 的版本解析；在支持的 Node Builder handoff 路径使用 `callable_agent_versions` 表达固定版本。其他运行时按实际文件与版本传递能力验收。

## 源码核对点

以下路径相对 `oma/tds-managed-agents/`。目标实例与本检出版本有差异时，以目标版本的行为和实际验收为准。

| 核对事项 | 位置 |
|---|---|
| 单 Skill ZIP、元数据、上传 API | `apps/main-node/src/routes/skills.ts` |
| Agent 和 Skill 版本、Session 快照 | `packages/api-types/src/types.ts`、`packages/http-routes/src/sessions/index.ts`、`apps/main-node/test/agent-skill-version-binding.test.ts` |
| 文件挂载与 Prompt 路由 | `apps/main-node/src/index.ts` 的 `buildSkillPlatformRemindersForNode`、`apps/agent/src/harness/skills.ts`、`apps/agent/src/harness/skill-runtime.ts` |
| MCP 凭证、工具策略与 Console 模板 | `apps/main-node/src/lib/node-mcp-binding.ts`、`apps/main-node/src/lib/mcp-credentials.ts`、`apps/agent/src/harness/mcp-tool-policy.ts`、`apps/console/src/data/templates.ts` 的 `open-atlas-analyst` |
| 会话工具回读、委派与发布 | `apps/agent/src/harness/tool-result-projection.ts`、`apps/agent/src/harness/shared/tool-event-bridge.ts`、`apps/main-node/src/lib/node-thread-executor.ts`、`apps/main-node/src/lib/node-callable-agent.ts`、`apps/builder-mcp/README.md` |
