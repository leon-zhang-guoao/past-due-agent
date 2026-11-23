# DNS Profile、秘密安全传递、产物回收：风险与影响面评估

范围：审查 [DNS 主计划](dns-profile-design-and-implementation-plan.zh-CN.md) 与 [秘密/产物补充](sandbox-secret-and-artifact-implementation-plan.zh-CN.md)，对照 main-node、execution-plane 和 OpenSandbox adapter。状态：静态设计评估，未在 VM 验证、未改变 runtime；下述为实施门槛和建议，不代表测试已通过。其他项目工作区变更不在本次审查范围。

## 1. 结论与风险分级

三项方向合理，适合独立实施、分别试点。当前规划仍有尚未收敛的安全和协议决策，不能仅按现有批次描述直接进入生产。风险级别是控制尚未实现时的设计/变更风险，不是事故发生概率或已发现线上利用。

| 功能 | 安全风险 | 运行/兼容风险 | 数据与改动范围 | 判断 |
|---|---|---|---|---|
| DNS Profile | 中；管理员改变解析链可能改变内网可达性 | 中；绑定、fingerprint、probe 和撤销会影响 Session 启动 | 目录/权限/三张表、Environment/Session snapshot、work 和 worker、UI | 可先实现，默认不配置可控制旧路径影响；必须完成部署资格验证 |
| 秘密安全传递 | 高；新增读取秘密的接口，错误授权可跨 Session 获取秘密 | 高；每次 exec、重试/取消、混合版本 worker 都受影响 | secret store、引用/租约授权、命令协议、provider 请求日志、历史队列/日志 | 修复价值最高，但先锁定安全注入机制和按操作授权 |
| 产物回收 | 高；从不可信 sandbox 接收文件，跨租户/路径/下载风险 | 高；文件传输、队列容量、idle/delete 与多副本存储 | work/result、输出存储/manifest、Session 生命周期、下载权限和 UI | 工程影响最广，先收敛传输与生命周期，再实现自动触发 |

共同 seam 是 worker 契约和 work claim，而不是新的网络策略引擎。错误升级/领取会同时影响三项，建议共用有版本的 requirement/能力匹配与测试，功能数据仍分别建模。

## 2. DNS Profile

### D1：Profile 声明与实际解析链不一致（高影响）

manifest/hash 匹配以及 FQDN 成功，不能证明用了批准 resolver，也不能证明企业名没有发到公共 DNS。企业 split DNS 还可能只对部分域正确。

影响：选用该 Provider Deployment 的环境和 Session；一处部署级 resolver 修改可能影响同宿主机/daemon 的全部 sandbox，远大于单个 Profile 行。

措施：保持 matched 与 probe_passed 分离；独立记录 admin_attested provenance。P0 用实际运行版本、受控 DNS fixture/抓包核对 upstream、企业 NXDOMAIN/outage 和 public fallback；不得用普通 Session 命令成功代替部署资格证据。

### D2：fingerprint 升级与混合 worker 阻塞（高影响）

[worker registry](../../apps/main-node/src/lib/environment-worker-registry.ts) 锁定 Environment runtime fingerprint。新增声明、版本变化、旧 worker 再注册和 claim 会形成竞态；worker 自检发生在领取后，不能单独防旧 worker 执行。

措施：稳定声明与时变观测分开；server 在租约提交前原子匹配 work requirement，worker 再校验。增加 server新/旧 + worker新/旧组合测试，升级 Profile 必须 drain 或独立部署蓝绿；不放宽已有 fingerprint 不变量。未绑定 DNS 的 Session 必须回归不受影响。

当前 additive capability 白名单仅包括工作目录、skills 目录和 outputs mode/path，DNS 字段不在其中。首次新增 DNS 声明也可能被拒绝，须单独设计受控 schema 升级；不能假设所有新增字段都被现有 registry 自动接受。drain 必须覆盖同 Provider Deployment 的全部 Environment/work/lease，而不只是本次修改的一个 Environment。

### D3：探针造成可用性下降（中影响）

每次 create/attach 最多增加计划中的 20 秒探针预算；它不是预计平均延迟。健康检查域名若被现有 provider policy 拒绝，会把策略拒绝误判成 DNS 故障。

措施：P0 选现有策略允许、无业务副作用的域名；不自动放宽规则。总 deadline 包含重试，超时需终止实际进程；区分 unavailable、policy_denied、wrong_answer。记录新建/attach p95 和探针耗时，预算以实测确定。

### D4：固定 revision 不等于实际 DNS 永不改变（中影响）

provider 部署配置仍可在 OMA 外修改。旧 Session 固定引用无法阻止运维修改其真实解析链；revocation 也无法原子断开已经存在的连接。

措施：明确此物理限制，绑定变更必须执行部署操作流程和审计，失配拒绝新 acquisition。Emergency revoke 不依赖完成产物回收才能生效；参见 X2。无需因此提前实现通用健康巡检。

## 3. 秘密安全传递

### S1：秘密读取接口成为扩大权限入口（发布阻断）

环境 key 作用域覆盖执行队列，不能本身成为读取任意 Session/env_secret 的权限。只验证 work_id 或客户端提供的 secret refs 仍可能允许越权、旧租约重放。

措施：从服务端固定 operation 引用集合得出授权，不接受 worker 自由指定资源集合；校验 tenant/environment/session、work type=exec、active lease owner/epoch、有效期、sandbox ID/generation 与 resource 当前授权。固定 operation purpose，不为 list/download/artifact 工作返回秘密。禁止响应缓存/正文日志；包括反向代理、APM、provider 请求日志的测试。恶意 worker 已是可信执行域风险，本功能只缩小其可访问范围，不宣称保护已被完全攻陷的执行宿主机。

### S2：临时 payload/helper 是未经验证的安全路径（发布阻断）

当前 [OpenSandbox adapter](../../apps/sandbox-worker/src/opensandbox-session-runner.ts) 只传 command/cwd/timeout；创建目录 mode=755 不等于敏感 staging 安全。先写秘密再 chmod 存在窗口；helper 若在 agent 可写工作区，可被替换；文件还可能被 output/backup 收集。

官方当前 [execd spec](https://github.com/opensandbox-group/OpenSandbox/blob/main/specs/execd-api.yaml) 的 /command 定义原生 envs；它说明可调查的优先机制，不证明当前固定 SDK/server 组合已支持或 provider 不记录 request body。

建议：S0 优先锁定并验证 **原生进程环境注入**，避免增加秘密文件机制。如必须 helper，需原子创建私有目录/0600文件、受保护不可修改 helper、明确所有者/进程身份，并把秘密 staging 放到产物根与工作区备份之外；不得以事后 chmod 或 best-effort unlink 作为安全证明。不满足则不启用，不恢复 export 明文。

### S3：轮换/重试的值语义未定（高影响）

计划提出按当前引用重新取值，但同一 operation 重试时如果读到轮换后的值，会改变执行输入，增加重复副作用和审计难度。新 Session snapshot 与可变 env resource 也需要不同语义。

建议定稿：每个新 operation 在授权后绑定具体 secret value version；同 operation retry 保持该版本，同时重新检查撤销/授权，已撤销则拒绝，不悄悄改用新值。后续新 operation 可采用新版本。原 secret store 若无 version，须扩展专用加密版本/短期 envelope 机制，不能退回 command snapshot。回滚不允许重新启用明文运输。

### S4：历史明文与“永不泄露”承诺（高影响）

新通道不会清理已有 work metadata、日志和备份。程序本身也可以输出环境值，这是 env_secret 的使用语义，不是 Vault 代理。

措施：先以无真实秘密 canary 验证新路径；历史扫描仅出 ID/数量；生产清理单独分批并保留合法审计信息。可能需要管理员轮换，但不能把源码路径推断成已发生外部泄露。历史清理工具不能在终端/审计日志再次打印值。

## 4. 产物回收

### A1：目录安全、竞态与读取一致性（发布阻断）

字串路径规范化、lstat 后再下载不足以防文件/父目录被替换；hardlink 也可能把敏感文件引入输出根。分块期间文件被修改可能得到从未真实存在过的混合内容。完整 hash 只能验证收到的数据，不自动证明来自同一稳定源文件。

措施：A0 验证 provider 的安全文件句柄/等效冻结副本机制，逐级不跟随链接并限定根，处理 hardlink 和类型，读取稳定对象；worker 使用的 helper 若位于 guest 可修改区，不能作为可信校验者。对并发追加/替换做攻击测试，不能仅缩短 check/read 间隔。这是 [CWE-367](https://cwe.mitre.org/data/definitions/367.html) 与 [CWE-22](https://cwe.mitre.org/data/definitions/22.html) 对应的设计风险，未证实当前平台存在可利用攻击。

上游 [execd 文件下载契约](https://github.com/opensandbox-group/OpenSandbox/blob/main/specs/execd-api.yaml) 支持 Range，但 Range 不等于安全路径打开、版本固定或稳定句柄。不得以支持 HTTP 分块证明 A0 条件满足。

### A2：任务数据库承担文件数据，放大容量与延迟（高影响）

当前 [operation result store](../../apps/main-node/src/lib/sandbox-operation-store.ts) 持久化 result_text。若每块作为普通结果写入，256MiB 产物经 base64 至少约 341MiB，不含 JSON、任务行、WAL、复制和备份。大量读取任务可能挤占 exec；单次大小上限也不限制历史累计和并发。

建议：control plane DB 只记录 manifest/进度/hash，字节进入已有对象存储或短寿命受控 staging 通道。若 MVP 用 SQL 暂存块，须限定并发、租户日/会话累计、临时 retention、成功消费后清理、队列公平性并实测 DB 吞吐；不能把它视为长期架构。对象存储 GC 不能删除被 live collection 引用的对象。

### A3：现有下载接口与新版本/嵌套语义不匹配（高影响）

[outputs adapter](../../apps/main-node/src/lib/node-outputs-adapter.ts) 当前按 filename 读取，[outputs routes](../../packages/http-routes/src/sessions/index.ts) 拒绝路径分隔符；新设计要求 relative_path、多版本且不覆盖。仅新增 manifest 并不足以让旧 route 支持这些语义。

实施前选择明确接口：推荐用 opaque artifact ID 关联 session/generation/version，展示名与存储键分开；旧 flat filename route 保持兼容，只解析确定的默认版本，不接受 arbitrary path。下载、删除、版本列表均执行 Session 权限；安全 Content-Disposition、独立/下载式预览、未知 MIME 不执行。多副本须共用可访问的输出存储。

### A4：收集时机、长期进程与保留（高影响）

turn 完成不等于后台进程已停止写文件；自动回收还可能把误放在输出根的秘密带入长期平台存储。Session delete 后迟到上传/结果可能重新创建已经删除的数据。

措施：明确产物根为交付区域，秘密 staging 绝不能位于其中；引入 collection/version 与 deleted tombstone，提交前再次检查 Session状态和授权，迟到结果拒绝并清理。首次回收可先用户显式/正常 turn completion，自动销毁前触发需完成 X2；partial 不暴露半文件，retention 包含 manifest、暂存、历史版本、数据库块和对象。

## 5. 跨功能与影响面

### X1：共享 work 协议升级（高影响）

三项都改变 work requirements、worker 声明/领取与结果。可选 TS 字段不保证旧 server/parser/worker 理解，特别秘密值不能为旧 worker 而降级回明文。

影响文件族：api-types/SDK generated types，Environment/session 启动入口，main-node registry/remote provider/worker routes/SQL store，execution-plane enqueue/parser/poll，sandbox-worker runner/capabilities，Console。不要求 Cloudflare parity，不修改网络强制执行引擎、直接 MCP 或 Vault 业务语义；secret refs 修复共享 remote 路径时必须明确未支持 provider 的行为。

措施：一个版本化兼容矩阵和 requirement matcher、双重 server claim/worker assert、结果合同校验；server先升级再worker。分别按 Environment/profile、secret capability、artifact capability 启用，不能用单个全局开关一次切换所有 Session。退回无新功能旧路径不得撤销必要安全控制。

新秘密返回和 chunk/result 提交要增加当前 owner/epoch 验证。现有 [result route](../../apps/main-node/src/routes/environment-work.ts) 回调只带 tenant/environment/work/session 与结果，不携带 worker/epoch；不能直接复制它作为秘密获取或 artifact 发布的完整授权合同。平台应从已授权 work 推导 Session/generation，而非相信客户端 body 中的 session_id；过期 owner 的迟到结果不能覆盖已提交的新版本。

### X2：回收与 revoke/stop/delete 顺序冲突（发布阻断）

DNS 设计禁止 revoked Profile 后的新 read/exec；产物设计要求删除前读文件。现有 [stopSession](../../apps/main-node/src/lib/sql-environment-work-repo.ts) 会停止除 sandbox.destroy 外的所有 active operation。若先停 Session 再入队普通 read，回收无法完成；若等回收无限成功再销毁，安全终止被阻塞。

建议定义独立 collection/cleanup 状态及授权：正常终止在原 generation 的有限窗口先收集、持有 owner fence/heartbeat，之后销毁；force/security stop 立即停止并销毁，可标记 not_collected。紧急 revoke 默认不自动豁免，只有显式批准的、只读、指定 artifact 根、短时 cleanup capability 可另行收集。cleanup 不依赖取已撤销秘密，不运行用户 shell，不借 collection 恢复任意读取权限。

需要测试新/旧 owner、租约过期、删除开始后迟到 chunk、DNS revoke、secret revoke、storage outage 全组合。清理必须有 deadline、幂等和残留重试，不与 Model tool callback 相互等待。

## 6. 实施前必须关闭的事项

| 门槛 | 主负责人角色 | 最小证据 |
|---|---|---|
| S0 原生安全 env 注入与秘密读取授权 | 平台 + provider adapter | 固定版本 API与日志行为、无真实秘密 canary、旧租约/跨Session拒绝 |
| secret version/轮换和恢复语义 | 平台 | 同操作重试/新操作轮换/撤销的确定性测试 |
| A0 安全文件读取与稳定分块 | adapter + provider 运维 | 真实 sandbox 的 link/race/修改/取消测试，不仅 API mock |
| 输出存储与下载版本契约 | 平台 | 单/多副本、预算/retention、opaque ID与旧route回归 |
| 有界收集/销毁状态机 | 平台 | 正常/强制删除、撤销、租约丢失的无死锁和不复活数据测试 |
| 新旧 worker requirement claim | 平台 + worker | server/worker四组合、并发领取及结果校验 |
| DNS 部署资格及升级 | 运维 + adapter | upstream/outage证据、runtime真实路径、fingerprint/drain验证 |

风险关闭后再更新原设计的对应决策，不以评估文档默认授权某个待选择的技术实现。

## 7. 建议交付次序与试点

1. 共用协议兼容设计与 S0；优先交付秘密修复，测试使用 canary，避免继续制造明文副本。
2. DNS 目录/授权和部署验证独立推进；仅在一个已资格验证 Environment 启用，旧无 binding Session 回归通过。
3. A0 固定后先完成单文件手动回收与下载契约；再加分块/版本和自动生命周期。不能以“可下载一个文件”提前声明 delete-safe。
4. 合并试点记录启动与每次exec p95、claim等待、DB/Blob增量、收集吞吐/峰值内存、删除完成时长和失败/残留率。容量默认数值仍是候选，需压测定稿。
5. 独立分批上线；不同功能的失败不隐式清除绑定、放宽策略、回退明文或伪造 complete。正常业务无新配置路径保留；秘密修复生效后禁回退不安全路径。

剩余风险主要是可信 provider/worker/宿主机被攻陷、进程主动泄密、沙箱瞬时丢失未收集文件和部署配置在 OMA 外变化。三项功能不解决这些全部威胁；对应运维及已登记 TBD 继续独立推进，不扩张本期到通用网络策略/健康/工作区恢复。
