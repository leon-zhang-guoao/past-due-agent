# 企业 DNS 与命令加密：部署前剩余任务

检查日期：2026-10-13。已有本地实现与 87 项 DNS 相关测试通过记录，尚无真实 OpenSandbox 部署验收。主备只能由组织 super admin 人工切换，部署侧操作依照维护流程执行。

## 1. 关闭构建和启动阻塞

本地检查更新：

- main-node：类型检查通过。补齐 supervisor 的 `openTimeoutMs` 参数与底层传递，修正分页 Session 的 `agentIds` 参数位置；embedded worker 与 Session 路由相关 9 项测试通过，包含配置打开超时的回归测试。
- sandbox-worker：`@nvidia/openshell-sdk@0.0.111` 已安装，模块导入、类型检查和 standalone 打包通过。此前测试 50 项通过、1 项失败：config 测试缺少当前必需的 `OMA_WORKER_NAME`，仍需关闭此项。真实 worker 启动、注册和 sandbox 连接尚需部署验证。
- Console：补齐构建依赖、明确导入字段的 `unknown` 类型，并为 ECharts React adapter 声明自身的 React 类型开发依赖。类型检查与 `vite build` 均通过，DNS 页面与运行时能力相关 8 项测试通过。构建仍提示大 chunk 和混合静态/动态导入，不阻塞构建。

main-node 与 Console 的上述检查阻塞已关闭。随后完成真实启动与注册检查，固定可复现发布版本。当前工作区包含多个其他任务，按功能审查和提交，不能直接全量暂存。

部署 worker 模板已补齐 `sandbox.dns_check`，并添加可选的三项 DNS 声明示例，默认不填企业值。实际部署需把声明与 OMA 组织配置对齐。

## 2. 真实 OpenSandbox 端到端验收

使用实际 Server、SDK、egress 和镜像版本，记录执行部署身份与镜像 digest。镜像必须支持 getent，配置真实 FQDN 和预期 CIDR。

需要通过：

1. OMA Server 与 sandbox 不同宿主机时，从 OMA 发起验证并收到实际 sandbox 结果；新 Session 的 create、exec、file、重连正常。
2. DNS 正常、失败/超时、错误地址、缺失 getent、声明不匹配；失败不启动 agent，诊断容器可删除且 TTL 实际生效。
3. super admin 人工主用→备用→主用演练，包括失败后修复或部署侧回退；确认不会自动切换 active，也不会自动迁移旧 sandbox。
4. 旧 Session 绑定拒绝行为与维护流程一致，interrupt/destroy 仍可执行；未启用 DNS 的原路径、Quick Start/OpenShell 保持原行为。
5. 使用测试敏感值确认 env 注入仍可用，新命令在数据库为密文，server/worker 重启后正常读取。

单元测试使用替身 sandbox，不能替代这些实际行为。部署 resolver 身份、公共 fallback、provider 网络规则还需部署侧证据。

## 3. 落实组织级人工切换流程

列出受影响的全部 OpenSandbox Environment/worker，核对它们使用同一执行部署。当前 activate 复核管理员选定验证 Environment 的 worker，并不自动验证组织里的全部 Environment。

维护顺序：排空任务和新任务入口 → 部署侧切换 resolver → 更新相关 worker 声明 → 验证新 sandbox → super admin 确认 active → 按计划重建旧 Session并恢复执行。

确认 active 前逐项核对受影响 worker，避免部分仍声明旧 Profile。程序强制权限、验证结果和 CAS；部署侧排空、resolver 修改及跨 Environment 核对由运维执行。保留操作人、时间、旧/新配置和验证结果作为变更记录。

## 4. 数据与回退演练

在数据库副本演练新 DNS 表/heartbeat 列初始化及历史命令加密。稳定保存所有 main-node 一致的加密 root，备份数据库与对应恢复配置。

包含命令加密时，维护窗口统一升级所有 main-node 副本，不能新旧混跑。历史迁移通过 `OMA_ENCRYPT_LEGACY_WORK_COMMANDS=1` 显式执行，核对数量及可读性，完成后取消设置。

分别演练 DNS 回退和应用回退。禁用 DNS 要求不等于回退部署 resolver；旧 server 无法读取新密文命令，不能直接降级。恢复数据库备份会丢弃备份后新增数据，因此发布前必须明确停止写入、恢复点和失败处理方案。

## 5. 受控试点

先在独立测试组织或测试部署验收，再安排企业维护窗口。首版开关为组织级，会影响该组织的所有 OpenSandbox Environment，不能把在生产组织启用理解为只影响选定测试 Environment。

上述构建/启动阻塞、真实验收、人工切换和数据回退演练关闭后，再将发布候选用于生产。无需为本次部署增加自动主备切换、多 Profile 调度、完整秘密运输或产物回收。

操作细节见 [企业 DNS 使用说明](enterprise-dns-configuration.zh-CN.md) 和 [命令存储加密说明](work-command-storage-encryption.zh-CN.md)。
