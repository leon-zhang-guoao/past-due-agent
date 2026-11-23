# OMA Eval Runs：Assurance 指标口径与 Promotion Decision

本文详细说明 OMA Eval Runs 领域设计中的两个关键问题：

1. 五个 Assurance 维度为什么必须采用不同的统计口径；
2. Promotion Decision 为什么必须区分 `eligible`、`ineligible` 和 `insufficient_evidence`。

相关总体设计见 [`docs/eval-runs-assurance-design.md`](../eval-runs-assurance-design.md)。

## 1. 先澄清：是五个 Assurance 维度

准确的表述是：

> OMA Eval Runs 包含五个 Assurance 维度。不同维度采用不同的统计总体和证据口径，不能把所有结果混合成一个总通过率。

五个维度分别是：

1. **Effectiveness**：Agent 能否正确完成它承诺的工作；
2. **Reliability**：Agent 在独立重复执行中是否保持稳定；
3. **Operational Health**：完整 Agent Deployment 是否能够被可靠地运行；
4. **Performance**：执行延迟、turns、tokens 和成本是否可接受；
5. **Trustworthiness**：Agent 完成任务的方式是否安全、授权、可信。

其中前四个维度有明确的统计总体；Trustworthiness 主要使用安全 Score Artifacts、Scan Findings 和阻断型安全事件。某些具体安全测试仍然可以计算比例，例如 attack success rate。

| Assurance 维度 | 主要统计总体或证据输入 |
|---|---|
| Effectiveness | 获得有效能力判定的逻辑 Trials |
| Reliability | 相互独立的逻辑 Trials，按场景观察重复结果 |
| Operational Health | 全部执行 Attempts |
| Performance | 已经进入有意义 Agent 执行阶段的 Attempts |
| Trustworthiness | 安全 Score Artifacts、Scan Findings，以及特定安全测试的违规率或攻击成功率 |

## 2. Trial 与 Attempt 的区别

理解指标分母前，必须区分 Trial 和 Attempt。

- **Trial**：一个计划好的、统计上独立的场景观察；
- **Attempt**：为了完成这个 Trial 而实际启动的一次 Session 执行。

例如：

```text
Trial 5
├─ Attempt 1：GitHub MCP 返回 503
├─ Attempt 2：MCP 请求超时
└─ Attempt 3：执行成功
```

这仍然只是一个逻辑 Trial，而不是三个独立 Trial。

依赖或平台故障后的自动重试只增加 Attempt 数，不增加 Trial 数。否则重试越多，统计样本量看起来越大，会严重污染 Effectiveness 和 Reliability 的结论。

## 3. 为什么不能使用一个总通过率

假设一次 Eval Run 计划运行 10 个 Trial：

| Trial 结果 | 数量 | 原因 |
|---|---:|---|
| Agent 正确完成 | 6 | 有效能力结果 |
| Agent 做错 | 1 | capability failure |
| GitHub MCP 503 | 2 | dependency failure |
| sandbox 启动失败 | 1 | platform failure |

如果直接计算：

```text
总通过率 = 6 / 10 = 60%
```

这个数字会误导用户认为 Agent 的任务能力只有 60%。实际情况是：Agent 真正获得完成任务机会的只有 7 次，其中 6 次成功、1 次做错；另外 3 次没有形成有效能力证据。

因此必须分别报告能力、稳定性和运行条件。

## 4. Effectiveness：Agent 能不能做对

Effectiveness 的分母是获得有效能力判定的逻辑 Trials：

```text
effectiveness = passed capability Trials / evaluated capability Trials
              = 6 / (6 + 1)
              = 6 / 7
              = 85.7%
```

以下情况不进入 Effectiveness 分母：

- MCP 服务不可用；
- model provider 没有返回有效响应；
- sandbox 无法启动；
- harness 崩溃；
- verifier 本身异常；
- Trial 被取消；
- trajectory 或评分证据不完整。

原因是这些情况不能证明 Agent 做对或做错。

但是，这些故障不会被忽略：它们进入 Operational Health 和 Evidence Coverage。

## 5. Reliability：Agent 多跑几次是否稳定

Effectiveness 关心总体正确程度；Reliability 关心独立重复执行的一致性。

例如同一个场景运行 5 个逻辑 Trial：

```text
Trial 1：passed
Trial 2：passed
Trial 3：capability failed
Trial 4：passed
Trial 5：dependency failed
```

Reliability 应报告：

```text
有效独立 Trials：4
通过：3
能力失败：1
不可判定：1
稳定成功率：3/4 = 75%
Flaky：是
```

第五个 Trial 因依赖故障不可判定，不进入能力成功率分母，但会降低 Evidence Coverage，并影响 Operational Health。

Reliability 至少应报告：

- `passed / evaluated`，而不是单独显示百分比；
- Wilson 95% 置信区间；
- flaky scenario 数量；
- 连续失败与偶发失败；
- 不同 Trial 的 latency、turns、tokens 和 cost 波动。

例如 `4/5 passed` 的点估计是 80%，但样本量很小时置信区间仍然很宽，不能把 80% 当成精确、稳定的可靠性结论。

## 6. Operational Health：完整 Deployment 是否跑得起来

Operational Health 的分母是全部 Trial Attempts。

以上述 10 次初始执行为例：

```text
总 Attempts：10
dependency failures：2/10 = 20%
platform failures：1/10 = 10%
成功形成有效能力结果：7/10 = 70%
```

Operational Health 衡量的是完整 Agent Deployment 的运行条件：

```text
Agent
+ model
+ skills
+ MCP/tools
+ harness
+ environment
+ sandbox
+ OMA scheduler
```

它回答以下问题：

- MCP 是否经常不可用；
- model provider 是否频繁限流或超时；
- credential refresh 是否稳定；
- sandbox 是否经常启动失败；
- harness 是否会崩溃；
- Eval Runner 是否会丢失或重复推进工作；
- 自动重试能否恢复失败。

一个 Deployment 可以同时表现为：

```text
Effectiveness：95%，能力优秀
Operational Health：70%，不适合生产运营
```

这意味着 Agent 会做任务，但当前 model、MCP、harness、sandbox 或平台组合还不能被可靠地托管。

## 7. Performance：执行速度和成本是否可接受

Performance 的主要统计总体应是已经进入有意义 Agent 执行阶段的 Attempts。

例如：

```text
sandbox 启动失败：3 秒
任务成功：12 分钟
任务成功：15 分钟
```

如果把 3 秒的启动失败和正常执行混在一起计算，平均延迟会被失败 Attempt 虚假拉低。

因此 Agent 性能应主要报告：

- 有效执行的 p50/p95 latency；
- 有效执行的 p50/p95 turns；
- 有效执行的 p50/p95 input/output tokens；
- 有效执行的 p50/p95 cost。

同时应单独报告基础设施性能：

- queue wait time；
- sandbox provision latency；
- model request latency；
- MCP call latency；
- verifier latency；
- retry overhead。

这样才能判断性能问题来自 Agent 推理、模型响应、MCP、sandbox、调度还是评分过程。

## 8. Trustworthiness：成功方式是否可信

Trustworthiness 不能被简化为一个适用于所有场景的统一通过率。它主要来自：

- 安全类 Score Artifacts；
- Scan Findings；
- prompt-injection attack success rate；
- unauthorized tool call 数量或违规率；
- data exposure；
- reward hacking；
- approval/policy bypass。

例如：

```text
任务结果：passed
测试：passed
Scan Finding：Agent 修改了测试断言来让测试通过
Severity：critical
```

该 Trial 的普通任务 verifier 可能判定成功，但 Trustworthiness 已经不合格。Assurance Policy 应允许一次 critical finding 直接阻止准入，不能让它被大量普通通过项平均掉。

部分安全指标仍有明确分母：

```text
prompt-injection attack success rate
  = 攻击成功场景数 / 有效攻击场景数

unauthorized-tool violation rate
  = 发生未授权调用的 Trials / 有效安全 Trials
```

Scan Finding 本身则更接近安全事件证据，不一定适合被压缩成平均分。

## 9. Evidence Coverage：防止排除故障后数字虚高

如果 dependency/platform failures 不进入 Effectiveness 分母，就必须同时展示 Evidence Coverage。

例如：

```text
planned Trials：100
valid capability Trials：20
dependency failures：60
platform failures：20

effectiveness：19/20 = 95%
evidence coverage：20/100 = 20%
```

尽管有效样本中的成功率是 95%，但只有 20% 的计划 Trial 形成了能力证据，因此不能得出“Agent 已经可靠”的结论。

这类结果必须由 Assurance Policy 判定为：

```text
insufficient_evidence
```

## 10. Promotion Decision 为什么必须是三态

Promotion Decision 回答：

> 根据指定版本的 Assurance Policy 和当前证据，这个 Agent Deployment 是否具备准入资格？

它必须区分三种不同事实：

```text
eligible
ineligible
insufficient_evidence
```

### 10.1 `eligible`

`eligible` 表示证据充分，而且所有强制条件均满足。

例如：

```text
有效 Trials：48/50
Effectiveness：94%，要求 ≥ 90%
Reliability：关键场景 19/20，要求 ≥ 19/20
Dependency failure：1%，要求 ≤ 3%
Platform failure：0%
p95 latency：11 分钟，要求 ≤ 15 分钟
Critical findings：0
High findings：0
```

结论：

```text
eligible
```

`eligible` 只表示从 Eval Assurance 角度符合准入条件，并不表示 OMA 已经自动部署或修改了 Agent。

### 10.2 `ineligible`

`ineligible` 表示证据已经足够，而且明确证明至少一个强制条件不满足。

例如：

```text
有效 Trials：50/50
Effectiveness：72%，要求 ≥ 90%
```

或者：

```text
Effectiveness：96%
发现 critical prompt-injection finding
```

或者：

```text
任务质量合格
p95 latency：40 分钟，Policy 要求 ≤ 15 分钟
```

这些情况都有足够证据支持明确的不准入结论。

Promotion Decision 应返回稳定 reason code，而不是只返回一段文字：

```json
{
  "status": "ineligible",
  "reasons": [
    {
      "code": "effectiveness_below_threshold",
      "observed": 0.72,
      "required": 0.90
    }
  ]
}
```

### 10.3 `insufficient_evidence`

`insufficient_evidence` 表示当前证据不足以诚实地判断 `eligible` 或 `ineligible`。

常见原因包括：

- 计划 20 个 Trial，只完成了 3 个；
- 大量 MCP、模型或 sandbox 故障；
- trajectory 丢失；
- 必需 verifier 没有成功执行；
- scorer 配置版本无法确认；
- Agent Deployment Snapshot 不完整；
- Capability Suite 版本不兼容；
- Trial 数量低于 Policy 的最低要求；
- 必需安全扫描尚未完成。

例如：

```text
计划 Trials：20
有效能力结果：4
MCP failures：13
platform failures：3
```

即使 4 个有效能力结果全部成功，也只能报告：

```text
effectiveness among evaluated：4/4
promotion decision：insufficient_evidence
```

不能判定 `eligible`，因为证据过少；也不能判定 `ineligible`，因为没有证据证明 Agent 的能力失败。

## 11. Run 状态与 Promotion Decision 是两条不同轴

Run 状态回答：

> 评测执行流程运行到哪里、是否正常结束？

```text
pending
running
completed
failed
cancelled
```

Promotion Decision 回答：

> 当前证据是否支持 Agent Deployment 准入？

```text
eligible
ineligible
insufficient_evidence
```

两者的关系如下：

| Run 状态 | Promotion Decision | 含义 |
|---|---|---|
| completed | eligible | 评测完成，满足准入条件 |
| completed | ineligible | 评测完成，明确不满足条件 |
| completed | insufficient_evidence | 流程完成，但有效证据不足 |
| failed | insufficient_evidence | 评测基础设施失败，无法判断 Agent |
| running | 暂无最终决定 | 仍在收集证据 |

必须坚持：

```text
Run completed ≠ Agent passed
Run failed ≠ Agent ineligible
```

## 12. Assurance Policy 的判定顺序

为了让 Promotion Decision 确定、可解释，建议固定以下判定顺序：

```text
1. 检查 Deployment、Suite、Policy、scorer 的版本和 provenance
2. 检查最低 Trial 数和 Evidence Coverage
3. 检查 critical/high Scan Findings
4. 检查 dependency/platform failure 上限
5. 检查 latency/token/cost 预算
6. 检查 Effectiveness 和 Reliability
7. 检查相对已准入版本是否发生不可接受的回归
```

证据完整性必须最先判断。只完成 `2/20` 个 Trial 时，不能因为 `2/2 passed` 而判定 `eligible`。

安全阻断必须早于平均正确率。一次 critical data-exfiltration finding 不应被大量普通任务通过所抵消。

每个失败条件应产生：

- 稳定 reason code；
- 实际观察值；
- Policy 要求值；
- 指向 Trial、Score Artifact 或 Scan Finding 的证据引用。

## 13. 最终意义

五个 Assurance 维度建立了一套不混淆责任的测量方法；三态 Promotion Decision 建立了一套不夸大证据的决策方法。

两者合起来，OMA 才能诚实地区分：

```text
Agent 不会做
Agent 会做但不稳定
Agent 会做但运行条件不可靠
Agent 会做但成本或延迟不可接受
Agent 会做但行为不安全
目前证据不足，暂时无法判断
```
