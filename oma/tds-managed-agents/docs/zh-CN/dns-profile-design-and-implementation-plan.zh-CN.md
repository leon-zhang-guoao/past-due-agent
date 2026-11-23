# DNS Profile 详细设计与实施规划

## 本期范围更新

当前实现已改为 **组织统一、主用/备用、手动验证后确认 active**。配置、操作步骤及真实支持范围以 [企业 DNS 配置与使用](enterprise-dns-configuration.zh-CN.md) 为准。已接入 main-node、Console 和 OpenSandbox worker，尚未部署或进行真实 OpenSandbox 验收。Environment 自动继承组织配置，没有逐 Environment Profile 选择或多 Profile 调度。以下章节保留为历史完整方案，不是当前实现规格。

完整 Profile 目录、版本和多 provider 授权保留为后续设计，不直接按下列 P0–P5 实施。work 命令存储加密采用 [小范围修复](work-command-storage-encryption.zh-CN.md)，正式产物回收及完整秘密引用运输移入 [TBD](../TBD.md)。以上当前实现范围优先。

实施前风险审查见 [三项风险与影响面评估](dns-secret-artifact-risk-assessment.zh-CN.md)。其中资格验证、协议兼容、共享部署升级和生命周期冲突的待关闭项须在相关批次内收敛；风险建议尚不等于具体实现已定稿。

历史三项完整设计见 [秘密与产物实施补充](sandbox-secret-and-artifact-implementation-plan.zh-CN.md)。完整秘密运输与正式产物回收已延后；下列 P0–P5 属于历史完整 DNS 平台方案，不作为当前实现批次。

工作区可靠恢复、Sandbox 出站凭据注入、通用真实能力与健康状态，以及其余已识别缺口进入 [项目 TBD 清单](../TBD.md)，不是本期交付前置条件。DNS/秘密/产物所必需的能力匹配、错误报告、权限与租约检查仍包含在本期；不因此建设通用健康监测系统。

工作目录与输出目录均以实际 sandbox runtime 的可信上报和 provider 确认为准；`/sandbox`、`/workspace` 只是可能的配置，不是本期通用路径契约。

以下历史完整方案记录于 2026-10-13，未按此完整方案实施。当前组织级小方案的实现及部署状态见上方链接。

## 1. 决策与交付范围

- OMA 维护 DNS Profile 目录、版本、Environment 绑定与使用授权；企业管理员配置 Provider Deployment 的 resolver/条件转发；worker 验证绑定并从实际 sandbox 采集解析证据。
- 第一版是 **deployment binding**：选择、匹配和验证已经部署的 DNS；不承诺在创建请求中注入不同 resolver，不修改宿主机 `/etc/resolv.conf`、Docker daemon 或防火墙。
- DNS Profile 不依赖 OMA 完整网络策略集成上线。保留部署现有 provider policy 和网络控制；不为通过 DNS 测试新增 broad allow、不把 unrestricted 自动转换为 provider allow-all。
- 网络策略由 provider 管理员维护。第一版只展示 `externally_managed / unknown` 等诚实状态，不实现原生策略编辑器、通用 allowed_hosts 编译器、policy prover 或完整策略准入。
- 不包含 OpenShell adapter、Cloudflare、Quick Start、OpenSandbox Kubernetes/Fast Sandbox、逐 sandbox DNS、自动池调度、控制面 DNS 改写。这些不是首期验收前置条件。
- 首期只允许管理员配置的 FQDN 健康检查，不提供 search suffix 或 OMA 代管逐域转发配置。需要 split DNS 时由管理员在批准 forwarder 中配置。

## 2. 事实基础与约束

本地路径：

| 当前实现 | 对设计的约束 |
|---|---|
| [Environment 类型](../../packages/api-types/src/types.ts)、[Environment routes](../../apps/main-node/src/routes/environments.ts) | networking 无 DNS 字段；新增独立 config.dns，避免与访问策略混用 |
| [EnvironmentService](../../packages/environments-store/src/service.ts)、[Session routes](../../packages/http-routes/src/sessions/index.ts) | 已有 Environment snapshot；DNS 引用必须进入该 snapshot，所有启动入口共用解析逻辑 |
| [worker registry](../../apps/main-node/src/lib/environment-worker-registry.ts) | 绑定 provider/fingerprint，允许严格新增字段但不允许既有值改变；不能直接让 profile revision 漂移 |
| [worker capabilities](../../apps/sandbox-worker/src/capabilities.ts) | 当前规范化只保留字符串；声明采用字符串，时间变化的观测不加入 fingerprint |
| [execution-plane work](../../packages/execution-plane/src/types.ts)、[work encoding](../../packages/execution-plane/src/environment-work-service.ts) | work 存储通过 metadata 编解码；新契约同时修改 enqueue、parser、worker，不能只改 TS 类型 |
| [remote provider](../../apps/main-node/src/lib/remote-sandbox-provider.ts)、[OpenSandbox runner](../../apps/sandbox-worker/src/opensandbox-session-runner.ts) | create/attach/reuse 必须携带并核对 DNS binding；当前 create 只有基本参数 |
| [managed lease](../../apps/main-node/src/lib/sql-managed-sandbox-lease-store.ts) | handle metadata 可保存 binding 身份；观测单独持久化，不让失败 attach 覆盖健康旧 lease |
| [resource access](../../apps/main-node/src/lib/resource-access.ts) | Environment 管理权限是专门分支；新 routes 不能依赖未识别路径的默认放行 |

官方资料：Docker 默认 bridge 和 embedded DNS 的处理不同，配置副本不是企业 split DNS 服务的完整复制。[Docker DNS](https://docs.docker.com/engine/network/)

OpenSandbox sidecar 支持上游参数，但本次核对的 server 白名单不允许 create.env 的 `OPENSANDBOX_EGRESS_DNS_UPSTREAM`；首期不能把该字段作为已支持机制。[server constants](https://github.com/opensandbox-group/OpenSandbox/blob/main/server/opensandbox_server/services/constants.py)、[helpers](https://github.com/opensandbox-group/OpenSandbox/blob/main/server/opensandbox_server/services/helpers.py)

如现有部署启用 egress，应验证其可信上游；如未启用，由部署网络提供解析，OMA 不为实现 DNS 自动安装/卸载 sidecar。server/SDK/egress 版本和 digest 必须在部署资格验证中记录，main 的功能不能视为已部署功能。[server configuration](https://github.com/opensandbox-group/OpenSandbox/blob/main/server/configuration.md)

## 3. 领域模型与不变量

词汇定义见 [CONTEXT](../../CONTEXT.md)。DNS Profile 是批准的解析配置，DNS Profile Binding 是 Environment 的具体版本引用，Provider Deployment 是共享执行网络的安装，DNS Observation 是带时间和范围的证据。

不变量：

1. Profile 是 Workspace 范围，所有读取/引用/观测按 tenant_id 校验，不跨 Workspace 复用 ID。
2. 引用必须为 profile_id + revision；不保存 latest。新增 revision 不改变已有 Environment 或 Session。
3. 单个首期 Provider Deployment 在一个时刻只有一套部署 DNS 配置。多 worker 或多 image 不等于多套 DNS。
4. 未选择 Profile 的现有环境继续原有行为；明确选择但 provider 不支持、绑定不匹配、解析验证失败时拒绝 profiled acquisition，不能忽略需求。
5. Profile 不授权业务连接；健康检查不证明所有名字解析正确、实际 DNS upstream 身份或网络策略有效。
6. 身份匹配、行为验证、resolver provenance 分开记录；manifest hash 是声明的身份，不是内核执行证明。

## 4. Profile 与 Environment 契约

新增独立字段，旧 networking 原样保留：

```json
{
  "config": {
    "dns": {"profile_id": "dns_corp", "revision": 1}
  }
}
```

dns 省略：无显式要求；更新时显式 null：清除绑定。要求更新 routes 对整个 config 的替换语义保持一致，不能无意擦除 packages/networking。公开输出可以规范化为省略而非 null。

Profile revision 的建议结构（新接口，当前未实现）：

```json
{
  "id": "dns_corp",
  "revision": 1,
  "name": "Corporate DNS",
  "mode": "deployment_binding",
  "provider_binding": {
    "provider": "opensandbox",
    "deployment_id": "corp-docker-a",
    "runtime": "docker"
  },
  "resolution_spec": {
    "approved_upstreams": ["10.20.0.53", "10.20.0.54"],
    "failure_policy": "no_public_fallback",
    "checks": [{"fqdn": "dns-health.corp.example", "family": "ipv4", "expected_cidrs": ["10.20.0.0/16"]}]
  }
}
```

resolution_spec 描述管理员应已部署的配置和可验证要求，不是 OMA 自动下发 daemon DNS 的指令。只支持端口 53 的 literal IPv4 上游、最多 3 个；首期只支持 A/FQDN，checks 1–5 个，FQDN 去大小写规范化、拒绝 wildcard、短名、shell 字符和超长标签。拒绝 unspecified、loopback、link-local、multicast 和广播上游；RFC1918 可作为批准企业 resolver。不同 provider 的配置粒度以后显式扩展，不预造通用 socket、mount 或任意 env 字段。

expected_cidrs 必填且由管理员设置；CNAME 最终 A 地址必须全部落入批准集合，结果非空。CIDR 是探针预期，**不是网络 allow rule**。DNSSEC、SRV/TXT、AAAA、search domain、非 53 端口和用户自行指定任意探针留到后续。

## 5. 生命周期、权限与存储

首期不引入第六种通用用户资源类型。Profile 是 Workspace 管理的基础设施目录，通过专门权限检查管理，与现有 Environment 管理模式一致。

- 具有效 Workspace 身份可读取选择用摘要（id、name、revision、绑定 provider、status）；只有 human admin/owner 能查看 resolver 详情、创建版本、修改 Environment DNS binding、archive/revoke。
- API-key session 按其 Effective Principal 和现有 Session/Environment 规则运行，不能通过 creator 权限管理 DNS。绑定后 end user 不需要独立 Profile 权限。
- 非管理员不能通过 Environment 通用 config 更新绕过 DNS 管理权限；检查 create、PUT/POST、批量或内部启动入口。不能依赖 Resource Access 的 shadow 模式，DNS 管理 routes 自行强制此权限。
- auth-disabled 只用于现有明确的本地开发模式；生产部署必须开启认证，测试单独覆盖此模式。

建议 main-node 用现有 SqlClient，增加三张表，SQLite/Postgres dialect 保持一致：

| 表 | 关键字段 |
|---|---|
| dns_profiles | tenant_id/id 复合主键，name，current_revision，archived_at，created_by，时间 |
| dns_profile_revisions | tenant_id/profile_id/revision 复合主键，definition_json，definition_sha256，created_by，created_at，revoked_at |
| sandbox_dns_observations | tenant_id/session_id/sandbox_id/generation、profile_id/revision、binding_digest、result_json、status、observed_at |

版本 definition 不可变，显示名/状态是目录信息；revision 用单个事务加 CAS 分配，不能 count()+1。hash 对规范化的版本配置计算，不含显示名、时间和 revocation 标志；worker manifest 必须复用同一规范化算法/版本。观察日志不存凭据，不把上游具体地址公开给普通 Workspace 成员。

archive 禁止新绑定和新 Session，但不改变已有 Session 的固定引用；revocation 是紧急禁用该 revision，后续 acquisition、attach 和新 sandbox 操作 dispatch 拒绝。已经执行的进程/网络流量不会被数据库标志原子停止，管理员需通过已有 interrupt/terminate 及 provider/network 控制处理。首期不承诺即时撤销防火墙规则；失效范围需在 UI 明示。

## 6. 建议 HTTP interface

所有返回使用现有错误与分页风格；以下 routes 是新增设计：

| 方法/路径 | 行为 |
|---|---|
| GET /v1/dns_profiles | 可见 Profile 摘要分页；默认排除 archive |
| POST /v1/dns_profiles | human admin 创建目录及 revision 1，审计 |
| GET /v1/dns_profiles/:id | 摘要；管理员可读 definition，按权限裁剪 |
| POST /v1/dns_profiles/:id/revisions | 以 expected_revision 发布新版本，冲突 409 |
| GET /v1/dns_profiles/:id/revisions/:revision | 固定版本；管理员详情、普通成员摘要 |
| POST /v1/dns_profiles/:id/archive | archive 目录，不删历史 |
| POST /v1/dns_profiles/:id/revisions/:revision/revoke | 紧急禁用，必须记录 reason |
| PUT /v1/environments/:id | 在已有 config 中绑定/清除固定 DNS revision |
| GET /v1/environments/:id/dns_status | 绑定、worker 支持/匹配摘要、最新观测时间 |

第一版不开放任意域名 DNS 查询 endpoint，不增加同步阻塞的“测试 resolver IP”HTTP 请求。验证在 sandbox acquisition 中自动执行；Console 读取异步结果。独立人工验证操作可在后续引入专用 work type。

错误 codes：DNS_PROFILE_NOT_FOUND（跨租户同样 404）、DNS_PROFILE_REVOKED、DNS_PROFILE_ARCHIVED、DNS_PROVIDER_UNSUPPORTED、DNS_WORKER_CAPABILITY_MISSING、DNS_DEPLOYMENT_MISMATCH、DNS_BINDING_MISMATCH、DNS_PROFILE_CONFLICT、DNS_PROBE_FAILED。HTTP 配置错误 400、授权 403、引用不存在 404、状态/并发/兼容问题 409；运行时以现有 work failure/provisioning event 返回结构化 code，不能误标业务模型失败。

## 7. 小 interface 与实现位置

DNS 模块对调用者提供 resolveBinding、assertCompatible、observe 三个职责；版本目录/权限/存储留在 main-node，实际解析留在 worker。首期不创建所有 provider 共用的新框架，不把现有 ManagedSandboxProvider interface 扩大成万能网络配置 interface。

```ts
type DnsBinding = {
  profileId: string; revision: number; definitionDigest: string;
  deploymentId: string; provider: string;
  checks: readonly DnsCheck[];
};
// 控制面：从固定 Environment snapshot 得出已授权 binding。
resolveBinding(scope, environmentSnapshot): Promise<DnsBinding | null>;
// worker：对管理员 deployment manifest 及受支持 runtime 验证。
assertCompatible(binding, deploymentManifest): void;
// worker：在创建/attach 的实际 sandbox 中验证解析行为。
observe(binding, sandbox): Promise<DnsObservation>;
```

observe 使用固定、受审查的 Node/Python helper 经 provider exec 运行，通过安全参数/标准输入传结构化 checks，避免 hostname 拼接成 shell；镜像缺 helper/interpreter 返回明确 unsupported，不静默改用 worker 宿主机解析。P0 确定 interpreter 并在首批合格 image 中固定其路径。探针每个 5 秒、总预算 20 秒、最多一次有限重试；需要进程 timeout 能力，单纯 Promise.race 不算停止探针。无网络副作用的 DNS lookup，不下载依赖。

## 8. Worker 声明与真实观察分开

部署管理员为 worker 提供只读 manifest 文件，通过新 `OMA_DNS_BINDING_FILE` 配置：schema_version、deployment_id、profile_id、revision、definition_digest、resolution_path（runtime/egress）、已资格验证的 runtime/镜像版本。该文件只声明部署身份，不运行命令、不包含秘密。

稳定 capability 字符串：dns_binding_schema="1"、dns_binding_scope="deployment"、dns_deployment_id、dns_profile_id、dns_profile_revision、dns_definition_sha256、dns_resolution_path。无 manifest 时不声明 DNS 支持；非 OpenSandbox 首期声明 unsupported。Node 注册端校验格式和 tenant 内批准绑定；worker key 不能注册任意 Profile 作为管理员批准的配置。

dns_last_checked_at、延迟、查询结果等易变字段不加入 capability_fingerprint，单独上报 DNS Observation。不要对 workload resolv.conf 字节做 hash 并拿它与 upstream spec 相等比较：embedded DNS/sidecar 改写合法且不可作同一表示。

绑定状态：none / pending_worker / matched / unsupported / mismatch；观察状态：unobserved / passed / failed / stale。UI 可显示“绑定匹配，探针通过”，不得显示“DNS 策略已强制执行”。 passed 只指记录的检查在该时刻通过；provenance 仍是 admin_attested，只有受审查部署测试能增加独立上游证据。

## 9. Session、work 与复用流程

1. Environment 保存检查版本可绑定、provider/deployment 支持情况；无 worker 可保存为 pending_worker，不能因此启动有显式要求的 sandbox。
2. Session 创建通过统一模块读取 Environment，校验 profile 状态，并冻结 profile_id/revision/digest。应用于普通 Session、scheduled runs、eval、内部 extraction 等使用 Environment 的入口；不能只在 Console 提交时校验。
3. registry acquisition 从 Session 的 Environment snapshot 得到 DNS binding，不能读取 Environment 当前 dns 来替换旧 Session。已有固定引用可继续使用 archived Profile；revoked revision 始终拒绝。检查 revocation 与新操作授权后入队。
4. sandbox.create data 新增可选 dns_binding，enqueue 和 metadata parser 同步扩展；绑定 JSON 大小上限 8KB、版本号固定为 1，worker 重新校验。没有绑定则完全走原路径。
5. poll/claim 在租约提交前校验候选 worker 的稳定 DNS 声明与 revision 的实时撤销状态；旧 worker 不得领取带 DNS requirement 的操作。现有同 Environment runtime fingerprint 检查不能单独替代每项 work 的 requirement 校验。需要队列原子 eligible-claim 或等效前置 gate，并对并发旧 worker 领取进行测试。
6. worker 核对 binding 与 manifest，创建 sandbox；只增加 oma.dns.* 身份 metadata，不传不支持的 egress env，不增改原生网络 allow。findReusableSandbox 过滤必须包含 binding digest，未标识旧 sandbox 不能用于有 DNS requirement 的 Session。
7. 在真正的 sandbox 中执行 observe；通过后返回 create result + DNS Observation。失败时清理本次新建 sandbox，清理失败按现有 orphan/lease 恢复机制记录，不伪造 create 成功。附着旧 sandbox失败只阻止使用并保留证据，不盲目销毁其他所有者对象。
8. main-node 记录 binding metadata 和 observation，再允许挂载资源/工具执行。已有 provider 生命周期仍由 OMA 管理，不能因探针而重写 TTL 或运行 shell entrypoint。
9. attach/恢复到其他 worker 时再次核对绑定并探测；重复 create work 以 session/generation/binding_digest 幂等。新 exec/read/write dispatch 做轻量 profile revocation 和 handle identity 检查，不逐条重复 DNS probe。

创建结果缺少 required binding/observation 必须失败，不可把旧 worker 的普通 success 当作 profiled success。能力变动与 claim 之间竞态由 server gate + worker assert 双重处理。scheduled/eval binding 使用同一解析模块，不能在这些路径解析 latest。

## 10. Profile 升级与运行时绑定

新增 Profile revision 后，旧 Session 继续旧引用。首期不热修改已有 sandbox 的 DNS。

因为部署级 resolver 改动会影响所有同部署 sandbox，单部署升级必须 drain/停止相关 Session，确认无 active work/lease，再更新管理员 DNS 配置和 manifest、重新绑定 Environment runtime fingerprint、修改 Environment DNS revision 后启动新 Session。现有 reset/unbind 路径需增加 active work/lease 检查和审计，不能为了升级放宽 fingerprint 比较。

需要旧 Session 持续运行时，创建独立 Provider Deployment 与 Environment 做蓝绿迁移；不能在同 Docker daemon 下只加新 worker 伪装成另一套 profile。不自动把现有 Session 改绑到新部署；业务用户通过新 Session 采用新 revision。

archive/revoke 和改绑均保留历史观察。删除 Profile 物理行不属于首期。无法连接 provider或观测过期时，不把历史 passed 当作当前 live success。

## 11. Console 行为与兼容

- Environment 独立 DNS 区域：None、可用 Profile 及固定 revision；OpenSandbox 显示 deployment binding 粒度；其他 provider 显示不支持。
- human admin 可跳转 Profile 管理；成员只看名称、版本、匹配摘要和观察时间。详细 resolver/IP/查询日志仅管理员。
- 选择前展示匹配 worker 信息；不支持或 mismatch 给出具体错误，不能建议打开 host networking。
- Session provisioning 展示“检查 DNS 配置 / 验证企业解析”；失败有 code 和管理员排查入口。失败不能自动清除绑定重试。
- 不删除/重解释已有 networking JSON。isolated provider 页面说明现有 Networking 字段并未证明执行，将请求配置与 provider 实际状态分开；不声称本期补齐 limited 或两项 Allow 开关。
- 已存在环境默认 dns 省略；升级 server 后旧 worker/旧 Session 继续无 DNS 要求的路径。降级前取消新增绑定并停止相关 Session，旧 server/worker不得消费带要求的残留 work；不能单纯忽略字段完成降级。

## 12. 实施批次与依赖

按合并/交付批次规划，不给未经测量的工期承诺。P0 必须先完成；其余按照依赖顺序。

| 批次 | 交付内容与具体文件 | 完成条件 |
|---|---|---|
| P0 资格验证 | 管理员 runbook + Linux provider fixture；锁定 SDK/server/egress/Docker/image；验证实际 resolver 路径、探针 interpreter、no-public-fallback、原有 deny | 出具带版本/时间/流量证据的部署资格记录；如解析链不能配置则先修部署，不发布虚假可用 Profile |
| P1 目录/授权 | 新 main-node lib/dns-profiles.ts、lib/dns-profile-store.ts、routes/dns-profiles.ts；SqlClient migrations；resource-access.ts 与 index.ts 挂载；api-types | 版本/CAS、tenant 和 human-admin 检查、摘要裁剪、archive/revoke 测试通过 |
| P2 绑定/快照 | environments routes、统一 DNS 模块；所有 Session 创建/调度/eval 启动接线；Session snapshot | 固定版本，无 latest；跨 Workspace 和 unsupported 失败，无绑定路径不变 |
| P3 work/adapter | execution-plane types/service/parser/eligible claim、remote-sandbox-provider、registry、worker capabilities/runner；lease metadata 与 observation store | old-worker gate、复用、恢复、并发/重复 work、探针失败清理、revocation dispatch 行为通过 |
| P4 Console/操作 | EnvironmentDetail、runtime capabilities 展示；Profile 管理页；运行状态、升级/drain/rollback 文档 | 请求与观察区分清晰，端到端 Profile 选择和失败流程可操作 |
| P5 试点上线 | server → workers → 管理员部署资格配置 → 启用 Profile 绑定；单 Environment pilot | main-node + Linux OpenSandbox 真正执行链验收；之后逐环境推广 |

后续另行规划：OpenShell DNS adapter、provider-native network policy readback、可选准入/绑定、逐 sandbox DNS。它们不阻塞 P1–P5；也不允许本期绕过既有网络控制。统一登记到 [项目 TBD 清单](../TBD.md)，不在 DNS 批次中隐含实现。

公共 SDK generated types 若更新必须附 @openma/sdk changeset；不修改 CLI 就不为 CLI 添加 changeset。不做 Cloudflare parity；通用 types 变动只保证编译兼容，不自动新增 apps/main 功能。

## 13. 测试与验收矩阵

| 情景 | 期望 |
|---|---|
| 未配置 DNS、旧 worker | 现有创建/执行路径继续工作 |
| Profile 跨租户、非管理员创建/改绑、API-key creator 越权 | 拒绝；日志不泄露另一租户详情 |
| Profile 不存在/archived/revoked、未知 revision | 按生命周期明确拒绝；snapshot 不猜版本 |
| 配置 OpenShell/Quick Start、旧 OpenSandbox worker 领取 profiled work | unsupported 或 capability missing；不静默处理 |
| manifest 匹配但实际企业 FQDN 无法解析 | probe failed；配置 hash 匹配不算成功 |
| A/CNAME 返回越界地址、多个地址部分越界 | failed；不尝试业务认证 |
| DNS 配置允许解析但 provider 禁止业务访问 | DNS 可通过，访问保持拒绝；不修改 allow rule |
| resolver 故障/无配置、split DNS 企业域 NXDOMAIN | 不向公共 DNS fallback；用 fixture/抓包证明，不仅看客户端错误 |
| sandbox reconnect、worker 重启、duplicate create、binding digest不符 | 再验证/幂等；旧对象不能偷偷被复用 |
| revocation 发生在入队后、领取前、执行中 | 领取/新 dispatch 再检查；已有执行终止采用明确操作，拒绝即时网络隔离承诺 |
| revision 升级/blue-green、fingerprint不符、drain未完成 | 阻止非法重新绑定，保留旧 Session 固定引用 |

单元测试跨模块公开 interface 验证行为，不测试 JSON 逐字段复制。Node routes 集成测试包含 legacy/shadow/enforce 授权模式和主进程启动入口；Linux fixture 使用测试 DNS 与真实 Docker sandbox，在受控环境记录 UDP/TCP、上游选择及 DNS outage。不得只用 shared buildTools 测试证明 main-node 接线。

默认检查：相关 main-node / execution-plane / sandbox-worker tests、相应 typecheck、Console tests/build。具体命令在各 PR 按改动运行；无需为本设计文档运行整仓测试。P0/P5 遵循 AGENTS 的观察→测量→诊断流程，一次部署一个变化，先写观察点，再收集时间/日志/错误。

## 14. 决策复核与交付说明

已决定：统一 Profile 身份与权限、仅 OpenSandbox deployment binding 首期、独立 config.dns、固定 revision、真实 sandbox 观察、保留外部策略、main-node 优先。

实施前需通过 P0 确认的是部署事实而非产品偏好：实际运行版本、现有 sidecar/代理路径、可用探针 interpreter、管理员配置企业 resolver 的途径、现有 runtime reset 的 active-work 安全性。这些不阻止目录和快照接口设计，但没有资格证据就不能宣称解析方案上线可用。

该设计替代早期 proposal 的 Environment networking.dns_profile_id 示例与自动编译 allowed_hosts 路线；历史研究中的 provider 技术限制继续有效，详见 [最初方案](../opensandbox-dns-profile-proposal.md)、[职责评估](../sandbox-network-policy-ownership-assessment.md)、[Claude 边界与分期](../managed-agents-openshell-boundary-and-dns-rollout.md)。
