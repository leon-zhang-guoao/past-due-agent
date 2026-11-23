# Case 4 — Bidirectional sync and version history

## 目标

验证 sandbox 内的 Memory 写入/修改会同步回 Main-node 管理的 Memory Store，并形成可检查的版本历史；第二个 Session materialize 到的是最新版本。

## 测试数据

- Environment：env_opensandbox_allinone
- Store：opensandbox-memory-e2e-case-04-20260903
- 环境变量：OMA_MEMORY_OPENSANDBOX_MEMORY_E2E_CASE_04_20260903
- File：/sync-proof.md
- Version 1：CASE-04 / version=1 / owner=session-a
- Version 2：CASE-04 / version=2 / owner=session-a / updated=true

## 初始状态（必须严格满足）

- 只创建空的 Memory Store，不要在 Console 中预先创建 `/sync-proof.md`。
- Version 1 必须由第一个有 `read_write` 权限的 Session 写入。
- Version 2 必须由后续有 `read_write` 权限的 Session 修改写入。
- Session B 只能在最后以只读方式验证 Version 2，不能参与写入。

## 步骤

1. 创建新 store，绑定 Session A（read_write）。
2. 发送：

~~~bash
set -e
STORE_DIR="$OMA_MEMORY_OPENSANDBOX_MEMORY_E2E_CASE_04_20260903"
test -d "$STORE_DIR"
printf '%s\n' 'CASE-04' 'version=1' 'owner=session-a' > "$STORE_DIR/sync-proof.md"
cat "$STORE_DIR/sync-proof.md"
sha256sum "$STORE_DIR/sync-proof.md"
~~~

3. 等待 Session A idle、sandbox 回收和 provider 同步窗口结束。
4. 刷新 Memory Store，记录 version 1 的大小、SHA、version ID 和创建时间。
5. 在 Version history 确认 version 1 可见；异步同步时按实际窗口继续等待。
6. 创建/继续一个有写权限的 Session，绑定相同 store，发送：

~~~bash
set -e
STORE_DIR="$OMA_MEMORY_OPENSANDBOX_MEMORY_E2E_CASE_04_20260903"
test -f "$STORE_DIR/sync-proof.md"
printf '%s\n' 'CASE-04' 'version=2' 'owner=session-a' 'updated=true' > "$STORE_DIR/sync-proof.md"
cat "$STORE_DIR/sync-proof.md"
sha256sum "$STORE_DIR/sync-proof.md"
~~~

7. 再次等待同步，刷新 Store 和 Version history。
8. 创建只读 Session B，绑定相同 store，读取并计算 sync-proof.md SHA。

## 预期结果

- Store 先看到 version 1，后看到 version 2；version 1 不应被原地覆盖而消失。
- B materialize 后读取到 version 2 的四行内容。
- version 2 的 SHA 与第二次 Agent 输出一致。
- 报告从 Agent 写入到 Store 可见的实际耗时。

## 失败判定

- sandbox 内读写成功但 Store 永远不更新：同步 worker、队列或 adapter 故障。
- Store 只有最新内容、没有历史版本：版本化/审计回归。
- B 读到 version 1：旧快照或同步时机错误。
- 并发修改同一路径发生静默覆盖：记录为并发写冲突风险。

## 记录

记录每个 version ID、内容 SHA、Agent 写入时间、Store 可见时间、B materialize 时间和最终 sandbox 状态。
