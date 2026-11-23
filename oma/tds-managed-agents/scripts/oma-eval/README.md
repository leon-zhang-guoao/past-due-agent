# OMA 基础能力评测矩阵

## 套件目标

`oma-eval` 是 OMA Agent 与 Session 基础能力的自动化验证套件。它的目的不是评价模型回答质量，而是以可复现的 Eval Run 验证：不同 Agent 配置、harness、模型和 sandbox environment 是否能够创建并完成 Session；系统提示词、Custom Skill、MCP 和多 Agent delegation 等已启用能力是否真的在 trajectory 中被触发；以及版本升级后这些能力是否发生回归。

套件将需要人工提供的运行时前置条件（两个 sandbox environment、可访问的 MCP 服务或现有 Skill）与自动化步骤分开：脚本自动创建测试 Skill（除非指定已有 Skill）、Agent、Eval Run 和 trial session，并输出每个 case 的 run、session、trajectory、reward 和错误信息，供 CI 或人工排障使用。

该套件扩展 `scripts/eval-smoke` 的 Eval Run 执行方式：每个 case 仍由
`POST /v1/evals/runs` 创建 trial session，脚本轮询 run，并把 session 与
trajectory ID 留在结果中。它不删除任何 Agent、Skill、session 或 Eval Run，便于排障与复跑。

## Case 目录与扩展

Case 定义位于 `cases/*.json`，可由测试维护者直接新增或修改；脚本会自动加载目录内全部 JSON 文件。`matrix.mjs` 只负责组合矩阵、兼容性、条件选择、变量替换和“每个配置至少三个 case”的运行时校验。

| 文件 | 负责的场景 |
|---|---|
| `cases/base.json` | 基础响应、系统提示词、sandbox、无附加能力时的多轮消息 |
| `cases/skill.json` | Custom Skill |
| `cases/mcp.json` | MCP 调用 |
| `cases/multi-agent.json` | callable-agent delegation |

新增 case 时，在任一 JSON 的 `cases` 数组增加对象，或新增一个 JSON 文件。`when` 是可选匹配条件，可使用 `skill`、`mcp`、`topology`；没有 `when` 时会应用到所有配置。每个 case 必须有全局唯一的 `suffix`、非空 `messages`，以及单一 verifier 或 composite verifier。消息和 reward 支持 `${CASE_PREFIX}`、`${SYSTEM_PROMPT_MARKER}`、`${MCP_NAME}`、`${MCP_TEST_PROMPT}` 模板变量。加载时会拒绝未知条件、重复 suffix、无消息或无 scorer 的案例；每个有效配置少于三个 case 也会在实际 prepare/run 前失败。

测试维度为 Agent 拓扑（single/multiple）、系统提示词职责（coordinator/worker）、
Custom Skill（有/无）、MCP（有/无）、harness（default/deepagents/strands）、
模型（azure-gpt-o4-mini/azure-gpt-5.4-mini）及 Session sandbox（opensandbox/openshell）。

完整笛卡尔积是 96 个配置。DeepAgents 使用通用 OMA model adapter，因此会实际覆盖指定的 Azure 模型；但其 API 明确不支持 OMA `callable_agents`，所以 16 个 DeepAgents+multiple 组合会写入 `skipped_configurations` 并附原因。MCP URL 未配置时，另外 40 个 MCP 组合也会明确跳过。因 Agent 不绑定 sandbox，准备阶段在 MCP 完整配置时创建 40 个有效主 Agent（另有 16 个 callable worker），运行阶段复用它们覆盖两个 environment，形成 80 个可执行 configuration。每种配置至少 3 个 case；系统提示词、Skill、MCP 和多 Agent 等启用能力会有各自的附加 case，因此完整运行共 364 个 Eval Runs（未配置 MCP 时为 168 个）。

## 前置条件

两个 environment 必须已存在并可用（provider 分别为 opensandbox、openshell）；这是运行时基础设施配置，脚本不会猜测或修改它。MCP 服务也需要事先可访问，且应提供至少一个无副作用的只读工具。

```powershell
$env:OMA_API_URL = "http://localhost:8787"
$env:OMA_API_KEY = "oma_..."
$env:OMA_OPENSANDBOX_ENV_ID = "env_..."
$env:OMA_OPENSHELL_ENV_ID = "env_..."

# 要覆盖 MCP 组合时设置；未设置会报告 MCP 组合 skipped。
$env:OMA_MCP_URL = "https://mcp.example.com/mcp"
$env:OMA_MCP_TYPE = "http"       # 或 sse
$env:OMA_MCP_NAME = "eval_mcp"   # 仅 [a-zA-Z0-9_]，用于 trajectory 断言
$env:OMA_MCP_TEST_PROMPT = "Call the `health_check` MCP tool with {}. It is read-only."
# $env:OMA_MCP_TOKEN = "..."      # 可选，直接以 agent 配置发送
```

默认情况下 `prepare.mjs` 会通过 Skills API 创建最小 Custom Skill；若需要人工上传真实 Skill，设置 `OMA_CUSTOM_SKILL_ID` 即可复用它。Skill case 会提示 Agent 按该 SKILL.md 的指令返回证明标记。

## 运行

先用 dry run 审计排列组合和兼容性（不会调用 API）：

```powershell
$env:OMA_API_URL = "http://localhost:8787"
$env:OMA_API_KEY = "oma_..."
$env:OMA_OPENSANDBOX_ENV_ID = "env_sandbox"
$env:OMA_OPENSHELL_ENV_ID = "env_shell"
node scripts/oma-eval/prepare.mjs --dry-run
```

创建 Skill 与所有可运行 Agent，并生成可复现 manifest：

```powershell
$env:OMA_EVAL_LABEL = "baseline-2026-07-29"
$env:OMA_EVAL_MANIFEST = "artifacts/oma-eval/baseline/manifest.json"
node scripts/oma-eval/prepare.mjs
node scripts/oma-eval/run.mjs
```

`results.json` 对每个 case 保存 configuration、Eval Run、trial session、trajectory、reward、错误及通过状态。可用 `--only <configuration-key>` 对单个配置复跑。先验证脚本本身：

```powershell
node --test scripts/oma-eval/matrix.test.mjs
```

## 用 Plan 运行指定场景

日常运行无需手写完整 configuration key。使用 `plans/*.json` 声明配置维度与案例文件：

```powershell
node scripts/oma-eval/prepare.mjs --plan scripts/oma-eval/plans/base-skill.json
node scripts/oma-eval/run.mjs --plan scripts/oma-eval/plans/base-skill.json
```

`prepare.mjs` 和 `run.mjs` 应使用同一个 Plan：前者只创建该 Plan 所需的 Agent，后者只对这些配置创建 Eval Run。`base-skill.json` 是一个单配置、7 case 的快速 smoke；新建的 `base-skill-coverage.json` 则覆盖 3 个 harness × 2 个 Azure 模型 × 2 个 sandbox，共 12 个 configuration / 84 个 case：

```powershell
$env:OMA_EVAL_LABEL = "base-skill-coverage-2026-07-30"
$env:OMA_EVAL_MANIFEST = "artifacts/oma-eval/base-skill-coverage/manifest.json"
node scripts/oma-eval/prepare.mjs --plan scripts/oma-eval/plans/base-skill-coverage.json
node scripts/oma-eval/run.mjs --plan scripts/oma-eval/plans/base-skill-coverage.json
```

Eval Console 中的 task 名称使用简洁的 case label（例如 `Sandbox file round trip`），而非冗长 configuration key；configuration key 仍保留在命令行输出、manifest 和 `results.json` 中便于定位。

内置 `base-skill.json` 只选择 default、azure-gpt-o4-mini、opensandbox、single agent、带 Skill、无 MCP 的配置，并运行 `base.json` 与 `skill.json`。Plan 的 `configuration` 可按任意维度筛选（值可为单值或数组）；`case_files` 选择案例文件，`case_suffixes` 可进一步选择具体 case。`--plan` 和底层调试用的 `--only` 不能同时使用。

### 场景驱动 Plan

当 Plan 提供 `execution_profile` 时，配置不再由调用者展开成矩阵，而是从 Case 的 `requirements` 推导。Case 声明自己是否需要 Skill、MCP 和哪种 topology；prepare 阶段据此选择最小可执行配置，并沿用既有流程创建所需 Agent 和资源。`plan_only` Case 不进入全量回归矩阵，只能由显式 Plan 启用。

首个场景 `managed-agent-sandbox-lifecycle.json` 改编自 Anthropic Managed Agents 的 failing-tests cookbook：Agent 必须先观察确定性失败，再修复 sandbox 文件并复验成功。运行方式：

```powershell
$env:OMA_EVAL_MANIFEST = "artifacts/oma-eval/managed-agent-sandbox-lifecycle/manifest.json"
node scripts/oma-eval/prepare.mjs --plan scripts/oma-eval/plans/managed-agent-sandbox-lifecycle.json
node scripts/oma-eval/run.mjs --plan scripts/oma-eval/plans/managed-agent-sandbox-lifecycle.json
```

同一场景也作为 Console 内置的 `Managed Agent Sandbox Repair Loop` Evaluation Plan 发布；Console 模式评测已存在的 Agent Deployment，脚本模式则负责按场景准备隔离 Agent 后执行。它目前只覆盖 repair loop；完整的 Agent / Environment / Files / Session / artifact / archive 生命周期仍将由后续 Reference Scenario 实现。

每种配置至少三个 case，始终包含基础响应、系统提示词规则与 sandbox bash；按配置额外加入 Skill、MCP、callable-agent delegation 或多轮记忆检查。因此同时带 Skill、MCP 或多 Agent 的配置会超过三个 case，以确保每一种启用能力都实际被触发。MCP 必须提供 `OMA_MCP_TEST_PROMPT`，以指定一个确定的只读工具调用；运行结果用 `toolUsed(mcp_<server>_call)` 验证。多 Agent 用 `threadCreated` 验证，因此它们验证的是 trajectory 事件而不只是模型的文字声称。
