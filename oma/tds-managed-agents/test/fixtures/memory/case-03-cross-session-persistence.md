# Case 3 — Cross-session persistence

## 目标

验证 Session A 写入 Memory 后结束，Session B 使用同一个 store，即使 sandbox 和实际目录不同，仍能读取同一份内容。

## 测试数据

- Environment：env_opensandbox_allinone
- Store：opensandbox-memory-e2e-case-03-20260903
- 环境变量：OMA_MEMORY_OPENSANDBOX_MEMORY_E2E_CASE_03_20260903（由 Main-node 根据绑定的 Store 自动注入，不需要在 oma-server 或 worker 的 .env 中手工配置）
- File：/cross-session-proof.md
- 固定内容：这是 Session A 要写入 /cross-session-proof.md 的测试内容，不是 Console 预先创建的内容：
  CASE-03
  owner=session-a
  fact=memory-survives-session-boundary
  written_at=2026-09-03T00:00:00Z

## 初始状态（必须严格满足）

- 只创建 Memory Store，不要在 Console 中创建 `/cross-session-proof.md`。
- `/cross-session-proof.md` 必须由 Session A 第一次创建并写入。
- Session B 不得写入、修改或删除该文件；Session B 只负责读取和计算 SHA-256。

## 环境变量和固定内容的关系

环境变量的作用是“找到当前 Session 中这个 Memory Store 的实际挂载目录”。它的值通常是 provider-specific 的真实路径，例如 sandbox 内的某个 /sandbox/... 目录；测试不应该猜测或硬编码这个值。创建 Session 时绑定 Store 后，Main-node 在 materialization 阶段注入它；Agent 可以用 `env | sort | grep '^OMA_MEMORY_'` 查看。

固定内容的作用是“提供可比较的持久化证据”。Session A 将四行内容写入 `/cross-session-proof.md`，Session B 再读取同一个逻辑 Store 中的同一路径，并比较内容和 SHA-256。A、B 的环境变量值或实际目录可以不同，但读取到的文件内容必须相同。

## Session A

1. 创建新 store，不预先创建 proof 文件。
2. 创建 Session A，绑定 store，read_write，Environment 为 env_opensandbox_allinone。
3. 记录 Session A 的 sandbox ID、环境变量值和 resolved path。
4. 发送：

~~~bash
set -e
STORE_DIR="$OMA_MEMORY_OPENSANDBOX_MEMORY_E2E_CASE_03_20260903"
test -n "$STORE_DIR"
test -d "$STORE_DIR"
printf '%s\n' 'CASE-03' 'owner=session-a' 'fact=memory-survives-session-boundary' 'written_at=2026-09-03T00:00:00Z' > "$STORE_DIR/cross-session-proof.md"
test "$(wc -c < "$STORE_DIR/cross-session-proof.md")" -gt 0
cat "$STORE_DIR/cross-session-proof.md"
sha256sum "$STORE_DIR/cross-session-proof.md"
readlink -f "$STORE_DIR"
~~~

5. 等待 Agent 完成、Session A idle、sandbox exited/正常回收，并记录 SHA-256。

## Session B

1. 创建新的 Session B；不要复制 Session A 的 sandbox ID。
2. 绑定同一个 store，权限至少为 read，Environment 仍为 env_opensandbox_allinone。
3. 发送：

~~~bash
set -e
STORE_DIR="$OMA_MEMORY_OPENSANDBOX_MEMORY_E2E_CASE_03_20260903"
test -n "$STORE_DIR"
test -d "$STORE_DIR"
test -f "$STORE_DIR/cross-session-proof.md"
cat "$STORE_DIR/cross-session-proof.md"
sha256sum "$STORE_DIR/cross-session-proof.md"
readlink -f "$STORE_DIR"
~~~

4. 比较 A/B 内容和 SHA。resolved path 可以不同，内容和 SHA 必须一致。

## 预期结果

- B 读到完整四行内容。
- A/B 的 sandbox ID 和实际目录不要求相同；逻辑 store 必须相同。
- 两次 SHA-256 完全一致。
- store 中的文件不会因 Session A sandbox 销毁而丢失。

## 失败判定

- B 只能看到空目录或旧快照：同步、绑定或 materialization 错误。
- B 读取到 A 的本地绝对路径：Session 错误共享本地状态。
- B 只能通过 /mnt/memory 读取：路径契约错误。

## 清理

保留 A/B 的 Session、sandbox、resolved path、SHA 和时间戳作为证据；同步确认后再清理 store。
