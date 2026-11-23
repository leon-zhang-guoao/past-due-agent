# Sandbox network policy 与 DNS Profile 的责任划分

状态：设计评估，未修改 runtime；调查日期 2026-10-10。本文修订此前 DNS proposal 中“默认将 OMA allowed_hosts 编译为 provider policy”的建议。OpenShell 引用最新 v0.1.3 文档；OpenSandbox 引用官方站点及 main 源码。实际部署需锁定 server、SDK、sidecar/supervisor 版本后验证，不能以最新文档证明已部署能力。

2026-10-12 补充：[Claude Managed Agents/OpenShell 边界与 DNS 分期](managed-agents-openshell-boundary-and-dns-rollout.md) 根据 Anthropic 官方共享责任文档明确：可先交付 OMA DNS Profile，后交付 OMA 的 provider 网络策略回读/绑定能力。前提是保留企业/provider 现有控制、验证 DNS 配置兼容，不因延期集成而放宽策略。本文较严格的策略准入属于可选产品安全要求，不是 Claude self-hosted 合同强制要求。

## 结论

推荐 on-premise 的默认模式为 **provider-managed network policy + OMA admission / observation**：企业管理员维护 sandbox provider 原生策略，provider 实际执行，OMA 绑定经过批准的策略并报告有效状态。OMA 不再默认把简单 allowed_hosts / MCP / package-manager 开关翻译成覆盖 provider 策略的请求。

但“完全由 provider 配置，OMA 只被动上报”有两个缺口：OpenSandbox 普通 Docker/Kubernetes 流程可能需要可信创建者提交 networkPolicy 才会安装 sidecar；OMA 必须拒绝缺失、不匹配或执行状态未知的必需策略。**规则所有权可以在 provider 管理员；配置运输、启动准入与状态验证仍属于集成职责。** 此结论是基于下述官方能力作出的架构建议，官方没有要求 OMA 必须使用某一种控制面。

DNS Profile 可以由 OMA Environment 统一选择和授权，但物理 resolver、网络路径及 provider 的可信解析链由 provider 管理员实现。两者不是完全独立：修改解析路径可能绕过域名策略或改变允许目的 IP，必须绑定和验证兼容性。

## 官方能力与边界

| 能力 | OpenSandbox | OpenShell |
|---|---|---|
| 创建时配置 | create.networkPolicy 设置单 sandbox 规则；server 管理 sidecar 镜像和 enforcement mode | --policy / OPENSHELL_SANDBOX_POLICY / image policy / restrictive default |
| 管理员策略 | egress 支持 deny.always 与 allow.always overlays | gateway 管理员可设置 global policy |
| 管理员与局部策略关系 | deny overlay 优先，随后 allow overlay，再到单 sandbox 规则；allow overlay 也能扩大权限 | global policy **替换** sandbox policy，并抑制附加 provider rules；不是自动取交集 |
| 运行时读取/更新 | egress GET /policy，SDK runtime methods；不同 backend 路由和证据强度不同 | policy get --base / --full；policy list 显示 revision 是否 Loaded |
| 语义粒度 | 主要为域名/IP 及 DNS / nft enforcement | binary + host/port，可叠加 REST/MCP 等请求检查 |

OpenSandbox server 文档说明普通 Docker/Kubernetes sidecar 仅在 create 携带 networkPolicy 时附加。因此只配置 [egress] image/mode 并不等于每个 sandbox 已被管控。pool 模式需要模板控制；Fast Sandbox 使用不同 handler，不能泛化普通 sidecar 流程。[官方 server 配置](https://github.com/opensandbox-group/OpenSandbox/blob/main/server/configuration.md)、[官方 egress](https://open-sandbox.ai/architecture/network/egress)。

OpenSandbox dns 模式只限制名字解析，不能覆盖通过其他方式获得的 IP；dns+nft 才增加数据包层限制。GET /policy 返回 policy 与 mode 信息，但基础规则快照不能自动证明 overlay、内核状态、外围防火墙全都有效；Fast Sandbox lifecycle GET 返回的是已提交 intent，而非 handler 已收敛证据。[egress API](https://github.com/opensandbox-group/OpenSandbox/blob/main/specs/egress-api.yaml)、[lifecycle API](https://github.com/opensandbox-group/OpenSandbox/blob/main/specs/sandbox-lifecycle.yml)。

OpenShell effective policy 包括 base policy 及附加 provider rules；这里官方的 provider 是凭据/模型等服务 provider，不能与本文 sandbox provider 混为一谈。读取 --full 和 Loaded revision 才接近实际执行状态。提交成功或本地 YAML hash 不证明已加载；网络更新会关闭已有连接，需安排变更窗口。[管理策略](https://docs.nvidia.com/openshell/how-it-works/policies/manage-policies)。

OpenShell global policy 可以落实管理员集中控制，但其覆盖语义也可能移除 workload 所需规则。若采用 base policy + 附加服务 provider 的模式，应审查全部有效规则。请求检查的 audit 模式允许违规请求通过，OMA 不应把它概括为“已阻断”。[policy overview](https://docs.nvidia.com/openshell/how-it-works/policies/overview)、[network rules](https://docs.nvidia.com/openshell/how-it-works/policies/network-rules)。

## 建议责任划分

| 责任 | 所有者 | OMA 行为 |
|---|---|---|
| 原生规则、企业安全底线、代理和外围网络 | 企业 provider 管理员 | 读取能力及有效状态，不静默放宽 |
| 批准哪些 Environment 能使用哪个策略 | OMA 管理员 | RBAC、策略绑定、审计、启动准入 |
| 创建时必须提交的原生策略 | 可信 worker adapter | 从管理员 registry 读取，按 provider contract 运输，不由 agent 任意编辑 |
| 已提交/已加载/验证结果 | provider + 可信 adapter | 分层报告，未知不显示为 enforced |
| DNS Profile 目录和 Environment 授权 | OMA 管理员 | 选择 profile ID/revision，并限制可使用的部署 |
| resolver / split DNS / 可信 DNS 代理落地 | provider 管理员 | 能力匹配、拒绝不支持的 profile、回读实际 binding |
| main-node 发出的 web_fetch/MCP 网络 | OMA 控制面部署管理员 | 独立实施控制；sandbox provider 无法覆盖这些连接 |

建议 Environment 新增 network_policy_source=provider_managed 与 network_policy_binding；Networking 页面以 provider 原生策略详情和验证状态为主。原有 allowed_hosts 等字段不能继续显示为此模式的强制控制；应停用并说明迁移行为，而不是悄悄叠加或删除用户配置。

保留未来可选 oma_managed 模式是合理的，但仅对能准确表达语义并经过测试的 provider 开放，不应以最小公共字段覆盖 OpenShell 的细粒度能力。

## 有效状态报告设计

下面是建议的 OMA report schema，不是现有 provider API；由可信 worker 通过已认证 provider 管理接口生成，不能相信 agent stdout。

```json
{
  "sandbox_id": "provider-object-id",
  "provider": {"kind": "opensandbox", "deployment_id": "corp-a", "version": "pinned"},
  "network": {
    "owner": "provider_admin",
    "binding_id": "corp-restricted",
    "desired_revision": "7",
    "observed_revision": null,
    "configured_policy_hash": "sha256:...",
    "observed_policy_hash": "sha256:...",
    "evidence_scope": "sidecar_base_policy",
    "enforcement_mode": "dns+nft",
    "status": "provider_reported",
    "overlays": {"coverage": "unknown"}
  },
  "dns": {"profile_id": "corp-dns", "desired_revision": "3", "observed_binding": null, "status": "unknown"},
  "observed_at": "2026-10-10T00:00:00Z"
}
```

status 应区分 configured / provider_reported / verified / unknown / failed / drifted；revision 不存在时保持 null，不制造回读版本。evidence_scope 标明 intent、base、effective 或额外 dataplane verification。hash 是身份对比工具，不是执行证明；应单独报告 admission verdict、过期时间和验证结果。

准入以管理员批准的 profile ID/revision 或策略快照，以及声明的必要能力为基础；不要求 OMA 通用地证明不同原生策略的集合包含关系。严格环境遇到 unknown/drifted 应拒绝新 workload；开发环境可显式允许运行，但必须显示未验证状态和审计记录。

OpenSandbox adapter 首先读取 SDK/API policy；若 SDK 丢弃 enforcement metadata，补用版本支持的管理 API。平台 overlays 缺少可信有效回读时应报告 coverage unknown，由 provider 管理员提供独立证据；不能把本地文件 hash 冒充实时状态。OpenShell adapter 回读 --full、revision Loaded 和 global 状态。两者均应运行批准/拒绝探针，并记录拒绝来源；探针只能证明采样场景，不证明所有规则。

## DNS Profile 的落地路径

Environment 引用管理员批准的 dns_profile_id/revision；profile 持有 provider deployment binding 和解析范围要求。resolver 端点、域条件转发、健康探针、失败行为可以作为受权限保护的配置；不向普通 Environment 用户开放 arbitrary host mount 或 unrestricted egress env。

OpenSandbox 的 DNS proxy 本身执行域名策略，因此 profile 应落在 **egress 的上游解析层**，保持 workload DNS 继续被策略代理拦截。当前先采用执行部署级企业 resolver/条件转发，再由 Environment 验证匹配；逐 sandbox 支持需核对版本及 server 注入契约，不能假设任意 env 都能传到 sidecar。[DNS proxy 源码](https://github.com/opensandbox-group/OpenSandbox/blob/main/components/egress/pkg/dnsproxy/proxy.go)、[server egress env 白名单](https://github.com/opensandbox-group/OpenSandbox/blob/main/server/opensandbox_server/services/constants.py)。

OpenShell 同样应配置可信 supervisor 的企业上游，不替换 workload 策略 resolver。最新 main/dev 架构将 workload DNS/TCP 通过受保护通道交给 supervisor；它与已发布 v0.1.3 的具体部署形态不能混用，必须按锁定版本选适配器。[官方 main architecture](https://github.com/NVIDIA/OpenShell/blob/main/architecture/compute-runtimes.md)、[dev architecture](https://docs.nvidia.com/openshell/dev/about/architecture)。

DNS profile 选择不自动授予内网连接。provider 还必须许可对应 host/port/IP、DNS 基础设施路径，并防止未授权 DNS/DoH 绕过；企业域失败不静默切换公共 resolver。控制面需要同企业服务解析时，应另行批准它的 DNS binding，而非复制整个 sandbox 权限。

## 最小实施顺序

1. 增加 provider capability discovery 和可靠 policy readback，先修正 UI 里的“已阻断”假象。
2. 增加 provider-managed Environment binding 与启动准入；OpenSandbox adapter 运输管理员原生策略，OpenShell 回读有效策略和加载状态。
3. 增加管理员 DNS Profile registry、Environment 选择及部署能力匹配；先做一个执行部署一个 profile。
4. 在真实 Linux 部署验证内部解析、允许/拒绝访问、裸 IP、DNS 故障、策略漂移和重启行为，之后才声明 enforcement verified。

本次没有现场部署验证。可行性判断来自官方 API/架构及本地集成调查；各 runtime 的安全证明需要真实版本、内核与部署拓扑证据。
