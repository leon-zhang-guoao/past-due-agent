# Strands Harness Integration Spec

**Status**: proposed for implementation review
**Owner**: agent runtime workstream
**Last updated**: 2026-07-06
**Target branch**: `strands-harness-spec`

## Why this doc exists

OMA already has a strong platform runtime:

- `SessionDO` owns session lifecycle and the event log
- `buildTools()` builds the platform tool surface
- `resolveModel()` resolves model cards and provider credentials
- `runtime.broadcast*()` defines the wire contract seen by clients

The goal of this work is **not** to replace that runtime. The goal is to add
`strands-ts` as a **new optional harness** so OMA can host a richer
orchestration engine without changing the platform truth model.

This document defines the integration boundary, Phase 1 scope, adapter
interfaces, event flow, risks, test plan, and implementation sequence.

## Problem statement

Today OMA's default harness is a single concrete orchestration loop built around
AI SDK `streamText()`. It is effective, but higher-order orchestration features
such as hooks, middleware, plugin-style extensions, richer retry strategies, and
future multi-agent orchestration are easier to express in `strands-ts`.

We want to add those capabilities without:

- replacing OMA session infrastructure
- introducing a second source of truth for session state
- rewriting the platform tool/model/runtime stack
- regressing the current `default` harness

## Goals

- Add a new `harness: "strands"` option for OMA agents.
- Keep OMA platform infrastructure unchanged as the host runtime.
- Make `StrandsHarness` produce standard OMA session events.
- Support a minimal but useful Phase 1:
  - text input/output
  - basic built-in tool execution
  - usage reporting
  - abort/cancel wiring
  - replay from OMA history
- Keep `default` harness behavior unchanged.

## Non-goals

- Replacing `default` harness.
- Replacing `SessionDO`, OMA event log, or OMA recovery flow.
- Letting Strands `SessionManager` become the source of truth.
- Replacing `buildTools()` or `resolveModel()`.
- Phase 1 parity for custom-tool confirmation, MCP parity, or `call_agent_*`.
- Phase 1 parity for thinking-stream fidelity or prompt-cache strategy.
- Phase 1 support for Strands Graph/Swarm or full plugin surface exposure.

## Platform vs harness boundary

### OMA platform responsibilities

The following remain platform-owned and must not be replaced by Strands:

- Session lifecycle and persistence in `SessionDO`
- Append-only event log and recovery model
- Tool construction via `buildTools()`
- Model-card and provider resolution via `resolveModel()`
- System prompt assembly via `composeSystemPrompt()`
- Sandbox lifecycle and resource mounting
- Tool confirmation and governance flows
- Usage aggregation and session/thread accounting
- Client-facing event wire contract via `runtime.broadcast*()`

### Strands harness responsibilities

The new harness owns only orchestration concerns:

- Adapting OMA history into Strands-readable messages
- Adapting OMA model/tool surfaces into Strands interfaces
- Running the Strands agent loop
- Translating Strands stream/output events back into OMA events

## High-level architecture

```text
SessionDO
  -> resolveHarness("strands")
  -> StrandsHarness.run(ctx)
     -> StrandsHistoryAdapter
     -> StrandsModelAdapter
     -> StrandsToolAdapter
     -> Strands Agent
     -> StrandsEventBridge
     -> runtime.broadcast(...)
```

Design rule:

- OMA remains the host runtime.
- Strands becomes an orchestration engine inside that runtime.

## Phase scope

### Phase 1: minimum viable integration

Supported:

- `harness: "strands"`
- text conversation
- OMA built-in tools with supported tool shape
- usage reporting
- abort/cancel signal propagation
- minimal history replay
- standard OMA `agent.message`, `agent.tool_use`, `agent.tool_result` output

Phase 1 built-in tool whitelist:

- `bash`
- `read`
- `write`
- `edit`
- `glob`
- `grep`

Phase 1 excluded tool families:

- `web_fetch`
- `web_search`
- browser tools
- `schedule`
- `cancel_schedule`
- `list_schedules`
- all `mcp_*`
- all `call_agent_*`

Partially supported or intentionally simplified:

- `agent.thinking` replay
- streaming fidelity for reasoning and tool-input streams
- provider cache strategy parity
- unsupported tool types fail fast or are explicitly excluded

Not supported in Phase 1:

- custom tool confirmation round-trip
- `user.custom_tool_result`
- MCP event-family parity
- `call_agent_*` thread sent/received parity
- multimodal replay parity
- Strands SessionManager as persistence
- Strands Graph/Swarm exposure

Phase 1 decisions:

- Strands does not own persistence; OMA event log remains the only truth source.
- `resolveModel()` and `buildTools()` remain platform-owned.
- Unsupported tool shapes must fail fast with a clear, explicit error.
- Thinking-stream fidelity and provider cache-strategy parity are deferred.
- `default` harness behavior must remain unchanged.

### Phase 2: platform parity expansion

Candidate additions:

- custom tool confirmation support
- MCP tool event parity
- `call_agent_*` parity and thread lineage bridging
- improved thinking-stream fidelity
- provider cache strategy reuse
- richer configuration surface under agent metadata

## Component design

### `StrandsHarness`

Suggested file:

- `apps/agent/src/harness/strands-loop.ts`

Responsibilities:

- implement `HarnessInterface`
- coordinate all adapters
- create and run a Strands agent from OMA context
- ensure canonical OMA event emission

### `StrandsHistoryAdapter`

Suggested file:

- `apps/agent/src/harness/strands/history-adapter.ts`

Responsibilities:

- input: `SessionEvent[]`
- output: Strands `Message[]`
- replay the minimal event subset required to continue a conversation

Phase 1 mapping target:

- `user.message`
- `agent.message`
- `agent.tool_use`
- `agent.tool_result`

### `StrandsModelAdapter`

Suggested file:

- `apps/agent/src/harness/strands/model-adapter.ts`

Responsibilities:

- input: OMA-resolved `LanguageModel`
- output: Strands-compatible model interface
- preserve OMA provider/model-card/runtime ownership
- propagate abort and usage signals

### `StrandsToolAdapter`

Suggested file:

- `apps/agent/src/harness/strands/tool-adapter.ts`

Responsibilities:

- input: `Record<string, unknown>` from OMA tool build
- output: Strands `Tool[]`
- wrap OMA tool schema, invocation, and output normalization

### `StrandsEventBridge`

Suggested file:

- `apps/agent/src/harness/strands/event-bridge.ts`

Responsibilities:

- input: Strands stream events and final result
- output: OMA `runtime.broadcast*()` calls and canonical session events

### Shared helper extraction

Suggested file:

- `apps/agent/src/harness/shared/tool-event-bridge.ts`

Suggested extracted helpers from `default-loop.ts`:

- `emitToolCallEvent`
- `emitToolResultEvent`
- `normalizeToolOutputForWire`
- `isBuiltinTool`
- `extractMcpServerName`

These helpers are platform wire-contract logic and should be reusable by both
`default` and `strands`.

## Detailed interface sketches

### `StrandsModelAdapter`

```ts
import type { LanguageModel } from "ai";

export interface StrandsModelAdapterOptions {
  omaModel: LanguageModel;
  systemPrompt?: string;
  abortSignal?: AbortSignal;
  reportUsage?: (inputTokens: number, outputTokens: number) => Promise<void>;
}

export interface AdaptedStrandsModel {
  model: StrandsModel;
}

export interface StrandsModel {
  modelId?: string;
  streamAggregated(
    messages: StrandsMessage[],
    options: StrandsStreamOptions,
  ): AsyncGenerator<
    StrandsModelStreamEvent | StrandsContentBlock,
    StrandsAggregatedResult,
    undefined
  >;
}

export class StrandsModelAdapter {
  static create(options: StrandsModelAdapterOptions): AdaptedStrandsModel;
}
```

Adapter obligations:

- use the already-resolved OMA model object
- adapt OMA stream semantics into Strands model semantics
- propagate abort signal
- report usage through OMA callback

### `StrandsToolAdapter`

```ts
export interface StrandsToolAdapterOptions {
  tools: Record<string, unknown>;
}

export interface AdaptedStrandsTool {
  name: string;
  tool: Tool;
}

export interface AdaptSingleToolOptions {
  toolName: string;
  omaTool: unknown;
}

export class StrandsToolAdapter {
  static adaptAll(options: StrandsToolAdapterOptions): AdaptedStrandsTool[];
}

export class OmaToolBackedStrandsTool extends Tool {
  readonly name: string;
  readonly description: string;
  readonly toolSpec: ToolSpec;

  constructor(options: AdaptSingleToolOptions);

  stream(toolContext: ToolContext): ToolStreamGenerator;
}
```

Adapter obligations:

- preserve tool name and schema where possible
- invoke the underlying OMA tool safely
- normalize output into Strands `ToolResultBlock`
- fail fast for unsupported tool shapes in Phase 1

## `StrandsHarness.run(ctx)` pseudocode

```ts
async run(ctx: HarnessContext): Promise<void> {
  const events = ctx.runtime.history.getEvents();

  const messages = StrandsHistoryAdapter.toMessages(events);

  const strandsTools = StrandsToolAdapter.adaptAll({
    tools: ctx.tools,
  });

  const { model } = StrandsModelAdapter.create({
    omaModel: ctx.model,
    systemPrompt: ctx.systemPrompt,
    abortSignal: ctx.runtime.abortSignal,
    reportUsage: ctx.runtime.reportUsage,
  });

  const bridge = new StrandsEventBridge({
    runtime: ctx.runtime,
    tools: ctx.tools,
  });

  const agent = new StrandsAgent({
    model,
    messages,
    tools: strandsTools.map((entry) => entry.tool),
    systemPrompt: ctx.systemPrompt,
    printer: false,
  });

  const input = extractCurrentUserInput(ctx.userMessage);
  const stream = agent.stream(input);

  let next = await stream.next();
  while (!next.done) {
    await bridge.handleEvent(next.value);
    next = await stream.next();
  }

  await bridge.handleFinalResult(next.value);
}
```

## Event and data flow

### Inputs

- `HarnessContext.agent`
- `HarnessContext.userMessage`
- `HarnessContext.model`
- `HarnessContext.tools`
- `HarnessContext.systemPrompt`
- `HarnessRuntime.history`
- `HarnessRuntime.abortSignal`

### Internal execution

- OMA history is projected into Strands messages
- OMA model is wrapped as a Strands model
- OMA tools are wrapped as Strands tools
- Strands agent loop is executed against the current user input

### Outputs

- `runtime.broadcastStreamStart()`
- `runtime.broadcastChunk()`
- `runtime.broadcastStreamEnd()`
- canonical OMA `agent.message`
- canonical OMA `agent.tool_use`
- canonical OMA `agent.tool_result`
- `runtime.reportUsage()`

## Failure and recovery model

Phase 1 recovery rules:

- OMA event log remains the only source of truth.
- Strands internal state is not persisted independently.
- Replay on restart reconstructs execution state from OMA events.
- Unsupported historical event types may be ignored explicitly by the history adapter.
- Unsupported tool shapes fail fast during tool adaptation.

Implication:

- Recovery remains platform-owned.
- Strands integration must be replay-safe but does not define persistence.

Phase 1 failure policy:

- Unsupported tools are rejected during adaptation instead of being silently skipped.
- Unsupported replay event types may be explicitly ignored by adapter policy if
  they are non-canonical stream-only events.
- Adapter failures should surface as harness failures with a clear error reason
  in the session event stream.

## Testing strategy

### Unit tests

- `StrandsHistoryAdapter`
- `StrandsModelAdapter`
- `StrandsToolAdapter`
- `StrandsEventBridge`

### Integration tests

- `harness: "strands"` text-only turn
- `harness: "strands"` built-in tool turn
- abort/cancel behavior
- usage reporting

### Compatibility tests

- existing `default` harness tests remain green
- `SessionDO` behavior for `default` remains unchanged

### Boundary tests

- unsupported tool shape
- malformed tool result
- interrupted stream
- empty or minimal history replay

## Phase 1 acceptance criteria

Phase 1 is considered complete when all of the following are true:

1. An OMA agent configured with `harness: "strands"` can complete a text-only
   turn successfully.
2. Each Phase 1 built-in tool in the whitelist has at least one passing
   integration-path test through the harness.
3. Mid-turn abort does not corrupt the session and a later turn can continue
   from canonical OMA history.
4. Canonical persisted output remains OMA session events; no secondary Strands
   persistence layer is introduced.
5. Existing `default` harness behavior and tests remain unchanged.

## Implementation plan

### Step 1: finalize this spec

Deliverables:

- reviewed spec
- agreed Phase 1/Phase 2 boundaries
- agreed adapter interfaces
- agreed Phase 1 tool whitelist and exclusions

### Step 2: extract shared helper(s)

Deliverables:

- shared tool-event helper module
- `default` updated to consume helper without behavior change

### Step 3: implement adapters

Deliverables:

- `history-adapter.ts`
- `model-adapter.ts`
- `tool-adapter.ts`

### Step 4: implement `StrandsHarness`

Deliverables:

- `strands-loop.ts`
- harness registry registration

### Step 5: implement event bridge and tests

Deliverables:

- `event-bridge.ts`
- unit and integration coverage for Phase 1 path

### Step 6: Phase 2 design follow-up

Deliverables:

- gap list from Phase 1
- plan for custom-tool confirmation and MCP parity

## Concrete file change plan

This section lists the expected Phase 1 file touch points. It is intentionally
split into `new`, `modify`, and `defer` so implementation can stay narrow.

### New files

#### `apps/agent/src/harness/strands-loop.ts`

Purpose:

- implement `HarnessInterface` as `StrandsHarness`
- coordinate adapters
- run the Strands agent loop using OMA-prepared context

Expected contents:

- `StrandsHarness` class
- `run(ctx)` implementation
- small local helpers such as current-user-input extraction

#### `apps/agent/src/harness/strands/history-adapter.ts`

Purpose:

- convert OMA `SessionEvent[]` into Strands `Message[]`

Expected contents:

- `StrandsHistoryAdapter`
- explicit event mapping policy
- unsupported-event handling policy

#### `apps/agent/src/harness/strands/model-adapter.ts`

Purpose:

- wrap OMA `LanguageModel` into a Strands-compatible model surface

Expected contents:

- `StrandsModelAdapter`
- stream/result/usage conversion logic
- abort propagation wiring

#### `apps/agent/src/harness/strands/tool-adapter.ts`

Purpose:

- wrap supported OMA built-in tools into Strands `Tool` instances

Expected contents:

- `StrandsToolAdapter`
- `OmaToolBackedStrandsTool`
- tool-schema extraction helpers
- unsupported-tool rejection logic

#### `apps/agent/src/harness/strands/event-bridge.ts`

Purpose:

- translate Strands execution events into canonical OMA runtime events

Expected contents:

- `StrandsEventBridge`
- text stream bridging
- tool-use / tool-result bridging
- final result handling

#### `apps/agent/src/harness/shared/tool-event-bridge.ts`

Purpose:

- host reusable OMA tool-event mapping helpers shared by `default` and `strands`

Expected contents:

- extracted helpers from `default-loop.ts`
- no behavior change relative to current default-loop logic

### Modified files

#### `apps/agent/src/index.ts`

Expected modification:

- register `strands` harness in the harness registry

Constraint:

- existing `default` and `acp-proxy` registrations must remain unchanged

#### `apps/agent/src/harness/default-loop.ts`

Expected modification:

- replace in-file tool-event helper definitions with imports from
  `shared/tool-event-bridge.ts`

Constraint:

- no intended behavior change
- no loop restructuring

#### `apps/agent/src/harness/interface.ts`

Expected modification:

- none preferred for Phase 1

Allowed only if required:

- additive typing improvements that benefit all harnesses without changing
  current behavior

#### `apps/agent/src/runtime/session-do.ts`

Expected modification:

- none preferred for Phase 1 beyond using the existing harness registry path

Allowed only if required:

- minimal additive wiring that does not alter session status, recovery, tool
  confirmation, or persistence semantics

### New or modified tests

#### Unit tests

Recommended files:

- `apps/agent/tests/strands/history-adapter.test.ts`
- `apps/agent/tests/strands/model-adapter.test.ts`
- `apps/agent/tests/strands/tool-adapter.test.ts`
- `apps/agent/tests/strands/event-bridge.test.ts`

#### Integration tests

Recommended files:

- `apps/agent/tests/strands-harness.text.test.ts`
- `apps/agent/tests/strands-harness.tools.test.ts`
- `apps/agent/tests/strands-harness.abort.test.ts`

#### Existing test updates

Expected impact:

- small updates only if shared helper extraction changes import locations
- no expected semantic changes to existing `default` harness tests

### Deferred files and areas

The following are intentionally deferred in Phase 1:

- `apps/agent/src/harness/tools.ts`
- `apps/agent/src/harness/provider.ts`
- `apps/agent/src/runtime/recovery.ts`
- `apps/agent/src/runtime/turn-runtime.ts`
- custom-tool confirmation flow in `session-do.ts`
- MCP spawning and MCP event handling
- sub-agent thread-event parity

## Detailed Phase 1 test matrix

### Unit: `StrandsHistoryAdapter`

Must cover:

- `user.message` -> user message projection
- `agent.message` -> assistant message projection
- `agent.tool_use` + `agent.tool_result` round-trip projection
- ignoring non-canonical stream events
- unsupported events handled deterministically

### Unit: `StrandsToolAdapter`

Must cover:

- adaptation of each whitelisted built-in tool
- tool schema extraction
- successful tool invocation path
- normalized tool result output
- fail-fast rejection of excluded tool families

### Unit: `StrandsModelAdapter`

Must cover:

- streaming text path
- usage callback propagation
- abort signal propagation
- final result shape conversion

### Unit: `StrandsEventBridge`

Must cover:

- text stream start/chunk/end lifecycle
- canonical `agent.message` emission
- canonical `agent.tool_use` emission
- canonical `agent.tool_result` emission
- final result handling with and without tool activity

### Integration: text-only harness path

Scenario:

- agent configured with `harness: "strands"`
- one user message
- model returns plain text

Assertions:

- session reaches idle cleanly
- canonical `agent.message` is persisted
- no unexpected tool events emitted

### Integration: built-in tool harness path

Scenario:

- agent configured with `harness: "strands"`
- prompt triggers one whitelisted built-in tool

Assertions:

- `agent.tool_use` is emitted
- `agent.tool_result` is emitted
- assistant completes with canonical `agent.message`

### Integration: abort path

Scenario:

- interrupt a mid-stream strands turn

Assertions:

- stream lifecycle is closed
- no corrupted session state remains
- a follow-up user turn can continue from canonical history

### Compatibility checks

Must verify:

- existing `default` harness tests still pass
- helper extraction does not change canonical event shapes
- no new persistence layer or Strands-owned session state is introduced

## Pre-implementation review checklist

Before coding starts, reviewers should explicitly sign off on:

- Phase 1 whitelist and exclusions
- fail-fast behavior for unsupported tools
- no-persistence rule for Strands
- no-behavior-change rule for `default`
- adapter-first implementation strategy
- acceptance criteria and test matrix

## Open questions

- How much thinking-stream fidelity is necessary for a successful Phase 1 rollout?
- Should provider cache strategy reuse be in Phase 1 or Phase 2?
- Do we want a Phase 1 feature flag beyond `harness: "strands"`?

## Review checklist

- Does the boundary keep OMA as the only session truth source?
- Does the design avoid changing `default` harness behavior?
- Is Phase 1 narrow enough to be implemented safely?
- Are unsupported capabilities explicit instead of implied?
- Are adapters isolated enough to keep future rollback simple?
