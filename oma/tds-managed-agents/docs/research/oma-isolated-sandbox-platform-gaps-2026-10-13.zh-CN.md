# OMA isolated sandbox 平台衔接缺口核查

排期更新：DNS Profile、秘密安全传递、产物回收纳入 [近期实施范围](../zh-CN/dns-profile-design-and-implementation-plan.zh-CN.md)；其余事项统一进入 [项目 TBD](../TBD.md)。本文是问题证据，不代表所有优先级都进入本期。

核查日期：2026-10-13。范围：main-node external execution plane、OpenSandbox/OpenShell worker；源码静态核查，未在部署中执行故障、权限或性能测试。Provider 自身的容器隔离、防火墙、DNS 引擎与资源限制执行，不作为 OMA 缺失功能。

## 已有基础，不能当作缺失

已有 Environment/worker 注册与能力 fingerprint、租约队列、sandbox generation 和 attach、idle/delete 调度、exec timeout 与取消、session/skill 快照、文件读取/上传、memory materialization 和 CAS reconciliation。main-node MCP proxy 已实现 authenticated routing，使用 session snapshot、vault 凭据和 MCP tool policy。参见 [apps/main-node/src/routes/mcp-proxy.ts:7](../../apps/main-node/src/routes/mcp-proxy.ts)、[apps/sandbox-worker/src/capabilities.ts:62](../../apps/sandbox-worker/src/capabilities.ts)、[apps/main-node/src/lib/remote-sandbox-provider.ts:337](../../apps/main-node/src/lib/remote-sandbox-provider.ts)。

## P0：凭据代理与秘密运输

### 1. Vault 到 guest HTTP/CLI 流量的安全注入未接通（需要 guest 私有服务时优先）

main-node 的 `OmaVaultResolver` 旁明确注明未来 Node outbound proxy，并以 `void _capResolver` 结束。RemoteSandboxExecutor 没有 `setOutboundContext`；orchestrator 只在方法存在时安装 outbound。即 Vault/MCP 控制面注入存在，但 guest 中 curl、git、gh 等流量没有对应 OMA vault transport integration。

证据：[apps/main-node/src/index.ts:5104](../../apps/main-node/src/index.ts)；[apps/main-node/src/lib/remote-sandbox-provider.ts:337](../../apps/main-node/src/lib/remote-sandbox-provider.ts)；[packages/sandbox/src/orchestrator.ts:162](../../packages/sandbox/src/orchestrator.ts)。[packages/api-types/src/types.ts:1226](../../packages/api-types/src/types.ts) 已将旧 command_secret 改为 cap_cli，说明设计期望 token 保留在可信代理，不能用 guest 全局环境变量填补这个缺口。

OMA 应负责 session/vault 授权、代理请求身份、凭据选择和轮换、精确目标绑定及脱敏审计；provider 应负责可信代理的可达性、证书安装和不可绕过的出站路由。第一版可明确报告 vault-outbound unsupported，而非假定 Vault 挂载后自动可用。

### 2. env_secret 通过 remote exec 命令重新落入普通 work metadata

registry 从独立 secret store 读取 env/env_secret；remote `setEnvVars` 缓存值；`withEnv` 将其展开为 `export NAME='value'; command`；enqueueSandboxExec 将整个命令保存到 `oma.sandbox.command`。工作表使用普通 `metadata_json`。

证据：[apps/main-node/src/registry.ts:568](../../apps/main-node/src/registry.ts)、[apps/main-node/src/lib/remote-sandbox-provider.ts:458](../../apps/main-node/src/lib/remote-sandbox-provider.ts)、`:573`、[packages/execution-plane/src/environment-work-service.ts:149](../../packages/execution-plane/src/environment-work-service.ts)、[packages/db-schema/src/node-sqlite/execution-plane.ts:19](../../packages/db-schema/src/node-sqlite/execution-plane.ts)。

这是已经存在的 transport integration，不是缺少 env resource。但秘密从专门加密存储进入普通执行元数据，应优先修正：命令与 secret references 分离，按租约/操作授权读取短寿命加密 envelope，限制恢复、查询和日志泄露。env_secret 本身明确允许 guest 使用，不能宣称它具有 Vault 的“秘密不进入 sandbox”保证。暂未验证实际部署存储层是否另有透明加密。

## P1：真实能力和运行状态

worker 上报包括 image/path、memory mode、outputs mode、OpenShell policy file hash；没有 guest outbound proxy、provider/server version、native enforcement mode、资源限制的实际回读等信息。main-node defaultExternalSandboxProfile 把 OpenShell networkPolicy 静态设为 true、OpenSandbox false；这不是逐 sandbox 生效验证。orchestrator 以方法存在判断能力，`enforceReadOnlyMemory` 也只是 presence probe。

证据：[apps/sandbox-worker/src/capabilities.ts:4](../../apps/sandbox-worker/src/capabilities.ts)、`:62`；[apps/main-node/src/index.ts:857](../../apps/main-node/src/index.ts)；[packages/sandbox/src/orchestrator.ts:142](../../packages/sandbox/src/orchestrator.ts)。

OMA 应统一能力声明、要求匹配与状态语义：supported/unsupported/unknown，configured/applied/observed；保留 provider 原生详情及时间，不把声明等同于有效控制。无需先建通用 network policy 编辑器。

Remote health 基于 OMA 最新 live record 的 running 状态判断，没有在该 health 方法主动查询 provider。worker/operation 日志和进度存在，但应补充 provider health observation、故障分类和 session-work-operation-sandbox 关联诊断。

证据：[apps/main-node/src/lib/remote-sandbox-provider.ts:284](../../apps/main-node/src/lib/remote-sandbox-provider.ts)；[apps/sandbox-worker/src/index.ts:76](../../apps/sandbox-worker/src/index.ts)、`:92`。

## P1：资源预算与 runtime admission

当前 OpenSandbox create 传 image、metadata、timeoutSeconds:null；未传 CPU/RAM/storage request。worker 有 work concurrency，exec 有 timeout，不能因此宣称 OMA 完全没有资源控制；但尚未见 Environment 预算到原生 create resource request 的端到端映射、tenant/session 活跃 sandbox 配额、应用后资源规格回报。Provider 可使用自己的默认限制，因此缺口是 OMA 编排/治理的预算与准入，不是 cgroup 引擎。

证据：[apps/sandbox-worker/src/opensandbox-session-runner.ts:128](../../apps/sandbox-worker/src/opensandbox-session-runner.ts)；[apps/sandbox-worker/src/index.ts:99](../../apps/sandbox-worker/src/index.ts)；[apps/main-node/src/lib/remote-sandbox-provider.ts:711](../../apps/main-node/src/lib/remote-sandbox-provider.ts)。

OMA 可以先支持请求 profile/ref、有效规格上报和并发/活跃数准入，再按 provider 扩展。不要未经检查覆盖 provider 管理员既有资源配置。

## 其他经核查的衔接事项

- Session outputs 在 external worker capability 中明确 unsupported，需要 OMA 补文件从 sandbox 回收并登记、artifact ownership/download 现有接口衔接及 cleanup。平台 outputs 目录/API 已有，缺的是 external 回传链；不需要重建整个 Files 模块。已存在普通 file read/write 不等于 Files panel contract。证据 [apps/sandbox-worker/src/capabilities.ts:79](../../apps/sandbox-worker/src/capabilities.ts)、[apps/main-node/src/index.ts:3829](../../apps/main-node/src/index.ts)。
- GitHub repository 资源在 API schema 中可表达，但对 registry、orchestrator、execution-plane、两家 worker 的定向搜索未找到 clone/checkout 消费链。可标记当前 external 路径未找到实现，避免把全平台所有路径笼统称为不支持。证据 [packages/api-types/src/types.ts:1306](../../packages/api-types/src/types.ts)。
- 原生 stdout/stderr/exit code/progress 到 OMA 的结构化映射、二进制下载和流式输出存在缺口；取消已实现，不应列为缺失。
- Checkpoint、workspace backup 和 memory 已有实现，具体剩余问题见下面。

## 已有但需要补齐的可靠性与结果链

### 工作区恢复（P1）

NodeWorkspaceBackupService 已接入 orchestrator（[apps/main-node/src/index.ts:731](../../apps/main-node/src/index.ts)），不能因为 remote provider checkpoint 返回 null 就说没有备份。当前 tar/untar 固定 `/workspace`，但实际工作目录应以 sandbox runtime 上报并确认为准；`/sandbox` 和 `/workspace` 都不能作为通用假设。restore 失败记录 warning 并继续空工作区；备份 TTL 有元数据，清理任务注释说明尚未接通。

证据：[apps/main-node/src/lib/node-workspace-backup.ts:173](../../apps/main-node/src/lib/node-workspace-backup.ts)、[packages/sandbox/src/orchestrator.ts:186](../../packages/sandbox/src/orchestrator.ts)、[apps/sandbox-worker/src/capabilities.ts:60](../../apps/sandbox-worker/src/capabilities.ts)。OMA 应用实际 workspace 路径打包/恢复，声明恢复级别和失败行为，补重建验收、保留/清理策略。Provider 原生 snapshot 可暂不实现；应用文件级恢复保证不能交给 event log 代替，备份也不恢复进程状态。

### Memory 一致性与只读承诺（P2，按敏感性上调）

remote mountMemoryStore 已下载内容，exec/write 后用 hash、CAS 更新/新增/删除；不是缺失 Memory 支持。实现采用本地 synchronized copy，不能等同于实时共享文件系统。其他 Session 修改后该副本的更新语义、CAS 冲突处理和最终同步状态需要可观察与验收。只读通过 chmod a-w 并跳过写回，返回 readOnlyEnforced=true；这不能单独证明任意/root sandbox 进程都无法修改本地副本。

证据：[apps/main-node/src/lib/remote-sandbox-provider.ts:518](../../apps/main-node/src/lib/remote-sandbox-provider.ts)、`:615`，[packages/sandbox/src/orchestrator.ts:142](../../packages/sandbox/src/orchestrator.ts)。真正文件系统只读强制由 provider 提供；OMA 应请求适配、回报真实模式，并区分“禁止写回 canonical store”和“本地内容不可修改”。

### 执行结果与二进制运输（P2；outputs 可先交付）

OpenSandbox 连接已有 SDK interrupt 与 timeout。runOpenSandboxCommand 在完成后返回 stdout；成功时的 stderr 未进入这个返回字符串。操作结果表使用 ok/resultText/errorText，没有独立 exit_code 或 incremental stdout/stderr 结构。Remote readFileBytes 通过 exec/base64 传输，已有二进制能力但没有专用流式 artifact 通道。

证据：[apps/sandbox-worker/src/opensandbox-session-runner.ts:249](../../apps/sandbox-worker/src/opensandbox-session-runner.ts)、[apps/main-node/src/lib/sandbox-operation-store.ts:3](../../apps/main-node/src/lib/sandbox-operation-store.ts)、[apps/main-node/src/lib/remote-sandbox-provider.ts:480](../../apps/main-node/src/lib/remote-sandbox-provider.ts)。OMA 应保留原生结果语义、流进度和可诊断取消结果；小文件读写不代表大型视频、trace、报告或 tar 已有可靠传输。按用例设置长度/大小上限、校验与分页/分块，避免借命令输出承载无界 base64。

## 建议交付顺序

1. 秘密 transport 修复及 guest Vault 能力明确化。
2. DNS Profile 与通用 capability 状态契约；external outputs 和缺失的 GitHub 输入资源 materialization（普通文件输入已完成）。
3. 恢复可靠性、结构化操作结果及主动健康诊断。
4. 资源预算/配额和原生网络策略状态集成。

网络防火墙、隔离强度、底层 snapshot、企业 resolver 和镜像安全扫描执行可以继续由 provider/企业运维提供；OMA 只补授权、绑定、结果运输和可靠状态表达。
