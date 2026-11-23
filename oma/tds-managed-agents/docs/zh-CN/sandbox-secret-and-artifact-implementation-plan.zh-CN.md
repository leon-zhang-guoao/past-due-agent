# Isolated sandbox：秘密安全传递与产物回收实施补充

最新范围：完整秘密引用运输和产物回收延后到 [TBD](../TBD.md)。当前已实现代码层面的 [work 命令存储加密小修复](work-command-storage-encryption.zh-CN.md)，保留现有 env var/worker 行为；文本产物以 agent 读取并返回 Markdown 为主。下列完整设计保留待后续需求触发，不代表当前排期。

状态：详细设计与实施规划，未实现 runtime。本文件与 [DNS 主计划](dns-profile-design-and-implementation-plan.zh-CN.md) 合并为近期交付范围。main-node/on-premise 优先，首期 remote adapter 以 OpenSandbox 为验收目标；共享契约保持可扩展，但不承诺所有 provider 首发支持。

实施前审查见 [风险与影响面评估](dns-secret-artifact-risk-assessment.zh-CN.md)：必须先收敛原生秘密注入、operation value version、稳定文件读取、输出存储/版本契约和有界收集/销毁状态机，不能仅按本计划的概括性步骤直接上线。

## 1. 范围与独立交付

近期三条交付线：DNS Profile、秘密安全传递、产物回收。秘密问题修复独立优先，不等待 DNS P0。产物链依赖现有 Session 授权、租约与 provider 文件能力，不依赖统一网络策略、工作区恢复或 guest Vault 代理。

本期修改只解决 Session env/env_secret 运输，不改变 Vault “通过可信代理注入 token”的语义。MCP 的 OMA 直接调用保持已有链路。输出回收只交付用户选择的结果文件，不备份整个工作区、不恢复进程。

## 2. 秘密安全传递：问题与不变量

当前 [registry](../../apps/main-node/src/registry.ts) 从 secret store 读取值，[remote executor](../../apps/main-node/src/lib/remote-sandbox-provider.ts) 把值拼进 export command，[work service](../../packages/execution-plane/src/environment-work-service.ts) 持久化到 metadata。原始加密存储无法避免该副本。

目标不变量：

- 工作记录、command 正文、operation result 元数据、capability、常规日志不保存由平台注入的明文敏感值。
- 命令与 secret references 分开；引用作用域为 tenant/session/resource，执行授权进一步限定 work/lease epoch/worker/sandbox generation。
- env_secret 明确允许目标程序读取敏感值，不承诺恶意程序主动输出秘密时绝不外传；平台负责避免运输和诊断意外暴露，脱敏不是授权替代。
- 现有 NodeSessionSecretStore 继续保存加密值。普通 env 也走同一引用运输，不根据名字猜测敏感性。
- 旧 worker 不可领取需要秘密引用契约的 work；不能为兼容自动恢复 export 明文路径。

## 3. 秘密契约与执行路径

新增 work 可选字段 `env_binding_refs`，包含变量名和 Session resource ID，不包含值。远程 executor 保存引用，withEnv 不再拼接敏感值。保留非敏感平台固定变量的独立处理，禁止用户覆盖 OMA 内部授权变量。

main-node 增加受保护的“获取当前 operation 所需环境变量”worker endpoint。需要环境 key + 当前 work/lease 授权，校验 Session、sandbox ID/generation、资源仍绑定、权限与撤销状态；只返回该 operation 所需值。使用 TLS、no-store、禁正文访问日志；失效租约/撤销引用返回拒绝。环境 key 本身不能任意读取整个 Workspace secret store。

该响应不进入普通 work/result 持久化。若基础设施需要重试 envelope，只能用专门加密存储、短 TTL 和 operation scope，不能把明文写回 metadata。重试在当前授权下重新解析引用；不盲目重放旧值。

worker 在执行开始时取值并经 provider 支持的安全进程环境机制注入。资格验证先核对固定 SDK/server 的 env/stdin/文件权限能力；没有原生机制时，采用受审查 helper 和 session/operation 私有临时 payload 文件：通过文件通道写入、限制权限，helper 读取后以子进程 env 执行、清理，command 只包含 helper 路径和不敏感 ID。避免秘密进入 command 参数、shell export 或 provider command history；失败/取消也清理，worker 重启后按 session 生命周期清理遗留文件。

不假设 SDK 已支持 env/stdin；实施必须验证实际 API。若部署无法提供安全注入路径，则显式 unsupported，不能退回明文命令。临时敏感文件的实际访问控制由 provider/runtime 保障，OMA 限定位置、对象归属和生命周期。

公开 Session 资源摘要仍不返回秘密。审计只记录变量名/引用 ID、请求方、work 身份和注入结果，禁止值及可恢复值的摘要。

## 4. 历史明文记录与兼容

修复只防止新副本，不自动清除已存在的 work metadata、备份、日志。交付包含只统计 ID/数量、不输出值的评估工具与受控清理方案：识别已完成敏感 work，按 retention/审计要求清理或改存加密；运行中任务不能直接删 command。平台新路径切换后再处理历史，涉及凭据轮换由管理员按实际暴露范围决定。

新 server → 新 worker → 开启引用运输；敏感 work 缺能力必须拒绝。无环境变量的旧 Session 可继续原路径。启用后降级须先停止/清理待处理引用 work，不能自动把其转换成明文 command。

## 5. 产物回收：现有基础与输出目录

平台已有 [outputs 接口适配](../../apps/main-node/src/lib/node-outputs-adapter.ts)，external worker 当前声明 unsupported。实现复用 Session outputs list/read/download 与 Session 权限，不另造无授权的公共下载服务。

输出目录使用实际 runtime 的可信上报 `session_outputs_path`，并核对实际 sandbox_work_dir 和 provider 路径解析；不固定 `/sandbox` 或 `/workspace`。可以由管理员声明工作区内的专用相对输出目录，adapter 在 actual sandbox 中解析并确认后上报绝对路径。目录缺失/身份不符不得猜测或扫描整个文件系统。

runtime 能力为 `session_outputs_mode=synchronized`，仅在回收链验证后声明。它表示主动传输，不表示主机共享挂载。输出路径、Session/generation 是收集授权条件，不允许 sandbox stdout 自行指定平台 tenant/session 存储路径。

## 6. 产物协议、存储与生命周期

专用工作契约：列出授权输出目录文件、读取指定文件分块；枚举和读取均限定 Session/generation 与输出根。首期固定文件大小/总量/数量/单块预算，建议默认单文件 64MiB、总量 256MiB、最多 100 文件、块 1MiB，作为可调整部署配置，经负载测试后定稿。超过预算返回明确 partial/failed，不把截断内容当成功文件。

禁止绝对/越界相对路径、NUL、symlink、特殊文件及 root escape；读取使用 provider 可验证的文件对象/稳定内容，处理检查与读取之间替换竞态。没有安全读取能力的部署不得标 synchronized。嵌套路径与文件名规范化统一处理，普通下载路由不能被路径穿越；不将整个目录 tar 解包到平台宿主机。

worker 使用 provider 文件接口读取，不通过 stdout 输出无界 base64。二进制分块协议与常规 exec stdout 分离；最小实现可通过现有 operation transport 承载有上限的 chunk，后续再优化直接对象上传。每块和完整文件校验，平台独立计算 hash；暂存完成后原子发布到 outputs 存储，失败不能留下可下载的半文件。

幂等身份 `(tenant, session, generation, relative_path, content_hash)`；同名新内容保留 generation/collection revision 并明确展示，不静默覆盖用户已下载版本。添加输出 manifest/collection 记录，把内部文件 ID映射到现有下载 surface；适配 list/read 时保持 Session 权限及租户分离。根据现有 filesBlob 部署能力采用共享对象存储或已批准共享卷；多副本 main-node 不能把单机目录当全局可用输出。

触发点：完成一个 turn、正常 idle release、销毁前、用户显式“收集产物”（异步）。先收集再按正常删除流程销毁；收集失败标记状态、允许重试，不能显示“已交付”。用户强制终止/安全隔离优先，允许明确选择立即销毁并标记未收集，不能让回收无限阻塞终止。已丢失的 sandbox 无法补取文件；不因此宣称恢复功能已完成。

Session 删除清理平台 outputs、暂存和 manifest；平台 retention 记录与 provider 生命周期分开。用户可下载之前必须通过 Session read/resource access 检查，不能以持有输出文件名绕过授权。

## 7. 状态与 Console

秘密注入：supported/unsupported、成功/失败，展示引用和错误 code，不展示值。

产物收集：unsupported / pending / collecting / complete / partial / failed；报告 observed_at、generation、文件数/字节、失败项。只有完整文件可下载；partial 逐项显示。输出 MIME 仅用于展示，恶意 HTML/脚本按现有下载/预览隔离规则处理，不直接内联执行。

Session Files 面板增加生成产物状态、刷新/收集、失败重试，区分输入与输出。通用健康 dashboard、provider 主动巡检及网络策略状态不在本期。

## 8. 实施批次

| 批次 | 改动范围 | 完成门槛 |
|---|---|---|
| S0 秘密通道资格验证 | 固定版本 provider env/helper 机制、租约授权模型、历史记录评估 | 证明 canary 不进入 command/work/log，安全注入与清理可用 |
| S1 引用运输 | registry、secret store 授权读取、remote executor、execution-plane metadata/types/parser、worker endpoint/runner | 取消 export 明文；跨 tenant、失效租约、撤销与旧 worker 拒绝测试通过 |
| S2 迁移与试点 | feature compatibility、日志脱敏、历史敏感 work 清理工具/runbook | 新任务无额外明文，历史范围有记录；无 env 路径回归通过 |
| A0 输出契约 | runtime 实际路径、文件能力和大小预算、outputs 存储选型 | 单/多副本可用路径明确；安全文件读取验证通过 |
| A1 回收链 | 新 work types、worker 文件读取、chunk/manifest、main-node outputs adapter 和收集模块 | 二进制一致、幂等、部分失败、跨租户和路径攻击测试通过 |
| A2 生命周期/UI | registry turn/release/delete hooks、Session Files、收集/重试和 retention | 删除前回收、强制销毁语义、下载授权、残留清理验收通过 |
| 综合试点 | DNS P0–P5 + S2 + A2，各线独立通过后合并 | main-node + 真实 OpenSandbox Session 使用敏感 env、企业 DNS、生成/下载报告全过程验收 |

涉及公开 @openma/sdk/cli 类型或接口时按仓库要求添加相应 changeset；只改内部 packages 不发布。先 server 后 worker，旧 worker 领取能力 gate 必须覆盖 secret refs 和 artifact work。不得把能力字段新增等同于功能已交付。

## 9. 验收重点与明确延期

- 秘密：使用无真实凭据的 canary，检查队列表/command/日志不含值；程序读取 env 并仅返回布尔结果；取消、异常、重试、轮换、资源撤销和 worker 重启均验证。不要在测试报告打印 canary 或真实秘密。
- 产物：实际配置两个不同工作目录，验证均不依赖默认路径；小文本/PDF/PNG/二进制 hash 一致，大文件分块和预算；symlink、路径替换、重复收集、同名更新、sandbox 消失、删除与跨租户下载。
- 生命周期：强制终止优先，收集失败不能伪装成功；不宣称文件回收提供灾难恢复或进程快照。
- 验证先限定相关 main-node/execution-plane/worker/Console tests 与 typecheck，再做 Linux fixture；遵守观察、测量、诊断，尚无现场测量前不写“已通过”。

工作区可靠恢复、guest Vault 出站代理、通用能力/健康、结构化实时执行输出、Memory 增强、GitHub 输入、资源预算、网络策略回读和更多 DNS provider 全部进入 [项目 TBD](../TBD.md)。本期实现所必需的局部能力、错误与状态报告不构成这些通用模块的提前交付。
