# 部署后配置：企业 DNS 与命令存储加密

日期：2026-10-14。用户已报告部署完成；以下依据当前源码编写，尚未读取现场配置、日志或数据库验证部署结果。示例 ID、hostname、地址和路径需替换为企业实际值。

## 1. 配置目标与边界

本次有两项：组织级 OpenSandbox DNS 要求，以及 remote exec 命令的数据库存储加密。产物回收不在本次实施范围。

DNS 配置分三层：

| 层 | 配置内容 | 执行效果 |
|---|---|---|
| OpenSandbox 部署 | 实际 resolver 地址、条件转发、sandbox DNS 网络通路 | 决定 guest 中实际解析行为 |
| OMA sandbox worker | deployment/profile/revision 声明 | 告诉 OMA 当前部署采用哪套配置 |
| OMA Organization | 主用/备用身份、测试域名、预期地址、active | 验证真实 sandbox，并决定是否允许新执行 |

OMA 当前没有 DNS IP 输入项，不会自动 mount 宿主机 `/etc/resolv.conf`，也不会修改 Docker、Kubernetes 或 OpenSandbox Server 的 DNS 配置。Environment 自动继承组织设置，无需逐个选择 Profile。Networking 的 unrestricted/limited、allowed hosts 不是本功能的配置入口。

配置的影响范围是组织内所有 OpenSandbox Environment。Quick Start、local runtime、OpenShell 的 DNS 路径不受此开关控制；命令存储加密适用于经过该 main-node work repository 的远程命令，包括 OpenShell。

## 2. 实施前记录

记录以下实际信息：

- 已发布的 main-node、Console、worker 版本或 commit；所有 server 副本均已升级。
- 组织、workspace、用于验证的 ready OpenSandbox Environment ID。
- 全部受影响 OpenSandbox worker 名称、实例、绑定的 Environment、Server 地址。
- 实际 sandbox 镜像及 digest、工作目录和 home 目录。不得假定必须是 `/sandbox`。
- 主用/备用 resolver 的部署配置、切换方式，以及一条稳定的企业 FQDN 和预期 IPv4 地址范围。
- 当前有效加密 root 的来源、保管与备份方式，不记录秘密值。

先确认 DNS 功能未启用时，已有普通 OpenSandbox Session 可创建、执行与清理。将首次启用放在维护时段，暂停新任务入口并排空相关工作；OMA 没有替代运维排空的自动流程。

## 3. main-node 设置

### 管理员权限

在 main-node 启动配置中指定允许管理组织 DNS 的人类登录邮箱，例如：

```dotenv
OMA_SUPER_ADMIN_EMAILS=admin@corp.example
```

修改后按现有部署方式重启所有相关 main-node 副本。使用该邮箱登录 Console。workspace admin 权限或 Environment/API key 不足以修改组织 DNS；不要使用 API key 调用组织 DNS 管理接口。

### 保持加密 root

代码优先使用 `PLATFORM_ROOT_SECRET`，未设置时使用 `BETTER_AUTH_SECRET`。新命令存储加密默认生效，无需额外启用开关。

必须保持此前实际使用的 root：若已有数据使用 `BETTER_AUTH_SECRET` 加密，不要新增一个不同的 `PLATFORM_ROOT_SECRET`；这会改变有效密钥。若过去依赖本地开发 fallback，也不能直接换成新 root 而假定已有数据仍可解密，应先安排专门的数据迁移或重建测试数据。

所有 main-node 副本必须使用相同、稳定的有效 root，重启时保持不变。root 只进入 server 的秘密配置，不进入 Console、sandbox worker 或仓库。不能新旧 server 混跑，也不能直接降级到不识别密文的旧版。

启动后正常创建所需 DNS 表和 worker 声明列，不需要手工 INSERT/UPDATE 数据库来激活 DNS。

## 4. OpenSandbox 部署侧准备

由运维在实际 OpenSandbox 运行环境配置企业 resolver。具体步骤取决于所用 Server 版本、Docker/Kubernetes runtime、网络和 egress 配置，不能把 worker 的三项 OMA_DNS 变量当作 resolver 配置。

在真实新 sandbox 内确认：

```bash
command -v getent
getent ahostsv4 dns-health.corp.example
```

域名替换为企业真实 FQDN，输出应包含批准的 IPv4 地址。主机解析成功不能替代 sandbox 解析成功。镜像缺少 `getent` 时，在镜像构建阶段补齐后重新部署；OMA 不临时安装它。

检查实际 sandbox 到 resolver 的通路、UDP/TCP DNS、内外网条件转发和 fallback；不得仅为了通过测试而无条件放开网络。不要直接复制带 `127.0.0.53` 等宿主机 loopback stub 的 resolv.conf 到 guest 后假定可用，必须从 guest 验证可达性。

OMA 检查走 guest 默认应用解析路径；可能包含 NSS、hosts 或缓存，不能单独证明上游 resolver 身份。部署侧验收应保留实际 DNS 配置证据。

## 5. OpenSandbox worker 设置

保持已部署的 endpoint、Environment key、OpenSandbox key、镜像、工作目录等有效配置。在实际 worker 启动配置中加入：

```dotenv
OMA_WORKER_NAME=uat-opensandbox-worker
OMA_SANDBOX_PROVIDER=opensandbox
OMA_WORKER_RUNNER=opensandbox

OMA_DNS_DEPLOYMENT_ID=corp-opensandbox
OMA_DNS_PROFILE_ID=corp-primary
OMA_DNS_REVISION=1
```

三项 DNS 声明必须同时配置、完全匹配 Organization Profile。不要只填其中一项。ID/revision 使用短标识，例如上述值；revision 是配置修订身份，不是 SDK 版本或 IP 地址。实际 resolver 配置发生变化时，按维护流程更新 revision 并重新验证。

如果显式设置 `OMA_WORK_TYPES`，保留现有类型并包含：

```dotenv
OMA_WORK_TYPES=sandbox.create,sandbox.dns_check,sandbox.exec,sandbox.read_file,sandbox.write_file,sandbox.write_files,sandbox.destroy
```

新版 SDK runner 默认包含 DNS check；显式旧列表会覆盖默认值。不要改成 host-command runner。

按已部署的 systemd、容器或其他进程管理方式重启 worker。所有受影响 worker 都应采用一致声明。`OMA_WORKER_NAME` 必填；`OMA_WORKER_ID` 可以由程序生成。不得让仍在线的旧声明 worker 与新声明混用。停止旧实例后等待约两分钟 stale 窗口，或按现有管理流程移除旧记录；不要删除仍需运行的实例来绕过检查。

Environment 中确认 worker 在线、runtime 为 OpenSandbox 且支持 `sandbox_dns_contract=1`。保留现有 runtime binding，不应为了主备切换随意 reset；声明变更本身不需要重置 binding。

## 6. Console 登记主用/备用

使用 super admin 登录，进入 **Organization Settings → Enterprise DNS**（当前路由 `/organization`）。

先填配置并保持 `Require enterprise DNS for OpenSandbox` 未勾选，点击 **Save configuration**。可先只配 Primary；Standby 可后续添加。

| UI 字段 | 示例 | 含义 |
|---|---|---|
| Deployment ID | `corp-opensandbox` | 实际执行部署身份；与 worker 相同 |
| Primary → Configuration ID | `corp-primary` | 主用配置身份；与 worker 相同 |
| Configuration revision | `1` | 当前实际配置修订；与 worker 相同 |
| Test hostname (FQDN) | `dns-health.corp.example` | 在真实 sandbox 中解析的域名 |
| Expected IPv4 CIDRs | `10.20.30.40/32` | 预期解析结果；不是 DNS 服务器地址 |

多个 CIDR 用逗号分隔。固定单 IP 建议用 `/32`；多地址或负载均衡按批准范围配置。程序要求每个返回地址均落入至少一个预期 CIDR，不能用过宽范围掩盖错误解析。

备用勾选 **Configure standby**：ID 可为 `corp-standby`、revision 为 `1`；与主用共用 Deployment ID。若主备仅替换 resolver 而业务地址不变，测试域名和预期 CIDR 可以相同。记录备用配置不会创建另一组 worker，也不会自动切换实际 resolver。

当前 UI 默认每个 Profile 一条检查；API 支持 1–3 个 FQDN，每项 1–8 个 IPv4 CIDR。首版检查不覆盖短 hostname、IPv6、SRV、TXT。

## 7. 首次验证与激活

1. 确认维护排空已完成、部署侧主用 resolver 已生效、相关 worker 声明已更新并在线。
2. 勾选 **Require enterprise DNS for OpenSandbox**，点击 **Save configuration**。
3. 此时 active 尚未确认，正常 OpenSandbox 创建/执行会受门禁限制。这是首次启用的预期状态；不能在 enabled=false 时发起本功能验证。
4. 在验证配置下拉框选择 Primary；在 Environment 下拉框选择本 workspace 的 ready OpenSandbox Environment。
5. 点击 **Verify in new sandbox**。系统创建临时 sandbox、执行解析、检查返回地址并删除诊断 sandbox，不调用模型。
6. 等待 `Verification: passed`。本次结果从发起起两分钟内有效，包含排队、创建、解析和清理时间；解析总预算为十五秒。
7. 在有效期内点击 **Confirm verified configuration as active**。过期就重新验证；不要编辑配置后继续使用旧验证。
8. 确认 `Active: corp-primary`，在 Environment 页面核对继承摘要，然后恢复新任务入口。

只保留最近一次待激活验证，多管理员操作应串行。刷新后再提交可避免旧 version 导致 409。激活会复核选定验证 Environment 的在线 bound worker，但不会替运维验证组织中每个 Environment 的基础设施；恢复业务前逐个核对全部受影响 worker。

## 8. Session 验收

创建新的测试 Session，选择已接入 OpenSandbox 的 Environment，依次验证：

- 普通 bash/read/write 正常，文件位置与实际 workdir 一致。
- 在 sandbox 内执行真实业务 FQDN 的 `getent ahostsv4`，返回批准地址。
- 访问一项实际内网服务；DNS 解析成功不等于 TCP 路由、TLS 或服务认证成功。
- 新 sandbox 准备时 DNS 不符合要求应拒绝启动 agent。
- interrupt、终止与 sandbox 清理仍正常。

负向测试先在独立测试组织/部署进行，因为开关是组织级。旧 Session/已有 sandbox 可能携带启用前或旧配置的具体绑定；必要时终止并创建新 Session，先保存需要的文件。没有自动文件迁移或工作区恢复。

Environment 显示的最后检查时间来自管理员选定的验证 Environment，不代表所有 Environment 都做过该检查，也不是持续健康监控。

## 9. 人工主备切换与回切

仅 super admin 确认 active；运维执行基础设施变更。没有自动 failover。

1. 暂停新任务并排空全部受影响 OpenSandbox 工作，记录旧配置与需要保留的文件。
2. 在实际 OpenSandbox 执行部署切换备用 resolver。
3. 更新全部相关 worker 为 `corp-standby` 和匹配 revision，保持 Deployment ID 不变，重启并核对在线声明。
4. 在 Organization 选择 Standby，发起新 sandbox 验证。
5. 验证通过并未过期后，super admin 确认 Standby 为 active。
6. 重建需要新绑定的 Session，完成业务验收后恢复入口。

失败时不恢复新任务入口；修复备用后重试，或在部署侧恢复原 resolver、恢复原 worker 声明并重新验收。失败不会自动改变旧 active，也不会回退已修改的基础设施。回切到 Primary 严格重复同一流程。

禁用 OMA DNS 要求只取消新执行的该项要求，不修复故障 resolver，不自动更改已有 sandbox 绑定，不等同于完整回退。在 enabled 状态直接修改 active 配置会被拒绝；需先切到备用或显式禁用进行维护。禁用后修改 active 定义会清除激活记录，必须重新验证。

## 10. 密码存储加密验收与可选历史迁移

### 10.1 Session env var 的独立存储加密

这与 work 命令存储加密是两个检查点。当前 main-node 在新 Session 创建时，把 + env var 的名称保存为普通 `env` resource，值另存到 `session_resource_secrets.value_cipher`，使用 AES-GCM 和用途 `session.resource.secrets` 加密。不需要额外勾选“secret”；此处指新建 Session 的 + env var 输入，不是自行把密码写入 metadata、用户消息、文件或脚本。

在 dev/uat 新建一个测试 Session：

1. Resources → + env var，名称填 `UAT_SECRET_TEST`，值填随机、无业务权限的非空测试值。
2. 只在 env var 的值输入框填写测试值，不在标题、message、metadata 或测试命令中填写。
3. 保存 Session，记录 Session ID 和当前 workspace 对应 tenant ID。测试值不要使用真实 SFTP 密码。
4. 在数据库执行下面只返回存在性/长度的 SQLite 查询，替换两个 ID；不要 `SELECT config` 或 `SELECT value_cipher`。

```sql
SELECT r.id AS resource_id,
       json_extract(r.config, '$.name') AS env_name,
       json_type(r.config, '$.value') IS NOT NULL AS has_plain_value_field,
       CASE WHEN s.resource_id IS NULL THEN 0 ELSE 1 END AS has_secret_row,
       CASE WHEN length(s.value_cipher) > 0 THEN 1 ELSE 0 END AS has_cipher
FROM session_resources r
LEFT JOIN session_resource_secrets s
  ON s.session_id = r.session_id
 AND s.resource_id = r.id
 AND s.tenant_id = '替换为tenant ID'
WHERE r.session_id = '替换为Session ID'
  AND r.type = 'env'
  AND json_extract(r.config, '$.name') = 'UAT_SECRET_TEST';
```

预期一条记录，`has_plain_value_field=0`、`has_secret_row=1`、`has_cipher=1`。零记录不能视为成功，应检查 Session/tenant ID 和资源是否真正保存。这里只检查字段布局；密文算法来自源码，长度本身不是密码学证明。

还可在 Console 的 Session resources 或其 API 响应中确认只返回 env 名称，不回显原始值。创建请求本身必须传入值，应使用 HTTPS；不要为了验收导出包含请求体的 HAR。

### 10.2 执行注入与 work 命令加密

使用无真实业务权限的测试密码，在新 Session 的 + env var 中加入，例如 `UAT_SECRET_TEST`。执行只返回“变量存在”的命令，不打印值：

```bash
test -n "$UAT_SECRET_TEST" && printf 'configured\n'
```

在数据库中仅检查字段是否存在，不查询或导出 metadata 正文。SQLite 示例，数据库路径以 `DATABASE_PATH` 的实际配置为准：

```sql
SELECT id,
       json_type(metadata_json, '$."oma.sandbox.command"') IS NOT NULL AS has_plain_command,
       json_type(metadata_json, '$."oma.sandbox.command_cipher"') IS NOT NULL AS has_cipher
FROM environment_work_items
WHERE session_id = '替换为测试Session ID'
ORDER BY created_at DESC;
```

对于新 exec 命令工作项，预期 `has_plain_command=0`、`has_cipher=1`；其他无命令工作项可能两者均为 0。Postgres 需按其 JSON 查询语法转换，此处不要直接套用 SQLite SQL。

### 10.3 重启、留存与验收结论

随后按维护流程重启 server，保持同一 root，继续该测试 Session 执行上述存在性检查，确认 Session 秘密仍能解密、注入，新 work 命令仍以密文保存。如需验证值完全一致，可在 sandbox 内与预先记录的高熵测试值 SHA-256 摘要比较，仅输出 MATCH/MISMATCH；不要把原始值放进命令或模型消息。

验收证据应包含三个结论：Session 秘密分表存储且普通 resource 无 value；注入执行成功；work metadata 无明文 command 且有 command_cipher。不能只验证最后一项就声称 env var 全链路已加密。

worker 完成、sandbox 销毁或 Session 停止，不意味着数据库中的 Session 秘密自动删除。当前代码在删除 Session 的清理流程中删除独立 secret 记录；若验证删除，应仅删除此专用测试 Session，并核对该 Session 的 `session_resource_secrets` 行数为 0。备份、WAL、历史 work 记录不因此一并擦除。

密码依旧可能进入执行 payload、进程内存或工具输出；这两项加密保护的是数据库存储，不保证 agent 无法读取环境变量。不得使用 `env`、`printenv`、`set -x` 或 `echo "$UAT_SECRET_TEST"` 验收。历史 Session 普通资源、用户自行上传的 .env 文件和历史日志是否含明文需单独审计；本次 work 历史迁移不处理这些位置。

### 10.4 可选历史 work 迁移

老明文记录不会自动迁移。需要处理时：备份数据库和恢复配置 → 停止旧副本与写入 → 在维护启动设置 `OMA_ENCRYPT_LEGACY_WORK_COMMANDS=1` → 启动新版并检查 `Legacy work commands encrypted` 数量日志 → 抽样核对字段 → 移除该设置并按现有流程重启。历史迁移可重试，已加密记录不重复处理。旧备份/WAL/日志中的明文仍按既有保留策略管理。

## 11. 常见失败定位

| 现象 | 优先检查 |
|---|---|
| 管理接口 403 | 登录邮箱是否匹配 server 的 super admin 配置；不能用 API key 替代人类登录 |
| 页面没有 Enterprise DNS | Console 是否也发布了相同功能版本、是否进入 Organization 页面 |
| Verify 按钮不可用 | enabled 是否保存、是否存在未保存修改、是否选择配置和 Environment、是否已有 pending |
| worker mismatch | 全部在线 bound worker 的三项声明、contract、work types；旧实例是否还在线 |
| enterprise_dns_not_active | 已启用但尚未完成 Verify + Confirm |
| 一直 pending / expired | worker 是否领到 dns_check，API 创建/删除是否慢，时钟是否同步；两分钟内必须完成并确认 |
| getent 失败 | 真实镜像命令、guest resolver、网络通路、FQDN 是否正确 |
| 地址不符合要求 | 所有返回地址与 CIDR，企业 split DNS、hosts/缓存或错误 fallback |
| 清理失败 | provider 删除权限/连通性；诊断 sandbox 删除成功才算 passed，实际 TTL 需确认 |
| Confirm 返回 409 | 结果过期、配置版本改变、最近验证被替换或 worker 声明改变；刷新并重验 |
| 切换后旧 Session 无法继续 | 具体绑定仍旧，需要按计划重建 Session；不要绕过身份检查 |
| 重启后命令解密失败 | 实际 root 是否改变、各副本是否一致、是否混用旧 server |

验收完成时记录组织 active、revision、验证时间/Environment/sandbox、实际 resolver 变更记录、Session 验收和密文字段检查结果。不要把“已部署”直接视为“已配置并验收”。

接口和完整合同见 [企业 DNS 配置说明](enterprise-dns-configuration.zh-CN.md)；加密限制见 [命令存储加密说明](work-command-storage-encryption.zh-CN.md)。
