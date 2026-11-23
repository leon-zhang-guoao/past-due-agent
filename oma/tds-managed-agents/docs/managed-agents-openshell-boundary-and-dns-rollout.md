# Claude Managed Agents / OpenShell 边界与 DNS 分阶段实施

核查日期：2026-10-12。结论来自官方文章、产品文档和 cookbook；本文没有验证实际部署。以下 OMA 方案是设计建议，不能当作 Anthropic 的产品承诺。

## 官方边界

用户提供的文章已更新并更名为 “A new approach to agent security with Claude Managed Agents and NVIDIA”。其架构方向是 brain / hands 分离：agent loop 在 Anthropic，执行环境在企业控制的基础设施；OpenShell 给执行层增加独立强制控制。[文章](https://claude.com/resources/articles/giving-companies-more-control-over-their-ai-agents-with-nvidia)

这是一篇架构公告，不是完整集成规范；“每个动作”“所有数据留在 perimeter”等表述必须用技术文档细化。

| 层 | 官方职责 | 对 OMA 的启示（建议） |
|---|---|---|
| Managed Agents 控制面 | 编排、上下文、恢复，session / work queue 的完整性与多租户隔离 | OMA 管 agent/session、执行分派、工具配置与业务授权 |
| 企业自托管执行层 | 镜像、运行时、工作负载隔离、VPC/firewall 出站控制、密钥管理与本地数据生命周期 | provider 管理员维护实际安全边界 |
| OpenShell | 根据原生 policy 执行网络连接和请求检查、记录决策 | OMA 不必重造 OpenShell policy 引擎 |
| worker / adapter | 领取 work、在本地执行 shell/file 操作、返回工具结果 | 可信适配层连接 OMA 协议与 provider 生命周期 |

控制面与企业执行层责任见 [Security model](https://platform.claude.com/docs/en/managed-agents/self-hosted-sandboxes-security)。网络 policy 有 binary、host、port 和协议检查等维度；请求检查的 `audit` 默认值不代表阻断，需要区分 `enforce`。[OpenShell Network Rules](https://docs.nvidia.com/openshell/how-it-works/policies/network-rules)

自托管模式仍将工具输入和输出送往 Anthropic；被工具读取并返回的文件片段会进入模型上下文。不能把“原始文件和执行网络留在企业”解释成“任何内容都不离开企业”。Skills 与 memory stores 也仍由 Anthropic 托管。[Self-hosted sandboxes](https://platform.claude.com/docs/en/managed-agents/self-hosted-sandboxes)

另有两条独立路径：内建 `web_search` / `web_fetch` 在 Anthropic 服务器执行，自托管网络配置不限制它们，需工具级域名规则；远程 MCP / MCP tunnels 也不能仅凭 sandbox egress 判断。[Web restrictions](https://platform.claude.com/docs/en/managed-agents/tools-web-restrictions)、[MCP 与自托管边界](https://platform.claude.com/docs/en/managed-agents/self-hosted-sandboxes#self-hosted-sandboxes-and-mcp-tunnels)

官方部署文档支持 host poller 为每个 work item 启动独立 sandbox；cookbook 提供 worker 示例，但不是自动实施网络隔离的保证。[Deploy workers](https://platform.claude.com/docs/en/managed-agents/self-hosted-sandboxes-workers)、[官方 cookbook](https://github.com/anthropics/claude-cookbooks/blob/main/managed_agents/self_hosted_sandboxes/docs/usage-guide.md)

## 是否必须由 OMA 配置 provider 网络策略

不必须。上述责任模型支持企业管理员在 provider / 防火墙层配置策略，OMA 使用执行环境并展示 provider 状态。官方资料没有要求控制面必须把统一 `allowed_hosts` 编译到每个 provider。

对 OMA，策略绑定准入、effective-policy 回读、revision 漂移检查是可选的企业产品增强，不是本次资料证明的 Claude Managed Agents 协议义务。仅提供状态展示也可以成立，但必须把配置声明、实际生效、未知状态区分开。

策略规则的编辑者与执行者也不同：管理员可以在 OMA 或 provider 管理界面编辑，最终执行仍由 provider 完成。优先保留原生表达力，后续可以先做 provider-managed 状态，再决定是否增加 OMA 的策略选择与下发。

## DNS Profile 可以先实施

可以先做 DNS Profile，后做 OMA 网络策略集成；没有必要把两个功能作为同一交付门槛。这里推迟的是 OMA 对策略的管理支持，不能把企业既有隔离、出站和敏感目的地址控制一并推迟。

第一阶段建议：

1. OMA 管理批准的 DNS Profile 目录、Environment 使用授权和 revision；首期 profile 可绑定 provider 执行部署，不承诺所有 provider 逐 sandbox resolver。
2. provider adapter 仅通过受支持的可信解析层应用 profile，保留原生策略 DNS 与 proxy；OpenShell workload resolver 不能被企业 `/etc/resolv.conf` 直接替代。
3. profile 不自动增加网络 allow rule；解析成功、连接允许和服务认证仍是三个判断。
4. 验证批准企业域解析、split DNS、失败行为、隔离保持和已有 deny 用例；企业域失败不静默落到公共 resolver。
5. 上报 applied / unsupported / failed、部署与 revision；未接入网络策略的 UI 明确显示 provider-managed 或 unknown，不能显示 OMA `limited` 已执行。

OpenShell 为 policy 域名返回 placeholder DNS 地址，不使用 search domains；应使用策略中准确的 FQDN。DNS Profile 对它可能只是 trusted resolver 部署绑定，不一定是逐 sandbox 的参数。[OpenShell DNS 行为](https://docs.nvidia.com/openshell/how-it-works/policies/network-rules#allow-native-tcp)

DNS 改变可能让既有 exact-host 规则首次获得企业私网地址，这会改变实际可达性，仍需联合验收；但不要求先完成 OMA 策略编辑器或跨 provider 的统一规则模型。[目的地址限制](https://docs.nvidia.com/openshell/how-it-works/policies/network-rules#restrict-destination-addresses)

第二阶段再按 provider 接入原生 policy 身份、effective policy、执行模式与 revision；第三阶段按需求增加策略绑定准入或下发。main-node 自身工具流量需要单独决定 DNS 与网络控制，不由 sandbox provider 自动覆盖。
