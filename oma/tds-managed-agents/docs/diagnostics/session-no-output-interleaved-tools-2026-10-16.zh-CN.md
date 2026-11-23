# sess-j5rygdr655h62uy2：No output generated 定位

状态：已完成设计 review 和本地代码修复，未部署。原始 trajectory 的同步/异步重放均无协议违规，131 个相关测试通过，main-node 类型检查通过。

## 设计 review 与已实施修复

- 按 SDK `toResponseMessages` 的分组语义写入每个 model step：assistant 内容保留相对顺序，工具结果随后写入并保留完成顺序。不按工具名称、调用 ID 或结果完成速度重新排序 assistant 内容。
- 历史读取使用共享 normalizer 修复旧交错事件，不修改持久化日志。显式 model step、用户事件、interrupt、session 生命周期、压缩与线程切换均作为分组边界；没有 span 的旧数据仅在未完成的重叠工具事务内归组。
- 现代 MCP 事件保留 SDK 使用的完整工具名；旧事件的非限定操作名继续使用历史 wrapper 名称。
- harness 保留 `onError` 的原始异常，避免读取 SDK getter 时被通用 NoOutput 异常覆盖。错误分类根据 HTTP 状态识别 400/429/503，穿透 RetryError 包装，保留 SDK 显式的不可重试标志。
- 真实 AI SDK 回归覆盖交错执行、写入后重建与 SDK 下一步请求一致、再追加用户消息后原有请求前缀保持一致。另覆盖串行步骤、结果乱序完成、同步/真正异步转换、压缩、用户/interrupt 边界及原日志不变。

缓存边界：新格式保持稳定，避免每轮漂移；纠正旧非法分组及旧 MCP 工具名时，相应位置之后的已有缓存可能需要重新建立。没有清空缓存，也不保证服务端缓存命中率为 100%。

## 结论

主因是历史投影错误：并行工具调用和结果交错时，`apps/agent/src/runtime/history.ts` 的同步与异步转换都可能生成不合法的 assistant/tool 消息分组。结果实际存在于事件日志，但没有放在模型协议要求的消息位置。

次因是错误传播丢失：原始模型 HTTP 400 只写入 span，harness 后续读取 AI SDK 的 `finishReason` 时得到通用 `NoOutputGeneratedError`；`describeHarnessFailure` 未分类这个包装错误，默认标记 `harness_turn_failed`、`retryable: true`。

## 线上证据

trajectory 原始错误在 seq 233 的 `span.model_request_end.error_message`：

> An assistant message with 'tool_calls' must be followed by tool messages responding to each 'tool_call_id'.

缺失 ID：`call_Tk8wGZbSlppE2NGvErycLuCY`；HTTP 400 / `invalid_request_error`。它的调用在 seq 189、结果在 seq 192，结果并未丢失。

| seq | 事件 | 简称 |
| --- | --- | --- |
| 188 | 调用 kb_get_policy | A |
| 189 | 调用 kb_get_policy | B（服务端报错的 ID） |
| 190 | A 的结果 | result A |
| 191 | 调用 wkb_retrieve | C |
| 192 | B 的结果 | result B |
| 193 | C 的结果 | result C |

这六条事件发生在同一个 model step 中（seq 186 开始、194 结束）。该轮内部模型调用成功完成，但下一轮从持久历史重建上下文时暴露错误。

失败请求：seq 232，2026-10-16 01:57:49.207 UTC；seq 233 在 01:57:50.498 UTC 记录 HTTP 400；seq 234 在 01:57:50.529 UTC 记录通用 session.error；seq 235 正常回到 idle。多伦多当地时间为 10 月 15 日 21:57 左右。本次 trajectory 无 user.interrupt，和前一个 interrupt/lease 竞态不同。

## 修复前的实际投影与原因

投影结果：

```text
assistant: calls A, B
tool:      result A
assistant: call C
tool:      results B, C
```

服务端检查第一个 assistant 消息时，需要 A、B 的结果都紧跟其后；在 B 结果之前遇到了另一个 assistant，所以拒绝请求。

`buildMessages` 的 tool-call 分支调用 `flushTools()`，tool-result 分支调用 `flushAssistant()`；异步 `buildMessagesAsync` 相同。C 到来时提前冲刷仅有 A 的工具结果，导致 B 的结果落入下一组。相关位置为 history.ts:319、334、442、457。

修复按完整 model step 的事务构建 assistant/tool 分组，覆盖同步、异步历史重建；不会补造 B 结果，因为真实结果已经存在。

## 假设验证

1. 并行交错导致错误分组：已证实，最小六事件 fixture 在同步/异步投影均产生缺失 B。
2. 压缩切断调用结果：排除为本次根因；最小 fixture 完全没有 compaction 事件仍失败，出错调用还发生在最后一次压缩之后。
3. MCP 结果丢失或工具失败：排除；对应结果已持久化，trajectory 的工具错误计数为 0。

移除 A、B、C 中任何一个完整事务后，剩余事件投影都合法；三个事务都是这个最小完整示例的必要条件。

## 为什么显示 No output / retryable

`DefaultHarness.onError` 将原始异常写入模型 span（default-loop.ts:585 起），但没有将该异常作为后续抛出的错误保留。AI SDK 在请求未产出任何完整 step 时拒绝 `finishReason` 等 Promise，错误信息为 `No output generated. Check the stream for errors.`。harness 在 default-loop.ts:710 读取它，session 错误最终基于这个包装异常生成。

使用当前安装的真实 AI SDK、MockLanguageModelV3（无网络）抛出明确 `isRetryable: false` 的 APICallError(400)，可重现整个包装过程：

```json
{"upstreamStatus":400,"upstreamRetryable":false,"surfacedFailure":{"type":"harness_turn_failed","message":"No output generated. Check the stream for errors.","retryable":true}}
```

以上为修复前的 SDK 包装链。当前 harness 会在 SDK getter 覆盖之前抛出保留的原始异常；回归测试直接运行真实 DefaultHarness 验证这一行为。

## 复现命令

在仓库根目录执行。脚本只使用本地代码和脱敏 fixture，不发送模型请求、不读凭据、不写线上数据。

```sh
# 验证两个历史投影合法；验证移除任一事务后仍合法。
node --import ./apps/main-node/node_modules/tsx/dist/loader.mjs scripts/diagnostics/reproduce-interleaved-tool-history.ts

# 原红灯判定：修复前 exit 1（缺少 B），修复后 exit 0。
node --import ./apps/main-node/node_modules/tsx/dist/loader.mjs scripts/diagnostics/reproduce-interleaved-tool-history.ts --assert-valid

# 重放原始附件中首个失败请求之前的事件（不会输出业务内容）。
node --import ./apps/main-node/node_modules/tsx/dist/loader.mjs scripts/diagnostics/reproduce-interleaved-tool-history.ts --trajectory /Users/mqmy1317/Downloads/trajectory-sess-j5rygdr655h62uy2.json
```

完整轨迹在修复前的同步/异步重放均产生一个违规，指向线上 400 的同一个 ID；修复后均返回 `violations: []`。脚本的 `--sdk-error` 可选项仅展示原生 SDK 的包装行为，未经过当前 harness 的错误处理，不能据此判断 OMA 的修复是否生效。

当前持久回归：

```sh
node node_modules/vitest/vitest.mjs run --config apps/main-node/vitest.config.ts apps/main-node/test/default-harness-history.test.ts apps/main-node/test/node-harness-runtime.test.ts apps/main-node/test/node-harness-factory.test.ts apps/main-node/test/node-session-execution-runner.test.ts apps/main-node/test/node-session-router-interrupt.test.ts
node node_modules/typescript/bin/tsc --noEmit -p apps/main-node/tsconfig.json
```

上述 44 个测试通过；另通过临时 Node 配置运行已有 history-conversion、compaction-strategies、typed-errors、default-harness-mcp-fallback、harness-abort 共 87 个测试。临时配置与未使用的 Cloudflare env 占位文件已删除。未修改 Cloudflare 专属实现，未运行 Cloudflare 专属集成测试。
