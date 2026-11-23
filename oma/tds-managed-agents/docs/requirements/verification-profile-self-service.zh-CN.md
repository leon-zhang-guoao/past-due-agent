# 部署验证 Profile 自服务配置设计

状态：2026-10-19 设计与实施计划草案；尚未实现。本设计解决“当前无需提供首个项目细节，项目方可在触发前自行配置”的要求。它属于部署验证场景的 setup 面，不增加 Operator MCP 专用工具。通用 Operator MCP 仍只负责与 Agent/Session 协作。

## 自服务边界

OMA 先提供**通用的 Profile schema、草稿校验、版本发布和运行时解析**。项目维护者在首次验证前，使用 Console/API；若 Builder MCP 扩展到场景配置，也可从 Builder 调用同一 setup service。现有 Builder MCP 的 Agent Package 草稿/发布能力不能直接视为已具备 Verification Profile CRUD；需要新增场景资源或受控配置服务。Profile 不放进每次 Operator 消息里由 coding agent 即兴生成。

项目方按权限配置：仓库与 TEST 目标引用、部署身份观察规则、测试来源及版本、检查项/验收断言、fixture/cleanup、超时与预算、凭据引用。平台管理员预先批准网络目标、Environment、凭据与资源上限；项目方只能选择已授权的引用，不能通过自服务配置获得任意内网访问或读取密钥。项目维护者可以起草和更新自己的 Profile；发布需要具备相应项目/目标权限并经过配置 review。运行者只选择已发布且可使用的 revision。

## 生命周期

```text
draft → validate → review → publish immutable revision → active
          ↖ 修订草稿         └→ superseded/archived（旧 revision 保留供审计）
```

- **draft**：允许项目维护者反复编辑，尚不能触发验证；`profile_key` 稳定，revision 单调增加。
- **validate**：校验 schema、引用存在与权限、TEST 目标 allowlist、测试来源固定版本、必需 check 非空且 ID 唯一、凭据引用、执行上限、fixture 清理规则及部署观察规则；返回字段级错误。可选受控 connectivity/preflight 不自动扩大权限，也不能替代业务验收。
- **review**：检查验收项是否真正对应 intent、失败时能产生红灯信号、数据准备与清理安全、是否会泄露敏感信息、目标与脚本供应链是否可信。记录 reviewer、revision digest 和结论。单人项目也需要留可审计的自检记录；高风险项目可配置第二人审核。
- **publish**：服务端重新校验 draft hash、权限与 review revision，一次性冻结 Profile revision；后续修改产生新 revision，不改变在途 run。可显式设置当前 active revision，旧 run 始终指回其原 revision。

这一流程在首次使用某项目时完成一次；以后只有配置变化才重走发布。Developer 每次部署只提供该次的动态 deployment receipt，并选择获授权的 `profile_key@revision` 或其 active revision；OMA 在受理时解析成具体 revision 并冻结到 run，不能在执行中追随 `latest`。

## 配置与每次运行数据分离

| 发布前 Profile 存储 | 每次部署/触发才提供 |
|---|---|
| `project_ref`、获授权的 `repo_ref`、`target_ref` 与其受控地址解析 | 当前部署的完整 commit SHA、`deployment_id`、时间 |
| 目标身份观察方式：版本端点/部署清单、字段映射、允许的误差 | 目标实际观察值、制品 digest、配置 revision |
| 固定测试代码 `repo_ref + immutable revision + entrypoint` 或版本化声明式检查定义 | 本次 correlation ID、测试数据实例、实际响应和退出码 |
| 必需 check ID、断言、时限、fixture/cleanup、意图 revision | 本次 check 状态、证据、结论与修复任务 |
| 已授权的 `oma-verification` Environment、网络和凭据引用、预算 | Session/message/run 身份与当前操作者 |

Profile 内不得保存明文凭据、任意新目标 URL 或可被触发消息覆盖的 shell 命令。若部署脚本的本机路径仅供 Cursor 执行，OMA 无需存储该路径；Profile 只约定 receipt 格式和目标核对规则。团队可以在仓库内保存部署脚本/Profile 源清单，但 OMA 发布时仍需解析、校验和冻结服务端 revision，不能把 Git 文件本身当已授权发布。

## 触发前检查和错误语义

验证 Agent 接受 `deployment-verification-request:1` 前，场景服务检查：Profile 已发布且调用者可用；项目、仓库和目标绑定匹配；Environment ready；测试来源 revision 可解析；必需检查齐全；动态 receipt 与当前目标观察一致；本次请求及业务去重键有效。缺少项目配置时返回 `profile_not_published` / `profile_invalid` 等可操作错误或 `not_started`，而不是创建一个看似运行的成功 run。部署已改变、目标无法确认或证据缺失时按契约返回 `superseded`/`inconclusive`，不能给出 `passed`。

## 实施计划与 review

1. **设计：** 冻结 Profile schema、权限矩阵、版本状态和 trigger preflight；与部署验证 v1 契约保持同名字段。
2. **计划：** 在 `apps/main-node` 增加场景 Profile 存储/service 和 Console/API 配置入口；Builder MCP 扩展是可选 adapter，前提是共用同一 service；Operator 仅消费已发布引用。先实现 REST API 所需测试定义，UI/NiFi 通过后续版本扩展 step 类型。
3. **Review：** 重点审查发布权限、任意目标/命令注入、配置变更后的 run 冻结、目标观察是否能独立证明已部署版本、凭据与测试数据治理。对接 Operator session 只 review 通用结果关联，不让 Operator 接管配置。
4. **执行与验收：** 先用受控样例 Profile 验证 draft→invalid→修订→review→publish→只读解析，以及旧 revision/in-flight run 保持不变；然后项目团队自行填入真实 repo、TEST 目标、脚本和一条验收项并做端到端验证。没有真实项目值也能交付和 review 通用配置能力；没有已发布真实 Profile 时不得声称项目闭环完成。

**本轮 review 结论：** 把“请用户现在给出项目细节”从架构前置条件移除；将其改为项目首次触发前的自服务配置与发布条件。保留安全门禁：项目自服务不能自授网络/密钥/任意执行权限，运行时不得接受未发布配置。实现仍须按本文的设计→计划→review→执行顺序推进。
