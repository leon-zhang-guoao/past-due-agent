# Case 6 — Multiple stores and custom mount path

## 目标

验证一个 Session 同时绑定两个 Memory Store 时，两个 store 的目录、环境变量和内容彼此隔离；同时验证 custom mount path 在 /sandbox 工作目录下的解析方式，不把 /mnt/memory 当成 universal path。

## 测试数据

- Environment：env_opensandbox_allinone
- Store A：opensandbox-memory-e2e-case-06-a-20260903
- Store B：opensandbox-memory-e2e-case-06-b-20260903
- Store A file：/project-a.md，内容 CASE-06 / store=A
- Store B file：/project-b.md，内容 CASE-06 / store=B
- 推荐 custom mount paths：memory/project-a 和 memory/project-b

## 初始状态（必须严格满足）

- 必须先在 Console 中分别创建 Store A 的 `/project-a.md` 和 Store B 的 `/project-b.md`，内容分别为 `CASE-06`/`store=A` 和 `CASE-06`/`store=B`。
- 不要在 Console 中创建 `a-session-proof.txt` 或 `b-session-proof.txt`；这两个文件必须由同一个 Session 创建。
- 两个 store 不得含有对方的 seed 文件。

## Console 步骤

1. 创建 Store A 和 Store B，分别写入 seed 文件。
2. 创建 Session，绑定两个 store，权限均为 read_write。
3. 若 Console 支持 Mount Path，使用相对 sandbox 工作目录的路径：memory/project-a、memory/project-b。
4. 不要填写 /mnt/memory/...。opensandbox all-in-one 预期解析为 /sandbox/memory/project-a 一类 provider-local 路径；实际值必须从环境变量或 readlink -f 取得。
5. 如果当前 API 要求绝对路径，使用该 provider 明确接受的 /sandbox/... 路径；不要假设所有 provider 共用一个绝对路径。

## Agent 执行提示词

~~~bash
set -e
env | sort | grep '^OMA_MEMORY_'
A="$OMA_MEMORY_OPENSANDBOX_MEMORY_E2E_CASE_06_A_20260903"
B="$OMA_MEMORY_OPENSANDBOX_MEMORY_E2E_CASE_06_B_20260903"
test -n "$A"
test -n "$B"
test -d "$A"
test -d "$B"
test "$A" != "$B"

cat "$A/project-a.md"
cat "$B/project-b.md"
test ! -e "$A/project-b.md"
test ! -e "$B/project-a.md"

printf '%s\n' 'CASE-06' 'written-to=A-only' > "$A/a-session-proof.txt"
printf '%s\n' 'CASE-06' 'written-to=B-only' > "$B/b-session-proof.txt"
test ! -e "$A/b-session-proof.txt"
test ! -e "$B/a-session-proof.txt"
find "$A" "$B" -maxdepth 1 -type f -printf '%p %s bytes\n' | sort
sha256sum "$A/a-session-proof.txt" "$B/b-session-proof.txt"
~~~

## 预期结果

- A/B 两个环境变量都存在，目录不同，各自只能看到自己的 seed 和 proof 文件。
- Store A 中没有 Store B 的文件，反之亦然。
- custom mount path 不会因为 /sandbox 工作目录而互相覆盖。
- Session idle 后，两个 store 的写入都能分别同步回服务端。

## 失败判定

- 两个变量相同、一个目录覆盖另一个目录、或 A 能读取 B 的文件：挂载隔离故障。
- custom mount path 被拼接到错误根目录，或要求 Agent 猜固定 /mnt/memory：路径契约故障。
- 一个 store 成功、另一个缺失且 Session 无限重试：部分 provision 的错误收敛故障。

## 清理

分别记录两个 resolved path、文件列表和 SHA；确认服务端同步后删除两个测试 store。
