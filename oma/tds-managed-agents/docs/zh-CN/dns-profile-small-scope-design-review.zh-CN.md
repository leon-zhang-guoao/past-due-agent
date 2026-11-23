# DNS Profile 小方案设计审查

日期：2026-10-13。对象：最新讨论的部署级 DNS 登记、Environment 绑定、worker 匹配和 sandbox 解析检查。此文是设计审查，不代表 DNS runtime 已实现或现场已验收。

## 结论

方向可行，但四步流程还不足以作为直接编码的完整规格。需要补齐身份固定、执行链校验、升级处理和探针失败语义；这些可以在小范围内解决，不需要恢复三表治理目录、通用网络策略或所有 provider adapter。

DNS 配置仍由企业管理员在实际 OpenSandbox 执行部署维护。OMA 管理使用要求与观测。选择 Profile 表示“要求使用这个已配置的部署 DNS”，不会改变该部署的 resolver。

## 发现与修正

### 1. P1：标识相同不证明实际 DNS 生效

worker 的 DNS 标识是部署管理员声明。即使 `corp-dns` 完全匹配，Docker、集群或 egress resolver 仍可能配置错误或发生漂移。一个域名查询成功也不能证明所有企业域名可用、上游身份正确或没有公共 DNS fallback。

修正：声明匹配和解析观测分开显示。观测注明 sandbox ID、generation、检查定义、时间及结果；UI 使用“声明匹配／解析检查通过”，不称为“企业 DNS 已强制执行”或“网络已验证”。部署侧的上游与故障回退控制单独验收。

### 2. P1：只保存 Profile ID 会使 Session 要求漂移

目前 Session 可以保存 Environment snapshot，但 runtime profile 实际从 Environment 当前 worker binding 解析。仅存名称或 ID，管理员复用该 ID 修改配置后，旧 Session 可能使用新部署或新检查定义。部署级 resolver 本身也可能影响多个 Environment 和已有 sandbox；保存版本不能冻结实际基础设施。

证据：[runtime 解析](../../apps/main-node/src/index.ts)、[Environment remote provider](../../apps/main-node/src/lib/remote-sandbox-provider.ts)、[Session snapshot](../../packages/http-routes/src/sessions/index.ts)。

修正：最小固定引用包含 deployment_id、profile_id 和配置 revision。Session 保存具体引用及检查定义或其固定目录版本。可以先使用管理员部署配置目录，不要求新治理表。要求变化时旧 Session 不自动采用新版本；若共享部署无法继续满足旧要求，应报明确不匹配并安排维护。若需同时服务两套 DNS，应准备两个真正独立的执行部署。

### 3. P1：仅 Session 创建时匹配会被排队、重连和复用绕过

当前 poll 绑定 runtime fingerprint；remote create 派发后，worker 才调用 OpenSandbox。remote attach 当前直接建立 executor；OpenSandbox create 也有按 Session/generation 查找既有 sandbox 的复用路径。创建时一次检查无法覆盖排队期间 binding reset、换 worker、attach 或重复 create。旧 worker 还可能忽略仅新增到 metadata 的 DNS 字段。

证据：[worker poll](../../apps/main-node/src/routes/environment-work.ts)、[remote create/attach](../../apps/main-node/src/lib/remote-sandbox-provider.ts)、[OpenSandbox runner](../../apps/sandbox-worker/src/opensandbox-session-runner.ts)。

修正：固定要求进入 work 的编解码合同和 managed handle。main-node 派发及 worker 执行前核对身份；create、attach、reuse 都核对同一要求。Profiled work 只派给明确支持新合同的 worker，不能以同名字段存在作为旧 worker 可处理的证明。destroy、interrupt 等清理路径保持可执行。

### 4. P2：探针作为无限期健康门禁会放大 DNS 故障

若每次 bash/file 操作前探测 DNS，增加延迟和 resolver 负载；若任何失败都禁止 sandbox 使用，一次 DNS 超时会阻断本地计算、文件读取甚至清理。复用旧成功结果作为当前健康状态则会隐藏故障。

修正：首版在新 sandbox 准备阶段检查一次，attach/reuse 按明确触发规则重新检查，提供管理员手动重查；不在每次工具调用前查询。每次检查有固定总超时和有限重试。初次未通过时不启动 agent，显示可重试的准备失败，并明确 sandbox 保留期限和清理规则；已运行 sandbox 不因一次观测失败被自动销毁。历史结果只表示过去那次检查，不作持续健康承诺。

### 5. P2：检查实现与实际应用解析可能不一致

直接向指定 DNS IP 执行 `dig @IP` 绕过 sandbox 默认解析路径。`getent` 使用应用常用的 NSS 路径，但可能从 hosts 或缓存得到结果，不能单独证明查询经过 DNS 上游。镜像也未必有 dig/getent/Python。固定单个预期 IP 会因企业轮询地址变更产生误报。

修正：首版限定受支持 OpenSandbox runtime/镜像与一个明确的探针执行依赖；检查管理员批准的 FQDN，验证非空结果及允许地址集合或 CIDR。探针执行应用默认解析路径，报告实际检查方式；上游确认属于部署验收。参数结构化校验、命令安全引用、输出及超时有界；不接受任意用户 shell 命令。首版声明 FQDN 支持范围，短 hostname/search domain 另行验收。

### 6. P2：新 capability 会触发现有 fingerprint 锁定与共享升级影响

worker capabilities 参与整个 runtime fingerprint。现有绑定只允许明确列出的字段新增，已有值变化仍拒绝。加入 DNS 声明可能让升级后的 worker 无法 poll；reset binding 后新 worker 先到先绑定，也不能代表旧 Session 的 DNS 要求得到满足。把检查时间和结果放进 fingerprint 更会不断触发冲突。

证据：[worker capabilities](../../apps/sandbox-worker/src/capabilities.ts)、[runtime binding](../../apps/main-node/src/lib/environment-worker-registry.ts)。

修正：静态声明参与身份匹配；检查结果及时间独立保存。明确允许旧无 DNS 环境的兼容新增，但 Profiled Session 必须要求新版 worker；变更已绑定 DNS 值使用受控维护流程。维护范围覆盖共享 OpenSandbox 部署的相关 Environment，不能通过新增 worker 进程假设已形成新 DNS 执行池。

### 7. P2：Profile 管理权限和旧设计范围仍未收敛

最新小方案省略了具体 Profile 登记位置与权限；如果通用 Environment config 接受任意 profile/check，普通用户或 API key 就可能绕开管理员定义。旧设计正文还写着 P0–P5 有效、完整秘密运输与产物回收在本期，与顶部最新范围矛盾。

修正：首版目录由 OMA 部署管理员配置；跨 tenant 使用必须由管理员明确授权，不能仅凭猜中 ID 引用。Environment 选择限制为本 tenant 可用项；DNS 配置更新沿用明确的管理权限。无 DNS 要求的旧环境保持兼容；OpenShell/Quick Start 等未支持 provider 对显式 DNS 要求返回不支持，不静默忽略。正式实现规格独立收敛，旧方案标记历史参考。

## 修正后的小范围实施顺序

1. 确定管理员目录的配置方式、固定引用、权限、错误码和验收范围；首期仅一个已验证的 OpenSandbox runtime。
2. 接入 Environment 选择与 Session snapshot，完善 work 编解码、worker 能力要求及 create/attach/reuse 校验；同时保证清理路径不受 DNS 健康门禁影响。
3. 实现有界解析检查及观测展示，保存明确的执行上下文，完成旧 worker 和旧环境兼容验证。
4. 在实际 OpenSandbox 部署验收解析、连接、失败恢复、共享配置变更与不同宿主机拓扑。

无需将 resolver 下发、网络策略编译、持续健康监测或多 provider 调度纳入这个首版。完成以上缺口后，小方案足以支持少量部署使用固定企业 DNS 的场景。
