# Cursor Hooks + Bitbucket 10.2.7 + Jenkins + OMA：PoC 设计

日期：2026-10-13；2026-10-14 更新。用户已确认：desktop 主要 Cursor，少量 OpenCode/Codex；Win11；内网 Bitbucket `10.2.7`；有 Jenkins；Cursor 执行测试环境部署脚本；OMA 在内网 Linux VM。服务器端 `oma-verification` sandbox 已部署并验证运行良好，首个 REST API 项目直接复用该 Environment。本文件中的 Cursor Hook 与 Operator 协作方案仍待实现和端到端验收。

最新实施基线：本地 coding agent 预配置 Operator MCP；Cursor 在当前执行轮次中通过 Operator 自动等待并读取关联 execution 的结果与证据，失败后修复、TEST 重部署并重新验证。Hook 记录关联，stop follow-up 仅补充有限续接；Hook 自身无需访问 OMA 或持有额外 API 凭据。下文早期 helper 自行查询方案作为备选，不是首版依赖。Outbound webhook、本机 listener 和完整桌面 Bridge 均非闭环前置；Cursor 关闭、中断或超出预算后的恢复另行处理。

遵循 [Operator 通用协作设计](./operator-mcp-agent-collaboration-detailed-design.zh-CN.md)和[部署验证 v1 契约](./deployment-verification-contract-v1.zh-CN.md)：Operator 只提供通用 Agent/Session 操作；部署验证属于场景层。源码宿主改为 Bitbucket，不依赖 GitHub MCP/Actions。

## 最小链路

```text
Cursor 原 conversation 编码、commit/push 到 Bitbucket
  → Jenkins 现有 build/单测（按项目原流程）
  → Cursor 执行已批准的 TEST 部署脚本
  → 脚本输出 deployment receipt（部署 SHA/artifact 或 config hash）
  → Cursor 经 Operator MCP 给验证 Agent 提交 receipt 和计划引用
  → OMA 使用已部署的 oma-verification 执行 API 验收，校验并保存内联结果
  → Cursor 经 Operator MCP 有界等待并读取结果/证据，Hook 记录关联并检查提前停止
  → needs_revision 时向同 conversation 注入修复上下文
  → Cursor 修复、新 commit、新部署、新验证
  → passed 时停止自动修复，进入 Bitbucket 人工 review 与正式发布流程
```

Jenkins 不被要求在第一版接管 Cursor 的部署脚本。未来把部署迁移到 Jenkins 时，producer 改成 Jenkins；OMA request/result 合约保持一致。如果 Jenkins 当前还有独立部署 job，必须与 Cursor 部署共享 target generation/互斥规则，不能在验证途中覆盖被测版本。

## 三个角色

| 组件 | 职责 |
|---|---|
| Cursor Rules + Operator MCP | 给已批准验证 Agent 提交任务、等待并读取指定 execution 的内联 result；在原对话修复和重部署 |
| 本地 hook/helper | 关联 Cursor conversation 与 OMA message/execution；读取本地关联状态并在提前停止时有限 followup；不持有 OMA 凭据或做最终业务判定 |
| OMA 场景模块 + Bitbucket adapter | 验证候选、校验并持久化内联结果、关联修复；回写 repo/commit 状态与结果链接 |

Jenkins 继续提供确定性 build/unit checks。OMA verification 可作为额外状态，或由一个 Jenkins verification job 调用 OMA 并以自己的结果上报，任选一种 authoritative writer，避免双方覆盖同一个 status key。

## Cursor Hooks 使用方式

官方 `stop` 输出 `followup_message` 可让当前 conversation 继续。输入含稳定 conversation_id、generation_id 和 workspace roots；loop limit 可配置。只使用当前已核实的 hooks contract，不操作 Cursor SQLite 或 UI。[Cursor Hooks](https://cursor.com/docs/hooks#stop)。

拟议项目配置（所指脚本尚未创建）：

```json
{
  "version": 1,
  "hooks": {
    "stop": [
      {
        "command": "node .cursor/hooks/oma-stop.mjs",
        "timeout": 20,
        "loop_limit": 2
      }
    ]
  }
}
```

Node/Python 可提供 Win11/Linux 可复用 helper，使用常规运行时命令，不引入整套 desktop daemon。具体项目脚本相对路径、stdin/stdout、Cursor version 与 workspace trust 必须实机验收；不能把配置示例当作已可运行。

### 本地关联与处理

本地 user-owned、gitignored 的 state 按 `workspace + conversation_id` 保存，不解析完整 transcript 来猜最后一个 run，也不拿主机 IP 当 session identity。记录 OMA session/message/execution、repo/project、candidate SHA、deployment id、result revision、已反馈标记、轮次。

关联创建可以通过小型本地 helper 显式写入，或在确认 hook 提供足够工具结果字段后利用 postToolUse 记录 Operator receipt；PoC 先选择明确可验证的一条。不要为了建立关联修改 Operator 为 verification-specific tool。

首版 helper 只从 `afterMCPExecution` 等已核实的 Cursor Hook 输入记录 Operator receipt/result，或让 Cursor 显式写入本地关联文件；结果查询由 Cursor agent 经已配置的 Operator MCP 完成。本机关联文件不存凭据，不能把缓存状态当作 OMA 权威结果。需要 Hook 独立查询时才另行设计本机凭据和 API/SDK client。

| 读到的状态 | hook 行为 |
|---|---|
| 无绑定任务 | 返回空 JSON，正常停止 |
| queued/running | 若 Cursor 意外提前停止且仍有授权预算，注入有限 followup，要求通过 Operator 继续等待；正常等待由当前 Cursor 轮次完成 |
| needs_revision，部署/SHA匹配，结果未反馈 | 注入一次“通过 Operator 重新读取并核对结果”的续接说明；标记该次 followup 已发出 |
| passed | 停止自动修复，结果供 Developer/PR 人工审核 |
| infra_failed/inconclusive | 告知 Developer 排障/补充验证，不派泛化 coding 修复 |
| 取消/用户 aborted | 不自动继续 |
| 旧候选结果、本机已有新 commit/不相干修改 | 不自动应用，提示核对版本 |
| Operator 超时/权限失败/未知schema | 保留记录并停止，不判定通过或业务失败 |

修复 followup 应限定：读取 evidence、核对 checkout、复现、修复和补回归；commit/push/TEST deploy 仅在 Developer 预授权范围执行。出现权限/数据/验收变化就交给人。所有自动轮次 bounded。

**限制：stop hook 只在 agent 停止时执行，不会因为远端任务后来完成而再次触发。** 首版先证明“Cursor 当前轮次经 Operator 等待→获取 OMA 完成结果→自动修复/停止”，Hook 负责意外提前停止时有限续接。不能将 queued 当失败，不能用每隔几秒产生新 followup 的方法耗尽默认循环。

如果后续要求数十分钟后主动续接原 conversation，再评估 Cursor 官方 subscriptions/扩展或 notification bridge；普通 webhook listener 本身没有原 chat 的控制权。

## Bitbucket 10.2.7 集成

使用 Data Center 10.2 的 API/merge-check 文档，不使用 Bitbucket Cloud 的 `/2.0/`、Pipelines 或 GitHub checks 作为实现假设。[10.2 merge checks](https://confluence.atlassian.com/bitbucketserver102/checks-for-merging-pull-requests-1791787746.html)。

建议 status identity 为 `repo + commit SHA + stable verification profile key`，运行/重跑先置非成功状态，结果链接指向 OMA。attempt/deployment details 留在 OMA，不为每次 run 随机创建一个无法设为 required 的 key。不同 target/profile 需不同 key；同 SHA 重部署后不能沿用上次绿灯。

回写 service 确认当前 deployment generation、plan revision 和 repo commit identity；旧 completion 不覆盖新状态。没有对应已提交 SHA 的 dirty deploy 不作为可发布候选，只能进行诊断验证。

采用指定 required build（例如拟议 `OMA/VERIFY-TEST`）加人工 approvals，而非只要求“任意 N 个 build 成功”。10.2 文档说明 required builds 的 Jenkins 集成前提、build key 与 `Parent` 字段要求；现有 Jenkins Bitbucket Integration Plugin 版本尚未核实，配置前要实际注册并验证。[Required builds](https://confluence.atlassian.com/bitbucketserver102/checks-for-merging-pull-requests-1791787746.html)。

写状态参考 repo-scoped endpoint：

```text
POST /rest/api/1.0/projects/{projectKey}/repos/{repositorySlug}/commits/{commitId}/builds
```

Atlassian 专门说明旧 `/rest/build-status/1.0/commits/{commitId}` 即便显示成功也可能不满足 required builds。实现须按 10.2.7 的 API body/schema 与实际插件验证，不只检查 PR 上“有绿色图标”。[官方说明](https://support.atlassian.com/bitbucket-data-center/kb/merge-option-is-disabled-and-shows-the-warning-successful-build-required_build_name-for-the-latest-commit-when-using-required-builds-merge-check-feature-in-bitbucket-server/)。

可选回写 Code Insights/PR comment 作为可读报告，MVP 先只发布 status + OMA link；Jira 可稍后接入。Bitbucket credentials 在 server-side adapter/已有受授权连接管理，Cursor hook 不需持有写仓库状态的管理权限。

Bitbucket merge approval 不是 production deployment approval。合并会产生新的 merge candidate 时，应确认发布 artifact 是否还是已验证对象；发生代码/config变化需补验证。正式发布由人批准既定 artifact，不能从任意最新 branch 再构建后宣称已验收。

## 交付与验收顺序

1. 一 repo、一 TEST target、一 Cursor conversation；脚本给出精确 deployment receipt。
2. 本地 helper 的绑定、短查询、dedupe；先用固定 completed-result fixture 验证 Win11 `stop/followup_message` 实际能续接原 conversation。
3. Operator→协调 Agent→真实远端 API test，保存失败 evidence，原 conversation 进行一次修复。
4. 跑通成功停止、pending停止、用户aborted、旧SHA、API失联、重复结果和loop预算。
5. OMA或Jenkins二选一上报 status，验证 Bitbucket 10.2.7 上原失败确实阻止 merge、新候选成功后仍要求人工 approvals。
6. 最后接浏览器、Jira和长任务通知，不先建设所有组件。

验收需要真实 Cursor version/Win11、Bitbucket API身份、Jenkins plugin/job和目标TEST记录。本轮尚未提供端点/账号/部署脚本位置，也未进行现场操作；以上设计不以实测成功为前提。
