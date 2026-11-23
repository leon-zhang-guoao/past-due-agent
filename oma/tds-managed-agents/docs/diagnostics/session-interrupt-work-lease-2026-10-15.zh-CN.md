# Interrupt 后的 work lease 冲突与 Session 状态不一致

对象：`sess-b4qvfeclwja5azkz`。证据来自用户提供的 trajectory 和截图；附件中的 Agent prompt 只作为数据读取。

## 已确认的事件

以下时间均为 trajectory 的 UTC 时间（截图显示的时区不同）：

| seq | UTC 时间 | 事件 |
| --- | --- | --- |
| 224 | 12:31:40.528 | `session.status_running` |
| 229 | 12:31:44.198 | MCP 工具返回结果 |
| 231 | 12:31:44.212 | 下一次 model request 开始 |
| 232 | 12:33:15.841 | model first token |
| 233 | 12:43:57.172 | `user.interrupt` |
| 234 | 12:43:58.248 | `harness_turn_failed`: owned by another work lease |
| 235 | 12:43:58.357 | 用户发送下一条消息 |
| 236 | 12:43:58.403 | 再次出现相同 lease 冲突 |

末尾没有 `session.status_idle`。第一次错误发生在下一条用户消息之前，因此下一条消息不是第一次错误的触发源。

详情页 `SessionDetail.tsx` 收到 `session.error` 后会在本地显示 idle；列表读取持久化 session status。错误事件本身不更新数据库状态。故详情页的 idle 并不能证明旧 harness 已结束，两个页面的差异与这条异常路径吻合。MCP 工具已经返回；trajectory 无法单独解释后续模型请求为何长时间未结束。

## 本地复现与原因

`buildNodeAsyncExecutionHooks` 原先对 interrupt 和删除都执行 `stopSession(force: true)`。它立即清除 active key 并将 work 标记为 stopped，而旧 worker 仍可能持有 registry runtime。

真实 SQL 仓库的回归测试复现：interrupt 后，`recoverOrphanedClaims` 将仍在执行的 input 回收；立即 enqueue 后续工作也可以产生另一个 assignment。新 assignment 的 owner token 与 registry 缓存不一致时，`SessionRegistry.getOrCreate` 抛出上述错误。runner 的 preparation failure 路径随后记录 harness failure，但不执行旧 turn 的 endTurn。

另一个回归测试确认：runner 原先没有把 worker 的 abort signal 传给正在运行的 harness，worker 收到停止请求后可能仍等待 harness，延迟收尾。

线上 trajectory 不包含 work ID、lease epoch 或 worker 日志。因此以上是已在本地确认、与线上事件顺序吻合的代码缺陷；要确定线上第一次冲突具体来自哪次恢复/调度，需要当时的 execution-plane 日志。

## 修复

- interrupt 改为 graceful stop，work 保持 stopping 和原 ownership，直到 worker 关闭 runtime 后最终释放。删除仍使用 force stop。
- runner 将 worker abort 转发到当前状态机的 interrupt，并在执行结束后移除监听器；已经取消的输入不启动新 turn。
- 使用真实状态机和 SQL adapter 验证停止后 session status 为 idle、turn_id 清除，并产生 `session.status_idle`；正常取消不产生 harness failure。

## 验证

```sh
pnpm exec vitest run --config apps/main-node/vitest.config.ts apps/main-node/test/node-session-execution-runner.test.ts apps/main-node/test/node-session-router-interrupt.test.ts apps/main-node/test/async-session-lifecycle.test.ts
pnpm exec vitest run --config apps/main-node/vitest.config.ts apps/main-node/test/environment-work-repo.test.ts -t 'keeps interrupted input owned'
pnpm exec tsc --noEmit -p apps/main-node/tsconfig.json
```

15 个定向测试与类型检查通过。两个新增回归都已验证旧实现失败、修复后通过。

扩大运行整个 environment-work-repo 测试文件时，原有 `persists sandbox destroy work with a distinct active key` 失败：当前 Node v24.14.0 的 `node:sqlite` 读取含 NUL 的 TEXT 会截断。独立 `SELECT ?` 传入 `tenant-1\u0000env-1`，返回 `tenant-1`，可单独复现；本次未修改该实现或测试。

未部署，未修改线上 session。
