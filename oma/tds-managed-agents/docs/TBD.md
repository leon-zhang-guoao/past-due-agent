# OMA 项目 TBD 清单

状态：待设计/排期，不代表已授权实施或已经完成。按本次 sandbox 平台衔接核查建立；后续项目待办可以沿用本文件。现有背景证据见 [平台缺口核查](research/oma-isolated-sandbox-platform-gaps-2026-10-13.zh-CN.md)。

## 当前近期交付

当前近期范围收敛为 [组织级主用/备用企业 DNS](zh-CN/enterprise-dns-configuration.zh-CN.md) 与 **work 命令存储加密的小范围修复**。两项已有本地代码，尚未部署。完整秘密引用运输和正式产物回收延后：文本结果优先由 agent 读取文件并以 Markdown 返回。实际加密实现及部署限制见 [命令存储加密说明](zh-CN/work-command-storage-encryption.zh-CN.md)。原 DNS 和秘密/产物完整设计保留为后续参考，不代表当前全部实施。

## 平台衔接待办

| ID | 事项 | 当前基础与待补内容 | 排期触发/依赖 |
|---|---|---|---|
| TBD-SBX-001 | 工作区可靠恢复 | 已有 attach 和文件备份；按实际上报/确认的 sandbox_work_dir 打包与恢复，修正固定路径、失败继续空目录、保留与清理；明确文件恢复与进程恢复差异 | 要求 sandbox 丢失后无损续作；可复用产物传输，但不能把输出当工作区备份 |
| TBD-SBX-002 | Sandbox 出站凭据注入 | OMA 直接调用 MCP 的凭据路径已有；补 sandbox 内 git/curl/SDK/CLI 经可信代理使用 Vault 的授权、目标绑定和注入 | 需要 guest 直接访问私有服务；不属于 env_secret 传递修复 |
| TBD-SBX-003 | 通用真实能力与健康状态 | 已有注册、fingerprint、heartbeat；补实际配置/生效/观测语义、provider 主动健康检查、漂移与故障关联 | 多 provider 运维；近期只做三项功能必要的状态，不实现全平台探测 |
| TBD-SBX-004 | 结构化执行结果与实时输出 | timeout/取消已有；贯通 stdout、stderr、exit code、增量输出和取消完成状态 | 长任务、交互和诊断需要；产物分块传输属于近期，不等待通用 stdout streaming |
| TBD-SBX-005 | Memory 一致性与只读契约 | 下载/同步/CAS 已有；补跨 Session 更新语义、冲突可见性、最终同步结果；区分禁止写回和本地不可改 | 共享/敏感 Memory 场景；本地只读执行交给 provider |
| TBD-SBX-006 | GitHub Repository 输入资源 | schema 可表达；当前 external 链未找到 checkout 消费；补授权、commit 固定、物化或明确 unsupported | 自动获取代码仓库；认证与 TBD-SBX-002 组合评估 |
| TBD-SBX-007 | 执行规格、预算与配额 | worker concurrency/timeout 已有；补 deployment profile 请求、实际 CPU/RAM/storage 规格、租户/Session 活跃数准入 | 多租户容量治理；限制执行由 provider 提供 |
| TBD-SBX-008 | 原生网络策略状态及可选绑定 | provider 管理员维护规则；OMA 回读原生/effective policy、执行模式和 revision；按需要增加准入与选择 | DNS 之后逐 provider 做；不重建通用防火墙引擎 |
| TBD-SBX-009 | OpenShell DNS adapter | 通用 Profile 契约保留；接可信上游解析而非覆盖 workload 策略 DNS | OpenShell 实际版本/driver 资格验证 |
| TBD-SBX-010 | 逐 sandbox DNS 与更多 OpenSandbox runtime | 部署级 Profile 首期；后续支持原生 profile binding、Kubernetes/Fast Sandbox、search domains/IPv6 等 | provider 原生支持及安全验证，不假设任意 env 可传入 |
| TBD-SBX-011 | 执行池路由与控制面 DNS | 首期复用 Environment-worker 绑定；后续多部署路由，单独定义 main-node 自身的 DNS/网络配置 | 多 DNS Profile/多池或控制面内网服务需求 |
| TBD-SBX-012 | 正式产物回收 | 按投入产出比暂缓；文本优先 Markdown 返回。原始 PDF/图片/视频或批量文件确有交付需求时，再评估显式下载与自动回收 | 真实二进制产物需求；不假设 OMA 与 sandbox 同宿主机 |
| TBD-SBX-013 | 完整秘密安全传递 | 先加密持久化 work command；引用读取接口、原生 env 注入、operation 秘密版本及强治理后续实施 | 存储加密之外的 provider/API/日志保护需求 |
| TBD-SBX-014 | 完整 OMA DNS Profile 治理目录 | 三表版本目录、细粒度授权、binding lifecycle 等完整方案先保留设计，部署级支持优先 | 多套 DNS 配置、多环境共享授权或多 provider 真实需求 |

## 范围说明

- 底层网络强制执行、容器/VM 隔离、cgroup、运行时加固和 provider 原生 snapshot 交给 provider/企业基础设施，不作为 OMA 近期实现清单。
- 镜像本身、应用测试流程、文件安全扫描等其他项目的研究/需求文档仍按各自范围维护；本次不把它们合并成 sandbox provider 接入义务。
- 状态默认 `TBD`，开始实施时应补 owner、关联设计/PR、验收条件和完成证据；没有验证结果不得改为 done。
