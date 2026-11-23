# Harness model capabilities and budgets

Updated: 2026-11-17

The three Node harnesses use the same capability resolver in
`apps/agent/src/harness/shared/model-capabilities.ts`. The registry identifies
the model's published ceiling; it does not know the lower limits that a company
gateway or deployment may apply. Agent metadata is the per-deployment override.

| Model family | Context window | Max input | Max output | OMA request output default |
|---|---:|---:|---:|---:|
| Azure GPT-6 (`gpt-6-*`) | 1,050,000 | 922,000 | 128,000 | 32,000; Default can retry an empty `length` response once at 128,000 |
| Claude Opus 4.6/4.7, Sonnet 4.6 | 1,000,000 | bounded by window and output allowance | Provider limit is not encoded | 4,096 |
| Claude Haiku 4.5, other recognized Claude IDs | 200,000 | bounded by window and output allowance | Provider limit is not encoded | 4,096 |
| MiniMax IDs | 1,000,000 | bounded by window and output allowance | Provider limit is not encoded | 4,096 |
| Unknown model | 32,768 conservative OMA fallback | 28,672 | 4,096 | 4,096 |

| Harness | How the registry is applied |
|---|---|
| Default | Checks and compacts every Node model request against the effective input budget; sets the per-request output allowance and supports one empty-length recovery. |
| Strands | Maps the effective input/output budget to `contextWindowLimit` and `maxTokens`; Strands continues to own its native conversation manager. |
| DeepAgents JS | Enforces the effective input budget in the model adapter and sends the output allowance; DeepAgents continues to own native summarization. |

GPT-6 ceilings come from the [Azure reasoning-model documentation](https://learn.microsoft.com/en-us/azure/foundry/openai/how-to/reasoning).
The 32,000 default is an OMA starting allowance, not a provider maximum. The
retry only applies to an empty `finish_reason=length` result with no tool calls
or visible text, and occurs once. It retains at least `min(input budget, 16,384)`
tokens for retry input and therefore stays within the effective context window.
If `context_output_tokens` is explicitly set, that value also caps the retry,
so a gateway-specific limit is respected.

Budget resolution is shared by Default, Strands and DeepAgents. Default applies
the input check and output allowance on each model request. Strands maps these
to its context and max-token settings. DeepAgents applies them in its LangChain
model adapter. The third-party harnesses retain their native compaction and
conversation management; the registry supplies consistent limits rather than
replacing those mechanisms. For Strands and DeepAgents, budgets are enabled for
recognized models, explicit Agent metadata budgets, or when the durable
tool-result projection is active. This preserves existing behavior for
unrecognized gateway aliases that have no configured limits.

Supported Agent metadata overrides:

- `context_window_tokens`: deployment context limit.
- `context_input_tokens`: deployment input limit; clamped by context window
  and the recognized model's maximum input.
- `context_output_tokens`: deployment output limit; clamped by context window
  and any recognized model maximum output.

These settings live in the Agent metadata object and require publishing a new
Agent version for new Sessions. Existing Session snapshots are unchanged.

The registry currently preserves known context estimates for Claude and
MiniMax. It intentionally does not claim undocumented maximum output values for
those providers. For unknown models, the 32,768-token OMA fallback is used to
keep compaction and request guards aligned until an operator supplies a limit.
