# On-premise isolated sandbox 企业 DNS 评估

调研日期：2026-10-10。本文为架构评估和设计建议，不代表 OMA 或已部署 sandbox 已实现以下控制；未进行现场 DNS 测量。

2026-10-12 分期澄清：DNS Profile 不必等待 OMA 完整的网络策略支持。可以先实现管理员 profile、Environment 授权、provider 部署匹配与解析验证，同时保留部署已有的安全控制；后续再接策略回读和绑定。本文“与 egress 一起交付”指 DNS 启用不能脱离实际网络安全条件，不代表两套 OMA 功能必须同一版本上线。详见 [边界与分期评估](managed-agents-openshell-boundary-and-dns-rollout.md)。

## 判断

OMA 应支持 isolated sandbox 使用企业批准的 DNS，并在管理员选定企业网络配置后自动注入。**不建议把宿主机 `/etc/resolv.conf` 无条件 bind-mount 作为所有 sandbox 的默认行为。** 应继承经批准的解析能力和域路由，而不是继承宿主机全部网络信任。NIST 零信任原则明确不因企业所有权或内网位置赋予隐式信任。[NIST SP 800-207](https://csrc.nist.gov/pubs/sp/800/207/final)

## 技术可行性

| 情形 | 判断 |
|---|---|
| 普通 Docker bridge | Docker 已默认继承 DNS：默认 bridge 使用配置副本，自定义网络使用 embedded DNS 转发到宿主机配置；优先排查实际上游、网络路径和策略。 |
| 宿主机使用本地 stub | `127.0.0.1` 等地址在容器网络 namespace 指向容器自身；文件挂载不会让宿主机监听服务变得可达。需要可达的转发服务或显式上游。 |
| VPN / split DNS | 单一 nameserver 列表不能完整表达按域、按网卡路由；需保留条件转发，否则企业名可能发到错误上游。 |
| Kubernetes | 优先通过 CoreDNS 为企业域配置条件转发，保留 cluster DNS；直接替换 Pod resolver 可能破坏 Service 名称解析。 |
| 无网络或 air-gap sandbox | DNS 是网络访问例外，必须属于明确批准的网络 profile；不能因 on-premise 部署自动开放。 |

Docker 的 `--dns`、`--dns-search` 是原生配置入口，宿主机 `/etc/hosts` 则不会自动继承。[Docker networking](https://docs.docker.com/engine/network/)

systemd-resolved 的企业 VPN 模式通过域路由选择对应接口上游，search suffix 与 routing domain 含义不同；建议优先 FQDN，短主机名 search suffix 仅按业务需要开启。[systemd DNS/VPN](https://systemd.io/RESOLVED-VPNS/)

Kubernetes 文档同时记录 systemd stub 导致转发循环的情况，及 `--resolv-conf` 指向真实上游文件的处理方式；这解决 stub 问题，但不等于保留完整 split DNS。[DNS debugging](https://kubernetes.io/docs/tasks/administer-cluster/dns-debugging-resolution/)；企业域条件转发有官方配置示例。[CoreDNS customization](https://kubernetes.io/docs/tasks/administer-cluster/dns-custom-nameservers/)

## 安全与合规

以下为基于威胁模型的建议：

- 解析许可、网络连接许可、应用认证分开管理。知道服务地址不应赋予访问权限；网络层继续限定目的地、端口和协议。
- 企业 DNS 可能揭示内部资产名称；多租户或敏感业务使用独立 DNS view 或按域/具体主机授权，不默认给予完整企业名称空间。
- 条件转发的 zone 决定“向哪个上游查询”，查询 allowlist 决定“允许查询什么”；两者不能混用。允许某 zone 内任意子域仍可能留下在 DNS label 中编码数据的通道，优先具体业务 FQDN。
- DNS 也能传输数据。只允许到批准 resolver 的 UDP/TCP 53；额外管理 DoH/DoT 及直接 IP 出站路径；不要假定允许企业递归 DNS 就阻断了对外 DNS 隧道。
- 防 DNS rebinding/SSRF：连接时约束实际地址范围，防止允许主机名后来指向管理网、metadata、loopback 或 link-local。合法 RFC1918 服务可以按具体服务授权，不能一律视为恶意地址。
- 不 mount 宿主机 resolver 的管理 socket、D-Bus 或整个 `/run`。需要文件时生成 sandbox 专属配置，避免可写宿主机配置和过宽文件暴露。

NIST SP 800-81r3（2026）将 DNS 作为防御纵深和策略执行点，具体讨论 DNS 隧道、外部 resolver 绕过、查询审计和 SIEM 关联。[NIST DNS guide](https://nvlpubs.nist.gov/nistpubs/SpecialPublications/NIST.SP.800-81r3.pdf)

合规上不存在“on-premise 必须拒绝企业 DNS”或“mount resolver 就自动合规”的一般结论。应把批准上游、企业域不向公网 fallback、配置变更审批、策略版本、sandbox/session 归因、日志访问权限和保留期限做成可审计控制。DNS 日志可能包含敏感主机名，需按企业数据分类保护。具体法域、行业和合同要求须另行映射；NIST 指南本身不构成合规认证。

## Provider 限制

当前 OMA OpenSandbox 集成存在更基础的策略缺口：本地 runbook 明确写明 Environment 的网络/资源策略尚未映射到 `Sandbox.create`，Docker bridge 应作为受控 POC 或在计算宿主机实施网络策略。[OMA Linux runbook](async-sandbox-linux-runbook.md)；创建代码目前仅传连接、image、TTL 和 metadata。[OpenSandbox runner](../apps/sandbox-worker/src/opensandbox-session-runner.ts)

因此不能假定 OMA 的 `allowed_hosts` 已在此 provider 生效；企业 DNS 的启用应与实际 egress 强制控制一起交付。容器/进程隔离并不自动提供网络访问隔离。

OpenShell 的 DNS 是策略执行机制的一部分，不能当作普通 Docker resolver 配置处理。可访问的 v0.0.116 文档说明：只有批准的 TCP endpoint 能查询策略 DNS，返回 synthetic IP 并绑定真实目的地址，首次添加 TCP endpoint 可能需要重建 sandbox。[OpenShell v0.0.116 policy](https://docs.nvidia.com/openshell/v0.0.116/sandboxes/policies)

当前 latest 文档页面标为 v0.1.3，描述所有规则主机使用 placeholder IP、TTL 最多 30 秒、无 DNS search domain，并调整了启动基础设施行为。[OpenShell v0.1.3 network rules](https://docs.nvidia.com/openshell/latest/how-it-works/policies/network-rules)

上述行为存在版本差异，不能套用到 OMA 锁定的 OpenShell SDK 0.0.111，也不能从 SDK 版本推断远程 runtime 版本。应验证实际 gateway/runtime、compute driver 和有效策略。对这类 provider，优先配置 **执行上游解析的 supervisor/proxy 所在网络**，保留 sandbox 内 synthetic DNS，避免覆盖策略 resolver。

## 建议落地与验收

1. 管理员配置 deployment/environment DNS profile：批准 resolver、企业域条件转发、可选 search suffix、故障行为；管理员授权后新 sandbox 自动应用。
2. Provider adapter 分别实现 Docker 上游、CoreDNS 条件转发、OpenShell 策略 DNS；不支持的能力明确报错，禁止静默切换公网 DNS 或 host network。
3. 先在控制面、实际计算宿主机、sandbox、egress proxy 四处测量同一 FQDN，并比较短名、A/AAAA、UDP/TCP、NXDOMAIN/SERVFAIL/timeout 和访问策略拒绝日志。控制面宿主机并不必然是 remote sandbox 的宿主机。
4. 验收包括：批准企业 FQDN 可解析，HTTPS 的 TLS 信任和应用认证分别通过；未批准主机/端口及直接 IP 仍拒绝；企业名不上公网；split DNS 正确；resolver 故障按预期关闭；重启/迁移/策略撤销不丢控制；DNS 日志可关联 session。

推荐目标：**默认使用管理员批准的企业 DNS profile，同时持续保留 sandbox 的网络隔离和访问授权边界。**
