# Agent、Skill 与 Session 版本绑定设计及实施计划

日期：2026-10-10  
状态：设计草案，产品语义已确认，尚未实施。  
范围：主 Agent 配置版本、Skill 版本绑定、Session 创建与展示、历史数据兼容。

## 1. 已确认的产品规则

1. Agent 编辑页允许选择 Skill 的具体版本。添加 Skill 时默认选中它当时最新的具体版本。
2. “最新”只是默认选择动作，不能作为持久化的版本值或持续跟随策略。
3. 保存 Agent 时，Skill 绑定必须包含具体版本；配置发生实际变化时产生新 Agent version。无变化保存不产生新版本。
4. 创建 Session 时允许选择 Agent 的具体版本，默认选中当前最新的具体版本。
5. Session 保存所选 Agent version 的完整配置快照，包括具体 Skill 版本；后续任务、重启及恢复都使用此快照。
6. 更新 Agent 的 model、system、harness、工具、MCP 配置、renderer 配置或 Skill 绑定，均不改变已有 Session。
7. Skill 发布新版本，不修改已有 Agent version，也不修改已有 Session。要采用新版 Skill，先更新 Agent 并保存，再新建 Session。
8. 编辑 Agent 时，以普通信息提示已绑定 Skill 有新版本，用户主动选择后只修改草稿。
9. 旧 Session 被动展示绑定的 Agent version，以及“有新版本”。不弹窗、不自动升级、不提供当前 Session 的升级功能。

## 2. 行为矩阵

初始状态：A-v1 绑定 S-v3，A-v2 绑定 S-v2。

| 操作 | Session 实际配置 |
|---|---|
| 创建 Session 1，选择 A-v1 | A-v1 + S-v3 |
| 创建 Session 12，选择 A-v2 | A-v2 + S-v2 |
| S 发布 v4，继续 Session 1 | A-v1 + S-v3 |
| S 发布 v4，继续 Session 12 | A-v2 + S-v2 |
| S 发布 v4，新建 Session 选择 A-v1 | A-v1 + S-v3 |
| S 发布 v4，新建 Session 选择 A-v2 | A-v2 + S-v2 |
| 编辑 A，将绑定改成 S-v4，保存为 A-v3 | 已有 Session 不变 |
| 新建 Session 选择 A-v3 | A-v3 + S-v4 |
| 在创建界面已选 A-v2，此时别人发布 A-v3，随后提交 | 仍创建 A-v2 的 Session |
| 在编辑界面已选 S-v3，此时别人发布 S-v4，随后保存 | 仍保存 S-v3 的绑定；可以提示有新版 |

版本号相互独立。Skill 版本在当前实现中是字符串，通常为时间戳；不得把它解析为 Agent 的整数版本号，也不得仅靠字符串大小判断最新版本。

## 3. 已核实的代码现状

| 位置 | 现状及改动原因 |
|---|---|
| `apps/console/src/pages/agents/AgentFormDialog.tsx` | 自定义 Skill 新绑定写 `version: "latest"`；文档 Skill 绑定省略 version。两个入口均需修改。已有具体版本绑定可以保留。 |
| `packages/api-types/src/types.ts` | Skill 引用已有 `version?: string`，Agent 有整数 version；需要区分写入输入与已保存配置的约束。 |
| `packages/agents-store/src/service.ts` | 持久化调用者传入的 skills，实际变更时保存旧快照并增加 Agent version。适合集中执行写入约束，避免创建入口绕过。 |
| `packages/http-routes/src/agents/index.ts` | Agent 创建/修改传递 skills；需要映射版本验证错误和旧客户端兼容输入。 |
| `packages/http-routes/src/sessions/index.ts` | 已解析 `{id, version}`，但历史版本选择受 `anthropicSdkCompat` 控制；创建时直接复制 Agent 配置。版本选择应与兼容格式开关解耦。 |
| `apps/console/src/pages/SessionsList.tsx` | 创建表单当前提交 Agent ID 字符串，需要增加版本选择并提交对象。 |
| `apps/console/src/pages/agents/agent-version-history.ts` | 已有合并历史版本与当前记录的方法，可以复用。版本列表接口只包含历史版本。 |
| `apps/main-node/src/registry.ts` / `apps/agent/src/runtime/session-do.ts` | 主 Agent 优先读取 Session 快照；缺少快照时回退到当前 Agent。新 Session 应保证快照完整，旧数据走明确的兼容流程。 |
| `apps/agent/src/harness/skills.ts` | 提示与文件加载各自把 latest/空 version 解析为当前最新版本，且读取当前 Skill 元数据。应改成只按具体绑定读取执行内容。 |
| `apps/main-node/src/index.ts` | 每轮解析 Skill 并挂载文件；Node 委派目标 Agent 读取当前配置。 |
| `apps/main-node/src/lib/skill-file-mounter.ts` | 写入文件但未清理不再属于目标包的残留文件。旧 sandbox 的首次规范化需处理平台管理的 Skill 目录。 |
| `apps/console/src/pages/SessionDetail.tsx` | 保存会话 Agent 摘要，但 harness 展示另外获取当前 Agent 配置，需要使用快照中的执行配置。 |
| `apps/main-node/src/routes/skills.ts` / `apps/main/src/routes/skills.ts` | 已有版本列表、版本内容；CF 还可删除单版本。固定绑定需处理被引用内容的保留。 |
| `packages/cli/src/bridge/lib/session-manager.ts` / runtime bundle 路由 | ACP 启动时从 Session 快照构造文件包，同样要使用具体版本。 |

Node 当前启用了相关兼容开关，所以它能接受历史 Agent version；不能由此推断所有部署模式均支持。

## 4. 数据与共享模块设计

保留现有 Agent skills 数组形状，例如：

```json
{
  "id": "agent_A",
  "version": 3,
  "skills": [{ "skill_id": "skill_S", "type": "custom", "version": "1760000000000" }]
}
```

新保存的托管 Skill 引用必须具备非空、非 `latest` 的具体版本。Session 沿用现有 `agent_snapshot`，正常数据无需再维护一套独立 Skill 版本字段。Snapshot 内容必须与所选 Agent version 一致。

在 `packages/agents-store` 内新增版本绑定模块，以少量接口集中以下规则：

- `normalizeSkillBindings(input, catalog)`：只用于 Agent 写入及受控旧数据转换；空版本或旧客户端 latest 输入转换成具体版本，具体版本验证后原样保留。
- `validateExecutableSnapshot(snapshot, catalog)`：验证新 Session 的快照可执行且没有浮动 Skill 引用，不能在这里自动追踪最新版本。

上述名称为设计建议。模块通过注入的目录查询适配器读取 Skill 元数据、版本 manifest；Node 与 CF 共用规则，不在模块内部构造存储客户端。原有 AgentService 的纯业务结构保留，通过依赖接口执行校验。

兼容旧客户端可暂时允许写入请求含 latest/空 version，但返回值和存储结果必须是具体版本。这是一次性的输入默认值转换，不是新增绑定策略。已有绑定在无关字段编辑时不得隐式升级。

Skill 的标题、描述、挂载名称等执行相关元数据也应来自对应版本。当前 manifest 缺少部分元数据：新版本保存时增加不可变的版本元数据；老版本可从自己的 SKILL.md 提取，无法提取时使用固定的保守回退值。不能让当前 Skill 元数据改变旧 Session 的提示或挂载路径。

真正的内置注册表 Skill 若没有托管版本，需要定义具体的实现修订标识或转为托管版本；不得为了必填 version 编造无法读取的版本。首次盘点要区分 `pdf` 等托管 ID 与 `builtin_pdf` 等注册表 ID。

## 5. 写入与执行流程

### Agent 创建及编辑

1. UI 获取 Skill 元数据与版本列表，添加时把 `latest_version` 的具体值选入草稿。
2. 已绑定版本有新版时显示“当前绑定 X，最新版本 Y”，提供主动选择入口；不自动切换。
3. 保存提交具体版本；服务端检查租户访问、版本存在、必要 manifest/文件可读。
4. 校验成功后沿用既有变更检测与版本快照写入。失败不写 Agent。
5. Builder、安装导入、模板、API、CLI 等入口均复用相同约束，不能只修 Console。

### Session 创建

1. UI 合并当前 Agent 与历史版本，默认选中当前的具体整数版本。
2. 提交 `agent: { id, version }`。API 省略 version 时，服务端一次性选取当时当前版本，响应返回实际版本。
3. 服务端读取指定版本，验证 Skill 固定引用，构造完整快照。
4. 在创建任何资源副作用与 sandbox 启动前完成验证。
5. Session 持久化和运行层初始化使用同一份快照；调度、内部创建、集成、评估及 ACP 路径遵循相同约束。

选择历史 Agent 版本可能改变 runtime_binding，创建表单中的环境、资源及 runtime 可用性必须以所选版本的配置计算，不能使用当前 Agent 的配置。

### Session 执行与展示

- Node、CF、ACP 只读取快照中的具体 Skill 版本，不再进行运行时 latest 解析。
- 缺少绑定版本或包内容时返回可诊断错误，不能静默换成最新版本或假装 Skill 加载成功。
- 平台管理的 Skill 包首次重新规范化时清理自身管理的残留文件；不得清理用户工作目录。
- 对新 Session，缺少主 Agent 快照是数据错误；不要回退到当前 Agent。历史兼容单独处理。
- Session API 增加安全的执行配置摘要（harness、harness_config、Skill 版本等），不返回含 MCP token 等凭据的完整原始快照。
- 前端 harness 与布局依据该摘要。当前 Agent 查询只用于比较最新版本，不能决定执行配置展示。

## 6. 易用性设计

### Agent 编辑

每个 Skill 行展示名称、当前版本、版本选择器；最新版本加“最新”标记，但选项值是具体版本 ID。

有新版时采用普通信息样式：

> 当前绑定 S-v2，最新版本为 S-v4。〔改用 S-v4〕

操作仅修改草稿。版本比较入口可在已有内容比较能力可复用时提供，不作为第一阶段交付前置。保持旧版本是有效选择，不用警告色，不阻止保存。

### Session 创建及详情

- 创建页提供 Agent 版本选择器，显示版本号及发布时间，默认选中当前具体版本；展示所选版本的 Skill 绑定摘要。
- 详情页显示“Agent A · v2”；可访问的当前版本高于绑定版本时显示“有新版本 v3”。
- 用户主动打开版本信息后可点击“使用 v3 创建新会话”，进入创建表单，确认环境和资源后正常创建。
- 不复制当前对话历史，不自动提交初始任务，不升级当前 Session，不弹窗或通知。
- 无访问权限、Agent 被删除、内部平台 Session 没有对应 Agent 记录时隐藏更新提示；快照版本仍可展示。
- 读取最新版本复用查询缓存，在页面加载/重新聚焦时刷新；不增加后台持续轮询。

## 7. 历史数据兼容与发布

历史数据中存在 latest、空版本以及缺少 agent_snapshot 的 Session。当前系统没有保证记录创建时解析结果；已有 Session 的文件还可能被后续任务覆盖。不能声称可完整恢复历史执行状态。

推荐先实现只读盘点工具，按租户输出：

- 当前 Agent、历史 Agent 快照、Session 快照中的未固定引用；
- 缺失 Skill、缺失版本、缺失快照；
- 可用的已挂载文件摘要、事件、manifest 等恢复证据；
- 精确匹配、候选多版本、无法判定三类结果；不得输出凭据。

迁移优先使用可靠记录或唯一内容匹配；时间戳只能提供候选，不能证明当时实际版本。Agent 历史版本不得原地重写。当前 Agent 的转换通过正常更新产生新版本。

无法确认版本的数据需要明确迁移策略，不能静默把迁移当日最新版本称为创建时版本。建议备选方案：冻结切换时可确认的有效版本，标记为“迁移时固定，历史版本未知”，保留原值及依据。此方案会影响历史数据语义，需在盘点后单独确认，再执行；本计划不授权执行数据迁移。

如果历史 Agent 配置本身仍含浮动引用，可使用一次性生成、不可变的兼容锁定记录（Agent ID + Agent version + Skill ID）支持历史版本创建；该记录只用于旧数据，不能成为新的 latest 策略。所选历史版本的快照需明确标记兼容来源。是否需要这类记录及具体存储位置，由盘点数量决定。

旧 Session 的冻结结果单独记录，不能用当前 Agent 的配置覆盖。已有具体绑定的 Session 不改动。旧 Session 缺少快照时，只有能可靠恢复的才进入自动迁移；其它记录纳入人工处置清单。

迁移需有 dry-run、批次、幂等键、原值备份和失败报告；版本引用记录与迁移结果先固化，再启用严格执行读取。切换期间暂停版本删除或提供等效保留保护。不得先停止 latest 解析，再让全部旧 Session 运行失败。

回滚保留已固定结果；回滚应用代码不得把固定绑定重新改成浮动引用。

## 8. 内容保留、失败及一致性

- 被当前 Agent、历史 Agent version 或 Session 引用的 Skill 版本必须保留。CF 单版本删除和两端整个 Skill 删除都应拒绝删除仍被引用的执行内容，建议返回 409 与安全的引用摘要。
- 第一阶段可按租户执行完备引用检查；数据量不适合扫描时建立可回填的引用索引。检查必须覆盖全部分页及 Session 历史，避免只检查当前 Agent。
- 校验、创建与删除存在并发窗口：只做先查询后删除不够。删除保护需与新引用写入协调，存储无法跨 KV/SQL 原子提交时，使用保留标记/写入协议或禁用物理删除直到引用索引一致。
- Skill version ID 不能重复覆盖；写入新版本应防止冲突，保持 manifest 与文件不可变。
- 查询不存在的 Agent version/Skill version，按现有错误约定返回明确错误；租户越权按既有隐藏资源策略处理。
- Metadata 与文件解析共用同一具体版本，避免两次读取 latest 导致提示与内容混用。

## 9. 固定保证的范围

本次保证主 Agent 配置字段和托管 Skill 内容的版本绑定。它不等价于完整运行环境可复现：同一 MCP 地址的服务内容、Model Card、凭据、客户端 renderer 实现及 harness 程序部署仍可能变化。

被调用的其它 Agent 当前按 ID 动态查询，不能宣传“整个委派链都被 Session 固定”。这一点需要单独设计委派版本锁定；第一阶段不静默改变委派语义。若产品要求覆盖所有委派配置，应追加该阶段再扩大承诺。

本地 ACP 自带或用户本地文件系统中的 Skill 不属于 OMA 托管版本选择范围；托管 bundle 必须遵循固定版本。

## 10. 实施顺序与交付

| 阶段 | 交付 | 完成条件 |
|---|---|---|
| P0：盘点与接口收敛 | 只读历史数据盘点；枚举所有 Agent/Session 写入入口；确定内置 Skill 分类、删除及迁移方案 | 清楚哪些数据可恢复、哪些不可判定；旧数据切换策略明确 |
| P1：固定绑定写入 | 共享绑定模块、Node/CF 目录适配器、Agent 写入校验、版本元数据、引用内容保护 | 新保存配置没有 latest/空版本；旧客户端默认值一次性转具体版本；所有入口一致 |
| P2：快照与执行 | Session 版本选择后端统一、快照完整性校验、只按具体版本加载、安全展示摘要 | Node/CF/ACP、调度及内部创建均遵循固定语义；部署前旧数据兼容就绪 |
| P3：界面 | Skill 版本选择及更新提示、Session Agent 版本选择、详情被动新版标记与创建入口 | 修改仅在保存/新建时生效；展示依据所选版本及快照 |
| P4：验证与切换 | 迁移 dry-run 与执行报告、必要回归测试、文档更新、分阶段启用 | 矩阵用例通过，旧数据兼容与删除保护验证通过，恢复路径使用相同快照 |

P1/P2 严格行为上线依赖迁移策略与旧数据兼容完成；可先交付 UI 和写入规范，不能留下未固定快照与严格读取不兼容的部署组合。

相关文档需更新 Agent 配置、Skill 与 Session 使用说明及 AGENTS.md 的版本语义。如果修改 `packages/sdk` 或 `packages/cli`，按仓库规则加入 changeset；纯内部与 Console 改动不需要。

## 11. 验证计划

测试通过行为接口验证，不镜像内部实现：

1. 完整覆盖第 2 节矩阵，特别是发布 S-v4 后旧/新 Session 选择 A-v1/A-v2 均不变化。
2. Agent 保存具体版本、旧输入转换、不相关编辑不升级、无变化保存不增版本；缺失/越权版本不能写入。
3. 提交显式 Agent version 时，兼容开关开/关均遵循所选版本；省略时固定请求处理时的当前版本。
4. 发布新版发生在选择与提交之间，不改变 UI 已明确选择的具体版本。
5. Session 多轮、进程/DO 恢复、sandbox 重建、ACP bundle 始终使用同一快照及文件摘要。
6. 修改 model、system、harness、工具、MCP 配置、renderer 允许列表，对旧 Session 执行及展示均无影响。
7. 编辑更新提示只修改草稿；被动新版标记无弹窗；新建入口预选具体版本并正常走创建表单。
8. 历史数据精确恢复、未知历史标记、幂等重跑、缺失内容、回滚；不能悄悄解析当前最新版本。
9. 正在被引用的 Skill/版本不能物理删除；验证引用写入与删除竞争及完整分页。
10. Session 摘要不泄露凭据；无法读取当前 Agent 时仍显示 Session 快照信息。

采用项目现有 vitest/Console 测试及必要集成用例，不新增与版本规则无关的测试。首次实现完成后运行适当的包测试、Console 测试及受影响类型检查。

## 12. 实施前的阶段安排

先执行 P0 的代码入口清单与只读数据盘点，再落地 P1。迁移方案需要基于实际数据确认；设计阶段不发布、不操作现有 Agent/Session 数据。后续已授权实施的结果记录于第 13 节。


## 13. 本次实施与复核结果

- 新 Agent 保存路径使用共享 Skill 绑定模块，旧输入默认值在发布时一次性转换成具体版本；无关编辑不能自动升级已固定 Skill。
- 新 Session 创建前验证完整快照及固定 Skill，历史 Agent version 的选择不再依赖兼容格式开关；Node/CF 的托管写入入口在存储模块执行相同验证。
- 当前仍含 latest/空版本的历史 Agent 不允许直接创建新 Session，需要显式发布固定绑定的新 Agent version，或先完成经过盘点的历史兼容迁移。未实现自动猜测历史版本的锁定表。
- 已有 legacy Session 保留旧兼容读取路径；这不代表历史版本已被恢复或固定。生产环境达到全量固定保证仍依赖数据盘点与迁移，本次没有执行生产迁移。
- 托管新版本 manifest 保存不可变的名称、标题、描述；旧 manifest 从该版本 SKILL.md 提取元数据，避免使用当前可变元数据。
- 内置文档 Skill 使用明确的内置修订版 1，并将新选择规范为 builtin_* ID；实际指令修改需新增修订版并保留旧实现，不能复用版号覆盖。
- 新 Skill 版本 ID 带唯一后缀，防止同毫秒发布覆盖。已固定的包生成永久保留标记，删除请求返回 409。未标记包采用逻辑删除且保留执行内容，消除删除/绑定竞争导致的字节丢失；失败发布也可能保守地保留包。物理回收不在本次范围。
- Console 加入 Custom Skill 具体版本选择和更新提示（控件紧跟各自已选 Skill）、Session Agent 版本选择、被动新版标记及预选新版的新建入口。built-in Skill 不提供可选版本，也不在 Agent 编辑器展示版本。Session 的 harness 展示从快照读取，生产版本准入权限仍留作独立工作。
- 只读盘点工具：`node scripts/audit-agent-skill-versions.mjs <readonly-export.json>`。输入含 agents、agent_versions、sessions 三个数组；支持 JSON 字符串快照。输出只包含 ID、版本及问题类别，不输出提示或凭据。工具不写任何数据。
- 新 Session 不接受缺失快照或缺失具体 Skill 内容。已有 legacy Session 的兼容例外应在迁移完成后移除。

### 验证记录

- Node 相关回归 24 个用例通过；Cloudflare store、Skill runtime 与 Skill API 回归 99 个用例通过。
- Console 相关回归 48 个通过、3 个失败；3 个失败已通过加载修改前源码复现。新增版本选择和被动版本标记用例全部通过。
- 根项目、Node、Console 类型检查均存在原有诊断；逐条与修改前源码对比，本次没有新增诊断。根项目为修改前后各 71 条；Node 各 3 条；Console 从 4 条降为 3 条。
- `git diff --check` 通过。只读盘点工具用包含敏感字段的内联样本验证，不输出敏感内容，不修改输入。
- 没有执行生产部署、生产数据盘点或历史数据迁移；未将仍使用兼容路径的历史 Session 宣称为已固定。
