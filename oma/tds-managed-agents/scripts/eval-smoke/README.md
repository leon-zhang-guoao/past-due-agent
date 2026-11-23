# On-Premise Eval API Smoke Tests

这组 cases 用于验证 On-Premise OMA 的 Eval Run 执行闭环，不依赖 Cloudflare。

## 前置条件

1. main-node 已启动，例如 `http://localhost:8787`。
2. 已创建一个可执行的 Agent，并取得 `agent_id`。
3. 已创建一个 Environment，并且状态为 `ready`，取得 `environment_id`。
4. 已准备绑定到目标 Workspace 的 API key。
5. embedded 模式下本地 sandbox worker 正常；external 模式下 external worker 已注册并消费队列。

API key 会自动决定 Workspace/Tenant，不需要额外传 `tenant_id`。

## 运行

PowerShell：

```powershell
$env:OMA_API_URL = "http://localhost:8787"
$env:OMA_API_KEY = "oma_..."
$env:OMA_AGENT_ID = "agent_..."
$env:OMA_ENV_ID = "env_..."
node scripts/eval-smoke/run.mjs all
```

只运行一个 case：

```powershell
node scripts/eval-smoke/run.mjs lifecycle-response
node scripts/eval-smoke/run.mjs bash-execution
```

Bash/Linux：

```bash
export OMA_API_URL=http://localhost:8787
export OMA_API_KEY=oma_...
export OMA_AGENT_ID=agent_...
export OMA_ENV_ID=env_...
node scripts/eval-smoke/run.mjs all
```

## Cases

| Case | 验证内容 |
|---|---|
| `lifecycle-response` | 创建 session、Harness 执行、返回 agent message、进入 idle、trajectory/reward |
| `bash-execution` | Agent 是否能调用 sandbox bash，并产生预期输出 |
| `file-write` | Agent 是否能调用 write 工具写入指定文件 |
| `multi-message` | 一个 trial 中多个 message 是否按顺序执行并最终汇总 |

脚本默认每个 case 创建一个独立 Eval Run，每个 task 执行 1 个 trial。
结果写入相对于当前工作目录的 `artifacts/eval-smoke/eval-smoke-*.json`；在仓库根目录运行时，
这些生成结果由 Git 忽略。也可以通过 `OUT_PATH` 指定相对或绝对路径，父目录会自动创建：

```powershell
$env:OUT_PATH = "artifacts/eval-smoke/result.json"
node scripts/eval-smoke/run.mjs all
```

旧的结果快照保存在 [`docs/archive/eval-smoke/2026-07-26/`](../../docs/archive/eval-smoke/2026-07-26/)，
只作为历史证据，不代表当前部署状态。

文件输出契约的本地回归检查：

```bash
node --test scripts/eval-smoke/run.test.mjs
```

该检查通过真实脚本入口验证输出路径和退出码，只模拟外部 HTTP，不验证已部署 OMA 的 Eval 执行。

## 结果判断

- `status=completed` 表示 Eval Runner 完成了 trial 和 trajectory 收集。
- `reward=1` 表示对应 verifier 通过。
- `reward=0` 通常表示 Agent 没有完成任务，或 Harness/工具执行异常。
- 如果一直停留在 `pending`，优先检查 scheduler 是否运行。
- 如果进入 `failed`，查看返回的 `error`，并检查 Environment 是否为 `ready`。
- 如果 session 创建后不再推进，检查 embedded worker 或 external worker 的日志。

## API 等价请求

脚本实际调用的核心请求等价于：

```bash
curl -X POST "$OMA_API_URL/v1/evals/runs" \
  -H "x-api-key: $OMA_API_KEY" \
  -H "content-type: application/json" \
  -d @payload.json
```

创建后轮询：

```bash
curl "$OMA_API_URL/v1/evals/runs/<run_id>" \
  -H "x-api-key: $OMA_API_KEY"
```
