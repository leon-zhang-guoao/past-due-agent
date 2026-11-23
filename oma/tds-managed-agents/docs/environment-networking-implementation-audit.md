# Environment Networking 实现核查

日期：2026-10-10。范围是当前 checkout 的静态代码路径和现有测试阅读；未连接部署环境、未执行真实网络探测。本文区分配置保存、工具检查、provider 外部强制执行。

后续设计更新：[策略归属评估](sandbox-network-policy-ownership-assessment.md) 推荐 self-hosted 环境由 provider 管理员维护原生策略、OMA 负责绑定/准入/实际状态回读。本文实现现状结论不变；后续设计以新评估为准，下面的 Environment 策略编译路线保留为先前提案。

## 结论

Networking UI 并不是当前所有 sandbox 都已执行的网络策略。main-node/on-premise 的缺口已确认；Quick Start 也未实现这组限制；Cloudflare 有 `web_fetch` 起始 URL 的工具级检查，但未发现 Environment 配置驱动的全面 sandbox egress 强制执行。两项 Allow 开关目前只有保存/展示，没有执行消费者。

| 配置/执行路径 | 已存在行为 | 未实现或不能据此保证的行为 |
|---|---|---|
| Environment UI/API | 存储 type、allowed_hosts、两项 Allow 标志 | schema 保存不等于网络隔离 |
| Cloudflare 默认工具路径 | 传入 environmentConfig，web_fetch 起始 URL 域名检查 | bash/curl、任意进程 egress、跳转目标及 IP 安全检查 |
| main-node 默认工具与进程内委托 | 共用 buildTools，但没有传 environmentConfig | 连现有 web_fetch 检查也未激活 |
| Quick Start | local_subprocess，使用执行宿主机的网络条件 | Environment Networking 强制执行 |
| on-premise OpenSandbox | 创建 isolated 容器，生命周期/文件/exec 已接通 | 创建请求未传 networkPolicy/DNS profile |
| on-premise OpenShell | CLI/SDK 可传 worker 管理的独立 provider policy | 未把 Environment Networking 编译成该 policy |

不能用这份静态核查否定部署方额外配置的防火墙、企业代理或 provider policy。那些控制可能存在，但不是 UI 这组字段自动生效的证据。

## 从 UI 到执行的证据

1. [EnvironmentConfig 类型](../packages/api-types/src/types.ts) 的 networking 包含四个字段；无 DNS 配置。
2. [EnvironmentDetail](../apps/console/src/pages/EnvironmentDetail.tsx) 的保存逻辑用 buildNetworking 生成 config.networking；unrestricted 时去掉 allowed_hosts，但保留两个布尔值。[Runtime summary](../apps/console/src/pages/environment-runtime-capabilities.ts) 直接根据布尔值显示 Allowed/Blocked，没有强制执行状态证据。
3. [Node Environment routes](../apps/main-node/src/routes/environments.ts) 保存 config；更新路径没有专用 Networking 验证/编译。Quick Start 配置被禁止修改。
4. [Quick Start seed](../apps/main-node/src/lib/quick-start-environment.ts) 仅创建 type=local_subprocess、kind=built_in、default=true，没有 Networking 或 DNS 策略。
5. [共享 buildTools](../apps/agent/src/harness/tools.ts) 唯一读取 allowed_hosts 的执行逻辑在 web_fetch（约 1087 行）：仅 limited 检查 hostname 等于条目或以 `.`+条目结尾。`example.com` 实际允许该域及所有子域，不是精确主机许可。随后直接 fetch 的 redirect=follow 和 fallback curl -L 都未逐跳重新检查。未发现该字段用于 DNS rebinding 或目的 IP 约束。
6. [CF SessionDO](../apps/agent/src/runtime/session-do.ts) 获取 Environment config 并传入 buildTools（主运行路径、工具确认和进程内委托路径）。这是工具层策略接线，并非容器网络策略。
7. [Node index](../apps/main-node/src/index.ts) 的 buildTools 调用（约 1594 和 1764 行）没有 environmentConfig。prepareSandbox 读取 Environment 的 packages，但不处理 networking。
8. [CF sandbox outbound context](../apps/agent/src/runtime/sandbox.ts) 只传 tenantId/sessionId；[outbound handler](../apps/agent/src/oma-sandbox.ts) 查找凭据并转发，未消费 Networking。凭据注入机制不能视为域名授权防火墙。
9. [RemoteSandboxProvider](../apps/main-node/src/lib/remote-sandbox-provider.ts) 创建队列仅传 provider、generation 和 image metadata。[SandboxCreateWorkData](../packages/execution-plane/src/types.ts) 没有网络 profile 快照或 hash。worker 的 [OpenSandbox SDK client](../apps/sandbox-worker/src/opensandbox-session-runner.ts) 创建仅传 connectionConfig、image、timeoutSeconds=null、metadata。
10. Node 默认 OpenSandbox runtime profile 明确设置 networkPolicy=false；OpenShell=true 指 provider 能力/独立策略，不能证明 Environment Networking 已被编译。详见 [Node index](../apps/main-node/src/index.ts)、[OpenShell SDK provider](../apps/sandbox-worker/src/openshell-sdk-provider.ts) 和 [CLI adapter](../packages/sandbox/src/adapters/openshell.ts)。

全仓搜索 `allow_mcp_servers` / `allow_package_managers` 的可执行代码命中限于类型、UI 和展示；未找到 MCP 主机展开或包管理器 endpoint 授权消费者。现有 [Networking limited mode 单元测试](../test/unit/implementation.test.ts) 是手动传 environmentConfig 给 buildTools 的 web_fetch 测试；[Environment API 测试](../test/integration/features.test.ts) 等验证保存/读取，不能证明 Node 接线或容器 egress。

## 从现有入口演进的建议

保持 Environment Networking 作为用户意图入口，加入管理员可选择的 DNS Profile 引用，而不是让普通 Session/agent 提供任意 resolver 或宿主机挂载路径。OpenSandbox 首期把有效网络规则及 DNS Profile 一起编译、验证并传入创建请求，设计详见 [OpenSandbox DNS Profile 方案](opensandbox-dns-profile-proposal.md)。

必须明确两个 Allow 标志语义：在 limited 下表示自动增加批准的 MCP/包源 endpoint；false 表示不自动增加，不应推断其覆盖 explicit allowed_hosts。unrestricted 若定义为允许所有业务目的地，则两项开关不会额外缩小它，应禁用或说明。若产品希望 false 成为显式拒绝，需要另设优先级并声明兼容变化。

MCP 由 agent/session 配置决定，不能把某 Session 的 MCP host 许可加入整个 Environment 的共享放行规则。包源包括企业镜像、下载/CDN/跳转主机，不能简单允许 pip/npm 命令或全部 Internet；构建期和运行期分开授权。

仅给 sandbox 配置 DNS 不会修复 main-node 自身执行的 web_fetch 或 MCP 请求：这些路径从控制面发起，需要对应控制面企业解析条件和独立访问授权。共享配置应由各执行点消费，不能让工具检查替代外部网络强制执行。

## 推荐交付顺序

1. UI 区分 requested、supported、applied、verified，删除无证据的 Blocked 表述；未知状态不能显示 Enforced。
2. 确定主机/子域匹配语义、两个开关、unrestricted 的安全基础限制，以及管理员 DNS Profile 的授权边界。
3. OpenSandbox adapter 接入 DNS+networkPolicy，先验证 pinned SDK、server、egress image 组合，limited 缺能力时拒绝创建。
4. 创建 work 携带受信编译结果及配置 revision/hash；worker 回报应用结果。复用、迁移、撤销策略时检查 hash，无法原子更新则重建。
5. main-node 工具层补接同一有效策略；逐跳检查重定向和实际目的地址，分别覆盖控制面 MCP 及 sandbox 网络请求。
6. 实际验收使用 bash/curl/直接 IP/替代 DNS 的负向探测，验证 internal FQDN、上游故障和不同租户；保存配置的测试不能代替这些验证。

本次仅新增评估/方案文档，没有修改 runtime、UI 或公共包。
