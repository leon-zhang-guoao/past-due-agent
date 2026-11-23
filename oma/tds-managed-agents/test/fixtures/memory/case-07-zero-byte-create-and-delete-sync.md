# Case 7 — Zero-byte create, update, and delete synchronization

## 目标

验证三种边界状态：sandbox 中新建零字节文件、将零字节文件更新为非空、删除一个已经同步的文件。重点确认空内容不会被误判为缺少 content_base64，而删除不会被忽略。

## 测试数据

- Environment：env_opensandbox_allinone
- Store：opensandbox-memory-e2e-case-07-20260903
- 环境变量：OMA_MEMORY_OPENSANDBOX_MEMORY_E2E_CASE_07_20260903
- Files：/zero-byte-proof.txt、/delete-proof.txt
- delete-proof 初始内容：CASE-07 / this-file-will-be-deleted

## 初始状态（必须严格满足）

- 必须先在 Console 中创建 `/delete-proof.txt` 并写入初始内容，记录其 SHA-256。
- 不要在 Console 中创建 `/zero-byte-proof.txt`；该文件必须由 Session 先创建为零字节文件。
- Session 开始前，`/delete-proof.txt` 必须存在，`/zero-byte-proof.txt` 必须不存在。

## 准备

1. 创建 store。
2. 只在 Console 中创建 /delete-proof.txt，写入初始内容并记录 SHA。
3. 不要预先创建 /zero-byte-proof.txt。
4. 绑定 read_write Session。

## Agent 执行提示词

~~~bash
set -e
STORE_DIR="$OMA_MEMORY_OPENSANDBOX_MEMORY_E2E_CASE_07_20260903"
test -n "$STORE_DIR"
test -d "$STORE_DIR"
test -f "$STORE_DIR/delete-proof.txt"

# 1. 新建零字节文件；命令必须成功
: > "$STORE_DIR/zero-byte-proof.txt"
test -f "$STORE_DIR/zero-byte-proof.txt"
test "$(wc -c < "$STORE_DIR/zero-byte-proof.txt")" -eq 0
cat "$STORE_DIR/zero-byte-proof.txt"
sha256sum "$STORE_DIR/zero-byte-proof.txt"

# 2. 将同一个文件从零字节更新为确定内容
printf '%s\n' 'CASE-07' 'zero-byte-file-now-has-content' 'updated=true' > "$STORE_DIR/zero-byte-proof.txt"
cat "$STORE_DIR/zero-byte-proof.txt"
sha256sum "$STORE_DIR/zero-byte-proof.txt"

# 3. 删除已存在且已 materialize 的文件
rm "$STORE_DIR/delete-proof.txt"
test ! -e "$STORE_DIR/delete-proof.txt"
find "$STORE_DIR" -maxdepth 1 -type f -printf '%p %s bytes\n' | sort
~~~

## 验证步骤

1. Agent idle 后记录零字节文件 SHA、更新后的 SHA、删除后的文件列表。
2. 等待同步窗口结束，刷新 Memory Store。
3. 确认 /zero-byte-proof.txt 存在且是非空三行内容。
4. 确认 /delete-proof.txt 已从 Store 列表消失，或被当前产品明确标记为 deleted；不能仍显示为 live file。
5. 打开 Version history，确认零字节创建/更新和删除有符合当前审计模型的记录。

## 预期结果

- 新建 0-byte 文件不触发 missing metadata oma.sandbox.content_base64。
- 更新后同步最新内容。
- 删除最终同步到 Store；不会只删除本地副本而远端继续保留 live 文件。
- Session/sandbox 正常结束，不产生 provisioning retry storm。

## 失败判定

- 空文件创建被拒绝、Session 错误或反复 provision：空 payload 回归。
- 更新后 Store 仍是 0 B：更新同步故障。
- 删除后新 Session 仍能 materialize：删除 tombstone/sync 故障。
