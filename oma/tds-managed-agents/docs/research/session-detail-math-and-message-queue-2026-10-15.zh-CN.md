# Session Detail：公式渲染与运行期间发消息

日期：2026-10-15。范围：当前工作区的 on-premise `apps/main-node`，不是线上部署验收。未修改产品代码；工作区已有其他未提交变更，以下结论包含其当前状态。

## 公式显示

- `apps/console/src/components/Markdown.tsx` 使用 `react-markdown` + `remark-gfm`，没有 math 解析与渲染插件。
- `apps/console/src/pages/SessionDetail.tsx` 的最终 `agent.message` 和流式 `stream.text` 都使用该 `Markdown`。所以普通回复中公式无法排版是当前实现的限制，而不是必须放弃 Markdown。
- `apps/console/src/components/ai-elements/message.tsx` 已有 Streamdown `MessageResponse`，安装并注册了 `@streamdown/math`，但详情页普通回复没有使用它。项目 `index.css` 未检索到 KaTeX 样式导入；复用时仍须核对 CSS、字体和生产打包。
- 推荐保留 `agent.message` 的 Markdown 源文，在共享渲染层增加数学支持。最小方案是给当前组件接 `remark-math` + `rehype-katex`；若要统一流式体验，则将公共 Markdown 层迁往现有 Streamdown，评估样式、代码高亮及 Mermaid 行为差异后决定。不要只改最终回复而漏掉流式回复、presentation Markdown 和 fallback。
- 明确公式分隔符契约，测试行内/块公式、矩阵、分段函数、中文混排、金额、代码块、无效 LaTeX、流式不完整公式、超宽公式。Streamdown math 默认行内使用 `$$...$$`，单 `$` 需要显式配置；不要假设与常见 `$...$` 约定相同。模型常输出的 `\(...\)` / `\[...\]` 若要兼容，应使用避开代码和转义的解析转换，不能全局替换。
- KaTeX 负责显示，不负责计算与证明正确性。统计计算应由 Python/SQL 等工具验证，再展示方法、假设、样本量、单位及结果。
- 现有 `agent.presentation`、ECharts/Vega-Lite、Mermaid、TanStack Table 可承载图表和业务流程；基础公式不需要另造事件协议。长篇研究可以另输出 PDF 等文件。遵守 `docs/adr/0004-oma-presentation-and-app-owned-generative-ui.md` 的应用自有 renderer、版本及 fallback 边界。

官方依据：[Streamdown math](https://streamdown.ai/docs/plugins/math)、[KaTeX options](https://katex.org/docs/options)、[KaTeX security](https://katex.org/docs/security)。使用不可信公式时保留 `trust: false`、限制展开与尺寸，错误局部降级显示源码。

## 运行期间再次发消息

### 已确认的执行链

1. `SessionDetail.tsx` 输入与发送按钮只由 HTTP 提交过程的 `sending` 禁用；请求结束即恢复，不等待 Agent 完成。
2. `apps/main-node/src/index.ts` 的 `OMA_EXECUTION_MODE` 默认 `embedded`，另支持 `external` 和 `legacy`。前两者使用异步 execution plane；`NodeSessionRouter` 的 `executeInline` 仅 legacy 为 true。
3. `NodeSessionRouter.appendEvent` 将输入追加到 `session_events`；异步 hooks 为 Session 入队/唤醒工作。
4. `SqlSessionExecutionInputQueue.claimNext` 按 `seq ASC` 选取未 claimed/completed/aborted 的消息、确认或 custom result，通过独立 input 状态及 lease 标识认领。
5. `SessionExecutionWorker` 在循环中 `await handle.runInput(...)`，结束后才取下一条。因此 embedded/external 有持久化输入及串行执行的代码基础；这不是自动中断或实时 steering。

### 不应作出的过度保证

- Node `getPending()` 明确固定返回空列表，未实现 CF 的双表 pending API。Console 虽有 pending/promoted/cancelled 的 outbox 逻辑，但不能据此宣称 Node 已有完整的逐消息排队可见性、取消和重载恢复体验。
- legacy 路径直接启动 `runHarnessTurn`，状态机入口未见同等串行队列保护，不能将异步 worker 的保证泛化给 legacy。
- 串行执行不等于上下文严格隔离。`SqlHistoryStore.refresh()` 读取全量事件，DefaultHarness 由这些事件构造模型历史，未见按当前 claimed input 截止点过滤未来 user input。如果 B 已写入、A 尚未读取历史，存在 A 提前看见 B 的风险；这是代码路径发现，尚未做该时序的端到端复现，不能称为已确认线上故障。应明确哪些输入已经被当前 turn 消费，避免 B 被提前回答后又单独执行。
- 不同 harness（Default、Deep Agents、ACP）对上下文摄取可能不同。上述 worker 串行保证不代表所有 harness 都支持即时追加输入或相同的上下文边界。
- 本地队列测试不证明用户部署正在运行该版本，也不证明故障下 exactly-once 外部副作用。

### 产品建议

保留运行期间输入：按钮标注“排队发送”，提示“当前任务结束后处理”；提供逐消息 queued/processing/completed/cancelled 状态。另设显式“停止”，仅在完整支持后增加“中断并发送”，并明确排队消息的保留/取消规则。先补 Node pending 状态、消费边界及并发验收，再承诺完整队列体验；如果短期不能补齐，可以临时禁止运行期间发送，同时允许编辑草稿。

验收应覆盖：A 运行时发送 B/C、A 准备期间发送 B、刷新恢复、重启 worker、重复 event ID、Stop 与新消息竞态、工具审批、各 harness 和执行模式。

## 本地验证

```sh
pnpm --filter @open-managed-agents/main-node test test/async-session-lifecycle.test.ts test/node-session-execution-runner.test.ts
pnpm --filter @open-managed-agents/execution-plane test src/session-execution-worker.test.ts
```

结果：2 个 main-node 文件共 12 项通过；execution-plane 文件 5 项通过。其中已有测试 `waits for a session turn to finish before reading the next queued input` 将第一条挂起，断言第二条直到第一条完成才开始。未运行线上请求或部署，也未新增产品实现。
