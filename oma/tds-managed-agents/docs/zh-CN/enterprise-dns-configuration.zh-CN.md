# 企业 DNS：主用/备用配置与使用

状态更新（2026-10-14）：用户已报告部署完成，现场配置与真实 OpenSandbox 验收尚待确认。部署后按 [实施配置操作说明](enterprise-dns-post-deployment-runbook.zh-CN.md) 执行。当前契约替代旧的逐 Environment DNS Profile 选择和多 Profile 调度方案。

## 功能范围

一个组织维护 primary 和可选 standby，二者对应同一个 OpenSandbox 执行部署。Environment 自动继承组织 active 要求；首版仅 OpenSandbox SDK worker 支持。Quick Start、local runtime 与 OpenShell 保持原有行为。

OMA 登记部署身份、Profile ID、revision 和解析检查。企业管理员在实际 OpenSandbox 执行网络配置 resolver/条件转发；OMA 不写 Docker daemon、Pod DNS、宿主机 resolv.conf 或 provider 网络策略。启用/禁用 OMA 要求也不改变实际 resolver。

先在部署侧切换、更新相关 worker 声明，再通过 OMA 验证新 sandbox，最后确认 active。首版没有自动故障切换、回切、多池调度和逐 Session 用户选择。

## 部署准备

1. 升级 main-node 和所有相关 OpenSandbox SDK worker。首次新 worker 声明静态 `sandbox_dns_contract=1`；现有 runtime binding 允许这一字段兼容新增，旧 worker 随后不能以旧 fingerprint 接单。主备声明独立于 fingerprint，切换本身无需 reset runtime binding。
   当前工作区也包含 [work 命令加密修复](work-command-storage-encryption.zh-CN.md)，main-node 副本须按其维护窗口要求统一升级，不能混用旧 server；保存稳定加密 root。
2. main-node 启动时建立一张 `org_sandbox_dns` 表，保存组织配置、版本、active 和最近验证引用；worker heartbeat 表添加 `dns_declaration_json`。SQLite/Postgres 复用 SqlClient；未配置或未启用时保留已有行为。
3. 通过 `OMA_SUPER_ADMIN_EMAILS` 授权组织 super admin。配置、验证、激活 routes 独立强制此权限；workspace admin 和 API key 无法修改组织 DNS。
4. 测试镜像需有 Linux `getent ahostsv4`。缺少命令时明确检查失败，OMA 不临时安装软件。首版检查 IPv4 FQDN，最多三个，每个预期 CIDR 最多八个。
5. 验证 resolver 从实际 sandbox 网络可达，并确认批准的内网/公网解析、故障回退行为和 UDP/TCP DNS 通路。这些部署事实不能仅凭 OMA 标签认证。
6. 同步 main-node/worker 时钟；验证工作项有两分钟派发期限，解析总时间最多十五秒。实际 provider API 延迟仍受其 SDK 请求超时控制。

## Worker 配置

在实际 OpenSandbox worker 的启动配置加入：

```dotenv
OMA_DNS_DEPLOYMENT_ID=corp-opensandbox
OMA_DNS_PROFILE_ID=corp-primary
OMA_DNS_REVISION=1
```

这些值只是当前部署配置的管理员声明，不修改 resolver。仍需现有 `OPENSANDBOX_URL`、API key、image、workdir 等设置；workdir 以实际配置为准。

新版 SDK worker 默认工作类型包含 `sandbox.dns_check`。如果显式设置 `OMA_WORK_TYPES`，需包含该类型及现有 create/exec/file/destroy 类型。host-command runner 或 OpenShell worker 不支持此工作类型。

## Console 首次启用

1. 打开 Organization 页面中的 **Enterprise DNS**。
2. 设置 Deployment ID、Primary 的 Configuration ID/revision、测试 FQDN 和预期 IPv4 CIDR，可选配置 Standby。两者不同 ID、同一 Deployment ID。CIDR 表示测试预期，不是出站授权规则。
3. 勾选 `Require enterprise DNS for OpenSandbox` 并保存。启用但没有 active 时，新 OpenSandbox sandbox 准备会拒绝，因此首次启用应安排维护。
4. 确认验证 Environment 的在线 bound worker 已上报相同声明。默认 stale 窗口约两分钟；先排空/停止旧 worker，必要时移除旧 worker 或等待 stale。旧在线记录不应与新声明混用。
5. 选择 Primary 和本 workspace 的 ready OpenSandbox Environment，执行 **Verify in new sandbox**。OMA 提交独立工作项，不调用模型，不在宿主机执行 DNS 查询。
6. worker 创建两分钟 TTL 的测试 sandbox，通过默认应用解析路径执行 getent，校验所有返回地址；删除成功后才报告成功。worker 中途退出时，provider TTL 限制诊断容器存活时间。
7. 通过且未过期时，执行 **Confirm verified configuration as active**。服务器重新核对配置版本、工作项/结果身份、清理证明和当前 worker 声明；错误地址、过期、并发编辑或声明变化都会拒绝激活。

Environment 页面只显示继承的组织 active 和“最后组织检查时间”。时间来自管理员选定的验证 Environment，不等于每个 Environment 均通过相同检查。

## 主备切换

1. 排空相关任务，在实际执行部署切换为备用 resolver 配置。
2. 将所有相关 worker 的 `OMA_DNS_PROFILE_ID`/`OMA_DNS_REVISION` 更新为备用值并重启。Deployment ID 不变。
3. 在 Organization 验证 Standby。失败时原 active 指针保留，但基础设施可能已切换或故障；正常执行会报声明不匹配，需管理员修复或在部署侧回退。OMA 不自动回退基础设施。
4. 检查成功后确认备用为 active。后续每个新 sandbox 在准备阶段再次解析检查；失败不会启动 agent。
5. 已有 managed sandbox 保存原具体绑定。新要求与旧绑定不匹配时 attach/exec 拒绝；首版通过终止旧 Session、创建新 Session 使用新配置，注意 sandbox 文件生命周期。OMA 不自动销毁旧 sandbox、迁移文件或保证已有连接切换。
6. destroy/interrupt 不受 DNS 健康门禁限制。文件工作仍可派发，但保留原 sandbox/deployment 身份检查；正常 Session 恢复仍可能因绑定不匹配失败，不承诺故障时完整工作区恢复。

## 检查语义与兼容

- 静态 `sandbox_dns_contract` 进入 runtime identity；当前 DNS 声明通过独立 `oma-worker-dns` header 传输并存入 heartbeat。结果/时间不进入 fingerprint。
- 新 `sandbox.dns_check` 类型携带具体要求、用途和 deadline，旧 worker 不会领取。声明不匹配时不派发普通 create/exec，验证、文件与清理仍可处理。
- handle 和 provider metadata 记录具体要求；create 重试、attach、file/exec connect 核对 provider metadata，避免复用另一套 DNS 声明的 sandbox。
- getent 使用应用默认解析路径，也可能使用 NSS/hosts/缓存。成功仅证明当时得到预期地址，不证明 resolver 身份、无公共 fallback、全部 hostname 可用或网络策略执行。
- 不向指定 DNS IP 执行 dig，不通过 unrestricted/host networking 自动放行。短 hostname/search domain、AAAA、TXT、SRV 另行验收。
- 保存、验证登记、激活使用 `expected_version` CAS。只保留最近待激活检查；编辑配置会使旧检查不可激活。修改 active 配置需先切换 standby，或显式禁用要求进行维护；在禁用状态修改原 active 定义会清除其激活记录，重新启用必须重新验证。已建 sandbox 的绑定不会因禁用要求自动移除。
- 企业 active 在 sandbox acquisition 时解析，具体要求写入 handle；尚未创建 sandbox 的 Session 下一次 acquisition 使用当时 active。没有不可变基础设施快照保证。

## HTTP 操作

组织 super admin 使用现有 Console 人类身份认证：

| 方法 | 路径 | 输入/用途 |
|---|---|---|
| GET | `/v1/oma/org/sandbox-dns` | 配置、active、最近检查状态 |
| PUT | `/v1/oma/org/sandbox-dns` | `expected_version`、`enabled`、最多两个 `profiles` |
| POST | `/v1/oma/org/sandbox-dns/verify` | `expected_version`、`profile_id`、本 workspace `environment_id`，返回 202 |
| POST | `/v1/oma/org/sandbox-dns/activate` | `expected_version`、最近成功验证的 `work_id` |
| GET | `/v1/environments/:id/dns_status` | Environment 管理视图的组织 DNS 摘要，不创建 sandbox |

PUT 示例：

```json
{
  "expected_version": 0,
  "enabled": true,
  "profiles": [{
    "role": "primary",
    "deployment_id": "corp-opensandbox",
    "profile_id": "corp-primary",
    "revision": "1",
    "checks": [{"hostname": "dns-health.corp.example", "expected_cidrs": ["10.20.0.0/16"]}]
  }]
}
```

每次成功变更使用返回的新 version。不能在 PUT 中直接指定 active；激活需要本次真实 sandbox 检查结果。

## 本地验证记录

- DNS 相关检查共 87 项通过：main-node 36、execution-plane 22、OpenSandbox runner/capabilities/work-types 21、Console 8。覆盖 CAS、权限、失败/过期拒绝激活、主备声明、旧 worker 类型隔离、实际检查工作编解码、清理和界面操作。
- 后续已安装锁定 OpenShell SDK，main-node、worker、Console 类型检查通过；worker standalone 打包与 Console 构建通过。后端 embedded worker/Session 路由相关 9 项、Console 相关 8 项回归测试通过。
- 后续完整 worker 测试记录为 50 项通过、1 项 config 测试因缺少必需 worker name 失败。标准 work-repo 文件另有既有 Node SQLite NUL 字符串读取测试失败；三个命令加密标准测试单独通过。现场发布版本仍需确认对应修复与验收记录。
- `git diff --check` 通过。这些结果不替代真实 OpenSandbox 的 resolver、egress、主备切换与 provider TTL/删除验收。
