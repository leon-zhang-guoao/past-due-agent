# MCP 目录首版：初步影响矩阵与代码证据

状态：规格准备；仅源码观察，未运行产品测试，尚非实现完成审计。
范围依据：[已确认的产品范围](product-brief.md)；行为规格：[Spec 草案](spec.md)。
默认路径为 on-premise Node。实现前依据最终改动复核本矩阵，新增消费者或
公共契约变化必须补入。源码路径放在这里，避免将 Spec 绑定到具体文件布局。

## 当前读写与推荐链路

1. [共享内置目录](../../packages/integrations-core/src/mcp-registry.ts)提供静态
   连接及业务描述；[注册目录存储](../../apps/main-node/src/lib/mcp-registry-store.ts)
   保存按 tenant 隔离的自定义项，以及 owner 和 workspace/private 可见性。
2. [注册目录路由](../../apps/main-node/src/routes/mcp-registry.ts)读取请求主体和
   工作区上下文，GET 返回可见项；既有 POST/DELETE 是本轮需保持的邻接写契约。
3. [Ask OMA 候选获取](../../apps/main-node/src/lib/ask-oma-builder-connections.ts)
   依据调用主体获取自定义项，与含业务描述的内置项合并并去重，仅传非秘密业务
   元数据。平台内部 Agent 的身份不能替代请求用户的目录权限。
4. [Ask OMA 指令](../../apps/main-node/src/lib/ask-oma-diagnostic-agent.ts)要求从
   每轮候选推荐、给出理由并避免授权/连通性宣称；[会话服务](../../apps/main-node/src/lib/ask-oma-diagnostic-session-service.ts)
   对返回和历史摘要中的推荐按当前候选过滤。存在过滤不等于已证明语义相关性。
5. [Agent 配置](../../apps/console/src/pages/agents/AgentFormDialog.tsx)已有
   Connections、推荐采用和 Pick known 入口；[业务选择器](../../apps/console/src/components/BusinessConnectionPickerModal.tsx)
   支持独立于需求的浏览/搜索。[高级选择器](../../apps/console/src/components/McpServerPickerModal.tsx)
   也支持手动搜索。选择复制连接配置，不建立目录 ID 强引用。
6. [Vault 详情](../../apps/console/src/pages/VaultDetail.tsx)也合并内置与注册目录，
   是共享数据变化时必须回归的消费者。

当前代码中业务选择与 Ask OMA 对缺少业务描述的内置项进行筛选；独立目录的
“完整可发现范围”不能无意继承这个相关性条件。应核对页面、选择器和推荐在
字段完整性上的差别；不要求 Ask OMA 推荐没有足够描述的候选。

## 初步影响矩阵

| 路径 | 计划影响及验证要求 |
| --- | --- |
| Console 独立目录 | 新增只读浏览、搜索、详情及加载/空/错误反馈；检验不依赖需求和推荐，来源与缺失信息清楚。 |
| Console Agent 创建/编辑 | 复用已有手动选择和显式采用；验证无推荐时可探索、选择后保留草稿、继续对话和最终保存。既有登记/编辑流程不增加入口也不删除。 |
| Node 目录 API/存储 | 优先复用 GET 和既有可见性；如提取共用读取或改变响应，真实 HTTP 覆盖身份、工作区、私有项、角色和错误；回归 POST/DELETE 原契约。 |
| 平台内嵌 Agent：Ask OMA | 本轮关键消费者。观察真实推荐相关性、澄清与 fallback；验证每轮与历史候选按当前调用者重新过滤，实际内部 Agent/Session 创建仍通过验证。 |
| Vault/凭证配置 | 目录读取为邻接消费者；回归可见候选、显式凭证配置，确认发现与推荐未读取秘密或授予授权。 |
| 已有 Agent 版本/Session | 不改变连接存储和快照契约；记录旧/缺省字段用例、继续对话与已有配置未被目录变更重写。若触及共享创建服务须扩大真实服务覆盖。 |
| 文档提取/其他平台 Agent | 当前目录获取直接调用链未发现这些消费者，不计划改造。若修改共享 Session/Agent 创建或校验，必须重新纳入并验证真实内部生产者，不能仅测 Ask OMA。 |
| Package 发布/测试 | 不改变 Package 创建/发布语义。若共用内置目录或公共 SDK 发生修改，运行所属包检查及受影响 Package 流程；SDK 改动附 changeset，不执行发布。 |
| 调度/后台工作 | 当前目录获取直接调用链未发现消费，连接执行继续使用已保存配置；不计划改变调度。若改动进入运行时解析或共享服务，补充调度/恢复验证。 |
| 专项集成 | GitHub/Slack/Linear 等集成配置不等于目录条目；首版不修改其授权和运行流程。共享静态目录变更时复核是否间接影响这些模块。 |
| 评估 | 真实推荐场景作为本轮验收证据，不新增评估产品或修改既有 Evaluation Run 契约；若触及其共享服务须补回归。 |
| 委派与本地运行时 | 不改变 callable Agents、MCP 工具构造、代理和运行连接；目前不在直接目录读取链。若实际改动越过目录边界，重新检查委派、恢复、工具过滤和本地执行。 |
| SDK/CLI | 当前未在 SDK 源码检索到 mcp-registry 专用资源。此观察不是 API/SDK 已一致的结论；实现前复核同步进行中的 SDK 工作。公共契约变化按下述规则同改同验，不主动扩展全部 SDK 整改。CLI 无新命令需求。 |
| Builder MCP | 当前设计结论 no tool change：Ask OMA 已有内部候选输入，独立目录不要求新工具。实现前核对现有工具契约；触及配置/验证/发布工具时必须同步检查，不擅自改变服务 API Key 主体。 |
| Cloudflare | 非默认交付对象，不做对齐或部署；共享包若变化要说明影响，不能用 Cloudflare 测试代替 Node 入口证据。 |

上表的排除依据是本轮计划不修改运行配置及相关服务，并结合当前目录符号的
直接调用检索；不是对整仓库“不受任何间接影响”的证明。每张实现 ticket 按
实际 diff 再追踪生产者、消费者和共享边界。

## 权限与兼容性注意事项

- 术语以 [CONTEXT](../../CONTEXT.md) 为准。现行权限说明见
  [Workspace access rollout](../../docs/workspace-access-rollout.md)；ADR 0002
  标记为历史提案，ADR 0003 已被替代，不从它们恢复旧 API Key 身份假设。
- 目录可见性目前由目录路由/存储的规则实现；不能为了页面方便在浏览器加载全部
  注册项后才过滤，或把用户输入的候选当作服务端授权来源。
- API Key 按自身有效主体检查，另覆盖现行迁移兼容模式；auth-disabled 本地模式
  不能作为权限通过的证据。admin/owner 的合法工作区范围也需正例覆盖。
- 既有 Agent 保存的是连接配置，目录删除不自动撤销运行连接。本轮不增加强引用、
  迁移、回填或级联删除；验证历史记录缺少推荐摘要等可选字段仍可处理。
- 目录移除/可见性变化后刷新当前候选，不复用旧推荐暴露不可见项；保持原 Agent
  配置与处理对话推荐失效是两个不同契约。
- 目录读取失败需与无匹配区分；不得将错误空数组作为有证据的“没有可用系统”。
  加载失败时是否需要提示词/响应补充，先以现有链路的实际基线判断。

## REST / SDK / Builder MCP 对照

依据 [项目验证规则](../../docs/agents/verification.md)：

| 最终改动 | 同一实现中需要完成 |
| --- | --- |
| 仅页面复用既有 API，公共契约未变 | 记录读取契约与现有 SDK 情况；验证页面使用实际响应，不声称修复了整个 SDK 覆盖。 |
| 新增/修改公共目录读取、过滤、响应字段或共享序列化 | 同步类型化 SDK、导出/生成类型、文档、回归和 changeset；SDK 对实际 Node 路由验证成功及权限/错误负例，raw 不算覆盖。 |
| 仅服务端修复，SDK 已符合契约 | 记录无需 SDK 源码变化的理由，仍验证受影响 SDK 实际调用。 |
| 影响已有 Builder 工具 | 同步 discovery/schema、输入、结果/错误与真实 API 验证；重新记录 update existing tools / add a tool / no tool change 决策。 |

不为了实现只读页面预先发明新端点或工具；具体模块提取由实现前基线与测试
需求决定。同步发生的 SDK 整改须在开始实现前重读，避免并行修改冲突。

## 验证准备与现有测试

- [注册目录测试](../../apps/main-node/test/mcp-registry.test.ts)：输入校验、真实
  SQLite 存储可见性，可复用固定数据；尚不能替代完整鉴权 HTTP 路由。
- [候选获取测试](../../apps/main-node/test/ask-oma-builder-connections.test.ts)：
  主体、目录合并等边界；不证明实际模型相关性。
- [Ask OMA 会话测试](../../apps/main-node/test/ask-oma-diagnostic-session-service.test.ts)：
  推荐 ID、去重、当前候选与历史过滤；替代 Session 创建的测试不证明真实内部
  Agent 的具体 Skill 版本和快照校验通过。
- [业务创建交互测试](../../apps/console/src/pages/agents/AgentFormDialog.business-mode.test.tsx)：
  已有推荐采用、自定义候选和草稿相关场景；其 MSW 响应不能证明服务端授权。

规格确认后，在实施票据中记录具体 fixture、可运行入口与依赖。依次建立改动前
基线、对应缺口复现、修正后同场景结果；只有文档变动时不运行产品测试。
最终证据单列：代码检查、完整运行流程、真实模型样例、人工验收、环境阻塞、
部署与数据迁移；不得把未执行项写成通过。
