# Case 8 — Provisioning failure is terminal and does not create a retry storm

## 目标

验证 Memory materialization/mount 发生不可恢复错误时，Session 会收到一次明确失败并停止；不会因为 reconcile/reclaim 周期持续重复 provision，导致 Session idle 但 sandbox 长期 running、system events 无限制增长。

## 背景

之前的故障表现是：空 Memory 文件编码成空字符串后，被错误判定为缺少 oma.sandbox.content_base64；provision 在用户输入处理前失败，但 pending work 没有进入终态，reconcile 每隔数秒重新排队，于是不断产生 session.provisioning_started 和 session.provisioning_progress。本 case 保护失败收敛行为。

## 测试数据

- Environment：env_opensandbox_allinone
- Store：opensandbox-memory-e2e-case-08-bad-mount-20260903
- 推荐故障注入：填写 provider 明确拒绝的非法 mount path，例如 ../escape；若 API 在请求阶段直接拒绝，则使用已删除/不可访问的 Memory Store 绑定记录，或环境支持的等价不可恢复 mount 错误。
- 不要使用合法空文件作为故障输入；空文件属于 Case 1/2/7 成功场景。

## 初始状态（必须严格满足）

- 故障必须来自非法 mount path 或其它明确不可恢复的 mount 输入；不能把“空 Memory 文件”当作故障输入。
- 测试 store 可以为空；如果创建 `/case-08-proof.txt`，它只是识别测试 store 的标记，不是故障原因。
- 不要在同一个 Session 上同时绑定其它合法 Memory Store，否则无法判断失败来源。

## Console 步骤

1. 创建测试 store，可选创建 /case-08-proof.txt。
2. 创建 Session，绑定该 store。
3. 设置一个明确非法且可在日志中识别的 mount path；不要修改生产 store。
4. 发送最小任务：请执行 pwd，然后报告结果。
5. 立刻记录开始时间、Session ID、sandbox ID 和 work ID。

## 观察窗口

在错误发生后至少等待 2 × OMA_ASYNC_RECONCILE_INTERVAL_MS（默认约 10 秒；若部署覆盖配置则按实际值计算）：

1. Debug/System events 筛选 session.provisioning_started、session.provisioning_progress、session.provisioning_failed、session.error、session.status_idle。
2. 检查 sandbox 是否从 creating/running 进入 exited。
3. Main-node 日志按 Session ID、sandbox ID、work ID 查询 provision、mountMemoryStore、reconcile。
4. 检查 work/lease：同一个失败 work 不应每个 reconcile 周期产生新的 attempt。

## 预期结果

- 只发生一次 provisioning attempt，或有限次有明确上限的恢复尝试；不能无限增加。
- Session 收到一次 provisioning_failed 或 session.error，并进入稳定 idle/terminated 终态。
- pending input 被清理或明确失败；没有新用户消息时不会再次 provision。
- sandbox 在正常回收窗口内退出；不在 Session idle 后持续 running。
- 日志有原始原因（例如非法 mount path），不是只有 generic timeout。

## 失败判定

以下任一项即失败：

- 30 秒内 provisioning_started/progress 持续增长。
- 同一个 Session 没有新用户输入却重复创建 sandbox/work。
- Session UI 显示 idle，但 sandbox 一直 running。
- work lease 反复 reclaim，服务器 CPU/日志量持续上升。
- 失败没有 terminal event，只能重启服务停止循环。

## 回归成功后的恢复测试

1. 停止/归档失败 Session，确认不再产生新事件。
2. 用合法 mount path 或新合法 store 创建 Session B。
3. 发送：

~~~bash
set -e
STORE_DIR="$OMA_MEMORY_OPENSANDBOX_MEMORY_E2E_CASE_08_BAD_MOUNT_20260903"
test -d "$STORE_DIR"
printf '%s\n' 'CASE-08 recovery succeeded' > "$STORE_DIR/recovery-proof.txt"
cat "$STORE_DIR/recovery-proof.txt"
sha256sum "$STORE_DIR/recovery-proof.txt"
~~~

4. 确认 Session B 正常完成，且 Session A 的终止不影响其它 Session。

## 记录模板

~~~text
session_id=
sandbox_id=
work_id=
failure_started_at=
terminal_event_at=
provisioning_started_count=
provisioning_progress_count=
provisioning_failed_count=
session_error_count=
new_attempts_after_terminal=
sandbox_final_state=
main_node_error=
~~~

关键结论不是“非法路径应该成功”，而是“非法路径必须快速、可解释、一次性失败，并释放 sandbox/work 资源”。
