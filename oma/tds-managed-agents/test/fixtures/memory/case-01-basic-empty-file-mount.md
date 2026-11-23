# Case 1 — Basic mount and empty-file preflight

## 目标

验证 env_opensandbox_allinone 中，已存在但内容为空的 Memory 文件能够被 isolated sandbox 正确 materialize；验证 Agent 使用环境变量定位目录，而不是硬编码 /mnt/memory。

## 测试数据

- Environment：env_opensandbox_allinone
- Store：opensandbox-memory-e2e-case-01-20260903
- 环境变量：OMA_MEMORY_OPENSANDBOX_MEMORY_E2E_CASE_01_20260903
- Memory 文件：/attachment-summary.md
- 初始内容：空，大小必须为 0 B

## 初始状态（必须严格满足）

- 必须先在 Console 中创建 `/attachment-summary.md`，内容为空，大小为 `0 B`。
- 不要在 Console 中创建 `case-01-proof.txt`；该文件必须由 Session 中的 bash 命令创建。
- 不要复用已有其它 case 的 store，除非先删除其中所有其它文件并把 `/attachment-summary.md` 清空为 `0 B`。

## Console 准备

1. 创建上述 Memory Store。
2. 在 store 中创建 /attachment-summary.md，保存为空内容。
3. 确认详情页显示文件存在且大小为 0 B。
4. 新建 Session，绑定该 store，权限 read_write，Environment 选择 env_opensandbox_allinone。
5. 记录 Session ID 和 sandbox ID；先不要发送会修改 Memory 的普通任务。

## Agent 执行提示词

~~~text
请验证当前 Session 的 Memory Store 挂载，不要使用硬编码的 /mnt/memory 路径。

必须使用 bash，并严格按顺序执行：

1. env | sort | grep '^OMA_MEMORY_'
2. STORE_DIR="$OMA_MEMORY_OPENSANDBOX_MEMORY_E2E_CASE_01_20260903"
3. test -n "$STORE_DIR"
4. test -d "$STORE_DIR"
5. test -f "$STORE_DIR/attachment-summary.md"
6. test ! -s "$STORE_DIR/attachment-summary.md"
7. pwd
8. printf 'STORE_DIR=%s\n' "$STORE_DIR"
9. readlink -f "$STORE_DIR"
10. wc -c "$STORE_DIR/attachment-summary.md"
11. cat "$STORE_DIR/attachment-summary.md"
12. printf '%s\n' 'OMA-MEMORY-CASE-01 mounted successfully' > "$STORE_DIR/case-01-proof.txt"
13. cat "$STORE_DIR/case-01-proof.txt"
14. sha256sum "$STORE_DIR/case-01-proof.txt"
15. find "$STORE_DIR" -maxdepth 1 -type f -printf '%p %s bytes\n' | sort

最终回复实际 STORE_DIR、readlink -f 结果、attachment-summary.md 字节数、proof 内容和 SHA-256。
~~~

## 预期结果

- STORE_DIR 非空，并解析到 sandbox 内的真实目录；通常位于 /sandbox 下面，但测试不得依赖这一推断。
- attachment-summary.md 存在，wc -c 为 0，cat 成功但无内容。
- case-01-proof.txt 内容精确为 OMA-MEMORY-CASE-01 mounted successfully。
- Session 最终 idle，sandbox 在回收窗口内 exited；store 最终能看到 proof 文件。

## 失败判定

- OMA_MEMORY 未注入、为空、不是目录或文件不存在：materialization 失败。
- 只有 /mnt/memory/... 能成功：路径契约错误。
- 空文件被当成缺少 oma.sandbox.content_base64：零字节文件回归。
- Session idle 后 sandbox 长时间 running，或 provisioning events 持续增加：转 Case 8。

## 清理与记录

保存 Session ID、sandbox ID、环境变量值、resolved path、wc -c 输出和 proof SHA-256。同步完成后删除 proof 和测试 store。
