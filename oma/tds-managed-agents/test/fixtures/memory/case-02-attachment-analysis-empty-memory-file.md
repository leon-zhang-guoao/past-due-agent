# Case 2 — Attachment analysis writes an existing empty Memory file

## 目标

复现真实附件分析场景：Memory Store opensandbox-memory-e2e-20260902 已有 /attachment-summary.md，但内容为空；Agent 必须通过环境变量写入严格模板，并报告文件和 SHA-256。验证空文件不会导致 provision 失败或 provisioning 无限循环。

## 固定数据

- Environment：env_opensandbox_allinone
- Store：opensandbox-memory-e2e-20260902
- 环境变量：OMA_MEMORY_OPENSANDBOX_MEMORY_E2E_20260902
- Existing file：/attachment-summary.md
- Initial size：0 B
- Attachment：test/fixtures/presentation-renderers/echarts-capacity-heatmap.json
- Test marker：OMA_OPENSANDBOX_MEMORY_E2E_CASE_2
- Analysis date：2026-09-02

## 初始状态（必须严格满足）

- 必须先在 Console 中创建或确认 `/attachment-summary.md`，内容为空，大小为 `0 B`。
- 不要在 Console 中预先写入模板内容；模板必须由本次 Session 的 Agent 写入。
- 附件必须在创建 Session 时上传，不能用上一次 Session 的附件结果代替。

## Console 准备

1. 打开该 store，确认 /attachment-summary.md 存在且为 0 B；若已有旧内容，先清空或创建等价新 store。
2. 新建 Session，选择能够读取上传附件的分析附件 agent。
3. Environment 选择 env_opensandbox_allinone，绑定该 store，权限 read_write。
4. 上传 test/fixtures/presentation-renderers/echarts-capacity-heatmap.json；Source filename 使用 Console 实际收到的文件名。
5. 发送下面的完整提示词。

## Agent 执行提示词

~~~text
请分析本次上传的附件，并把分析结果写入已绑定的 Memory Store。

必须使用 bash，并严格执行以下要求：

1. 只能通过平台注入的环境变量定位 Memory，禁止硬编码 /mnt/memory：
   env | sort | grep '^OMA_MEMORY_'
   STORE_DIR="$OMA_MEMORY_OPENSANDBOX_MEMORY_E2E_20260902"
   test -n "$STORE_DIR"
   test -d "$STORE_DIR"

2. 验证目标文件已 materialize：
   test -f "$STORE_DIR/attachment-summary.md"
   wc -c "$STORE_DIR/attachment-summary.md"
   test ! -s "$STORE_DIR/attachment-summary.md"

3. 使用 read 或 bash 读取本次实际上传的附件。必须从附件内容本身确认信息；不能确认的信息写“未发现”。Source filename 必须填写实际文件名。

4. 覆盖写入 "$STORE_DIR/attachment-summary.md"。内容必须严格采用以下 Markdown 模板，不得增加其它字段：

# Attachment analysis

- Test marker: OMA_OPENSANDBOX_MEMORY_E2E_CASE_2
- Analysis date: 2026-09-02
- Source filename: [上传附件的实际文件名]
- Fact 1: [附件中可验证的事实 1]
- Fact 2: [附件中可验证的事实 2]
- Fact 3: [附件中可验证的事实 3]

5. 写完后必须执行并保留原始输出：
   cat "$STORE_DIR/attachment-summary.md"
   sha256sum "$STORE_DIR/attachment-summary.md"

6. 最终回复报告实际 memory 目录、文件路径、三个事实、文件 SHA-256、pwd 和 readlink -f "$STORE_DIR" 的结果。
~~~

## 预期结果

- provision 成功，不出现 missing metadata oma.sandbox.content_base64。
- 文件从 0 B 变为非空，且只有规定模板内容。
- 三个 Fact 可从附件验证；不确定项写 未发现，不能编造。
- 最终目录由环境变量得出，不能凭空写 /mnt/memory/...。
- Session idle 后 sandbox 正常退出，不会每约 5 秒重复产生 provisioning events。

## Console/日志核对

1. Debug 中确认一次 provisioning_started，随后成功完成或进入运行态。
2. Memory Store 详情页核对文件大小和 SHA-256，必要时打开 Version history。
3. sandbox 详情页核对最终状态为 exited。
4. 若失败，必须有明确 provisioning_failed 或 session.error；不能只有无限增长的 progress。

## 失败分类

- 空文件 materialize 报错：P0 回归。
- 写入成功但 Store 不更新：转 Case 4。
- provisioning 不停重试：转 Case 8。
- 只有固定 /mnt/memory 失败：修正提示词或工具路径契约。
