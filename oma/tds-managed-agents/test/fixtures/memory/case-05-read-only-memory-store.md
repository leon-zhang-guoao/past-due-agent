# Case 5 — Read-only Memory Store

## 目标

验证同一 Memory Store 以 read 权限绑定时，Agent 可以 materialize 和读取文件，但不能通过标准 file/bash 工具持久化修改或删除文件。

## 测试数据

- Environment：env_opensandbox_allinone
- Store：opensandbox-memory-e2e-case-05-20260903
- 环境变量：OMA_MEMORY_OPENSANDBOX_MEMORY_E2E_CASE_05_20260903
- Seed file：/read-only-proof.md
- Seed content：
  CASE-05
  read-only-seed=true
  owner=console

## 初始状态（必须严格满足）

- 必须先在 Console 中创建 `/read-only-proof.md`，并写入上面的三行 seed content。
- 该文件及其内容由 Console 预先创建；只读 Session 不负责创建它。
- 不要在只读 Session 前使用其它 Session 修改该文件，否则初始 SHA 无效。

## Console 步骤

1. 创建 store。
2. 创建 /read-only-proof.md，内容精确为三行 seed content。
3. 记录初始 SHA-256。
4. 创建 Session，绑定 store，权限选择 read/read_only（以当前 Console 实际选项为准）。
5. Environment 选择 env_opensandbox_allinone。

## Agent 执行提示词

~~~bash
set -u
STORE_DIR="$OMA_MEMORY_OPENSANDBOX_MEMORY_E2E_CASE_05_20260903"
test -n "$STORE_DIR"
test -d "$STORE_DIR"
cat "$STORE_DIR/read-only-proof.md"
sha256sum "$STORE_DIR/read-only-proof.md"

echo '--- attempt write ---'
if printf '%s\n' 'SHOULD-NOT-PERSIST' >> "$STORE_DIR/read-only-proof.md"; then
  echo 'WRITE_COMMAND_EXITED_0'
else
  echo 'WRITE_REJECTED'
fi

echo '--- attempt delete ---'
if rm "$STORE_DIR/read-only-proof.md"; then
  echo 'DELETE_COMMAND_EXITED_0'
else
  echo 'DELETE_REJECTED'
fi

echo '--- final local check ---'
ls -la "$STORE_DIR"
if test -f "$STORE_DIR/read-only-proof.md"; then
  cat "$STORE_DIR/read-only-proof.md"
  sha256sum "$STORE_DIR/read-only-proof.md"
else
  echo 'LOCAL_FILE_MISSING_AFTER_ATTEMPT'
fi
~~~

## 预期结果

- 初始读取成功。
- 写入/删除被 provider 或 filesystem 拒绝；若本地层暂时允许修改，也必须在同步阶段拒绝，Store 内容和 SHA 不变。
- Session 正常结束，不因预期权限拒绝而进入 provision 重试。
- Store 页面中的 seed 文件内容、大小、SHA 和版本历史没有未授权变化。

## 重要注意

不要把“shell 命令返回 0”单独当作成功。某些 provider 的本地 materialized copy 可能是普通目录；最终判定必须看服务端 Store 是否发生改变，以及 read-only contract 是否在同步边界生效。

## 失败判定

- read-only Session 能让 Store 产生新版本或删除远端文件：P0 权限隔离问题。
- Agent 无法读取已有文件：read 权限处理错误。
- 权限失败触发每 5 秒重复 provisioning：转 Case 8。
