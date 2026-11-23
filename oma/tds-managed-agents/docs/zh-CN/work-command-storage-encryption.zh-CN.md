# Work 命令存储加密：小范围修复

状态更新（2026-10-14）：用户已报告部署完成；尚未读取现场数据库确认密文或历史迁移结果。部署后按 [实施配置操作说明](enterprise-dns-post-deployment-runbook.zh-CN.md) 验收。目的仅是防止包含 Session env 值的 remote exec 命令以明文保存在 environment_work_items.metadata_json，不等同于完整秘密引用运输。

## 行为

- SqlEnvironmentWorkRepo 保存命令时，用 AES-GCM 密文 `oma.sandbox.command_cipher` 替代 `oma.sandbox.command`；work type、provider、operation、路径和其它调度字段保持可查询。
- 使用现有稳定平台 root，加独立用途 `execution-plane.work-commands` 派生密钥。payload 包含 work/tenant/environment/session 身份，拒绝密文被复制到另一条记录。
- 读取时解密为现有 command 字段；worker 协议、+ env var、MCP 和 provider 执行方式保持不变。错误密钥、未知密文版本、篡改、身份不符时拒绝，不退回明文。
- 老明文记录保持可读，但不会因此自动变为密文；历史迁移需要显式操作。原 work capability secret 的独立加密用途不变。

## 部署与历史迁移

**不能混用新旧 main-node 二进制。** 旧 server 不理解密文命令字段。维护窗口内先排空/停止所有旧 server 副本，使用稳定且一致的 PLATFORM_ROOT_SECRET（或现有 BETTER_AUTH_SECRET）统一升级，然后启动新 server。worker 不需要为此更改协议或升级。

需要加密历史记录时，在维护启动中设置 `OMA_ENCRYPT_LEGACY_WORK_COMMANDS=1`。server 在启动执行链前分页读取老命令并加密，使用 metadata CAS 更新，日志仅报告数量。完成后取消该设置。部分失败可重试，已加密记录不会重复处理；执行前保留数据库恢复点并按企业备份权限保护。

迁移不删除任务，保留审计字段；不能撤销旧备份、WAL 或日志里的明文。长期备份按 retention 处理。生产不得丢失/随意轮换加密 root，否则无法解密持久化任务。回滚到旧 server 前需要单独兼容方案，不能直接降级，也不能以恢复明文作为默认回滚。

## 保证范围

数据库新命令和迁移后老命令为密文。实际派发的 HTTPS payload、进程内存、provider 命令和工具输出仍可能包含值；本修复不声称保护这些路径，不改变程序读取 env 的既有授权。需继续避免在日志中记录 command；程序主动输出秘密不由存储加密阻止。

## 验证记录

2026-10-13 后续验证：依赖现已可用，三项命令加密 Vitest（存储/重试/停止、历史迁移、篡改/替换）单独运行通过。完整 work-repo 文件另有原有 `active_key` NUL 字符串读取断言失败。main-node 完整类型检查已运行，被现有 `openTimeoutMs`/`agentIds` 类型不一致阻断。下面保留早期依赖不可用时的补充验证记录。

- 新增 Vitest 覆盖：密文存储、poll/ack/reclaim/stop 的现有 command 合同、历史读取/幂等迁移、篡改和跨 work 替换拒绝。
- 当前 checkout 缺少依赖，标准 Vitest 启动因 npm DNS 不可达而未能运行；完整类型检查未执行。
- 使用本地 TypeScript 转译和 Node 原生 SQLite 对真实 repo/service/crypto 运行 4 项集成检查通过：存储/重试/停止、分页幂等历史迁移、篡改/替换、错误密钥及普通命令。3 个改动 TS 文件的语法检查通过。这不替代正式 Vitest/typecheck 和真实部署验收。

源码：[repository](../../apps/main-node/src/lib/sql-environment-work-repo.ts)、[main-node 接线](../../apps/main-node/src/index.ts)、[测试](../../apps/main-node/test/environment-work-repo.test.ts)。
