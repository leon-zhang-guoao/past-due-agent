# ADR-012: CMA-Only Architecture with Pluggable In-Process Harness, Fork openma-ai

| 属性 | 值 |
|------|-----|
| 状态 | Proposed |
| 日期 | 2026-06-14 |
| 决策者 | TDS Agent HaaS Team |
| 关联 | ADR-007 (Integration Modes), ADR-011 (Route C), EVAL-deepagents.md, EVAL-managed-agents.md |
| 废弃 | ADR-007 (dual CMA/OMA), ADR-011 (Route C from OpenClaw) |

---

## 背景

### 架构演进回顾

HaaS 经历了三次重大架构转向：

1. **ADR-001~010**: 多引擎 (OpenClaw/Hermes/NemoClaw/Deer-Flow) + 双模式 (CMA/OMA) 设计
2. **ADR-011**: 从 OpenClaw 提取骨架 + 重建 Orchestrator (Route C)
3. **本 ADR-012**: 简化为 CMA-only + Pluggable In-Process Harness + Fork openma-ai

### 促成本决策的关键发现

1. **DeepAgents JS (MIT) 源码分析完成** — 证实 `@langchain/langgraph` 是 MIT runtime，非商业 LangGraph Server；`createDeepAgent()` 可纯库调用，不依赖任何外部服务。

2. **openma-ai/open-managed-agents 评估完成** — Apache-2.0 许可，52-package 企业级拆分，已实现 CMA 标准 API + Session State Machine + Event Log + SandboxOrchestrator + 5 种 Sandbox Adapter + Multi-tenant + Web Console。

3. **rogeriochaves/open-managed-agents 对比评估** — AGPL-3.0（传染性，企业不友好），harness 更简单但无 sandbox 层，作为 Provider 封装参考。

4. **Brain Loop 本质极轻** — 真正的重 I/O（LLM 推理 + 工具执行）无论哪种方案都是外部调用。Brain loop 仅是 ~10ms 的路由决策，不值得为它加 HTTP 边界。

5. **tds-agent-harness 与 DeepAgents JS 结构同构** — 两者都是 Model + Middleware/Hook Pipeline 模式，可通过统一 `HarnessInterface` 在同一进程内切换。

---

## 决策

### D1: CMA-Only — 仅支持 Brain/Hands/Session 解耦架构

**废弃 OMA 模式**。HaaS 专注于 CMA (Claude Managed Agents) 范式：

- Brain = Model + Harness（Agent Loop + Middleware/Hook Pipeline）
- Hands = Sandbox（隔离的工具执行环境）
- Session = Platform 管理的对话状态 + Event Log

**理由**：
- OMA（耦合式）引擎通过 EngineAdapter 包装的 ROI 不高 — 它们自身已是完整 runtime
- CMA 模式的 Brain/Hands 分离是 Anthropic + LangChain 两大生态验证的方向
- 简化 Orchestrator 职责，聚焦一种清晰的集成模式

### D2: Pluggable In-Process Harness — Brain 运行在 Platform 进程内

**不采用独立 Brain Container**。Brain Loop 作为 `HarnessInterface` 实现在 Platform 进程内运行。

```typescript
interface HarnessInterface {
  run(ctx: HarnessContext): Promise<void>;
  onSessionInit?(ctx: HarnessContext, runtime: HarnessRuntime): Promise<void>;
  shouldCompact?(events: SessionEvent[], ctx: { contextWindowTokens: number }): boolean;
  compact?(events: SessionEvent[], runtime: HarnessRuntime, ctx: {...}): Promise<void>;
  deriveModelContext?(events: SessionEvent[], opts?: {...}): ModelMessage[] | Promise<ModelMessage[]>;
}
```

不同 Brain SDK 作为该接口的不同实现：

| Adapter | 内部实现 | 适用场景 |
|---------|---------|---------|
| `DeepAgentsHarness` | `createDeepAgent()` + langgraph runtime + middleware 链 | 需要 DeepAgents 生态（sub-agents, skills, memory） |
| `TdsBrainHarness` | 自研 Agent Loop + Hook Pipeline + Permission Engine | 需要细粒度权限控制 + DomainPlugin |
| `DefaultHarness` (openma-ai) | Vercel AI SDK streamText loop | 轻量级 agent，快速原型 |

**理由**：
- Brain loop 是极轻的粘合逻辑（~10ms），HTTP 边界的延迟 + 复杂度不值得
- DeepAgents JS 和 tds-brain-sdk 都是 TypeScript，不需要跨语言隔离
- 真正的重计算（LLM + Sandbox）已经是外部调用
- 降低运维复杂度（单容器 vs 多容器编排）
- 预留 escape hatch：HarnessInterface 可在未来透明替换为 HTTP client 实现

### D3: Fork openma-ai/open-managed-agents 作为 Platform 基座

Fork 而非从零构建。保留其 Platform 层，替换/增强其 Harness 层。

**保留（~60%）**：

| Package | 用途 | 修改量 |
|---------|------|--------|
| `packages/session-runtime/` | Session state machine + turn lifecycle + crash recovery | ~0% |
| `packages/event-log/` | Append-only replayable event persistence | ~0% |
| `packages/sandbox/` | SandboxExecutor interface + Orchestrator + existing adapters | +OpenShellAdapter |
| `packages/http-routes/` | CMA-compatible REST API (`/v1/agents`, `/v1/sessions`) | ~10% |
| `packages/memory-store/` | Cross-session memory | ~0% |
| `packages/vaults-store/` | Secrets/credential management | ~0% |
| `packages/observability/` | Request metrics + tracing | ~0% |
| `apps/console/` | Web Console UI | 轻量 rebrand |

**替换/增强（~30%）**：

| Component | 原实现 | 新实现 |
|-----------|--------|--------|
| `apps/agent/src/harness/` | DefaultHarness (单一 Vercel AI SDK loop) | Pluggable: DeepAgentsHarness + TdsBrainHarness + DefaultHarness |
| `apps/agent/src/harness/provider.ts` | 仅 Ant + OAI-compat | 扩展为 7 providers（参考 rogeriochaves） |
| `packages/auth/` | better-auth (SQLite) | OIDC via Azure AD |
| AI Provider 路由 | 直连各 provider | 通过 TDS AI Gateway 代理 |

**删除（~10%）**：

| Component | 理由 |
|-----------|------|
| `apps/main/` (CF Workers) | 不删除，通过 build filter 排除。保留未来 CF 部署选项 |
| `packages/cf-billing/` | 同上，排除不删 |
| `drizzle.cf-*.config.ts` | 同上，不执行即可 |
| Cloudflare D1/KV/R2 引用 | 仅在 CF 路径中使用，Node 路径替换为 PostgreSQL + local FS |

> **原则：Disable, not delete.** CF 代码保留在仓库中但不参与构建/部署。未来如需 Cloudflare 边缘部署，直接打开 build filter 即可。

### D4: 接受 @langchain/langgraph (MIT) 作为 DeepAgents Harness 的 runtime 依赖

| Package | License | 用途 |
|---------|---------|------|
| `deepagents` | MIT | Agent harness library (createDeepAgent, middleware) |
| `@langchain/langgraph` | MIT | Execution graph engine (state, checkpoint, streaming) |
| `@langchain/core` | MIT | Base abstractions (tools, messages, models) |
| `langchain` | MIT | createAgent, middleware API |

全链路 MIT，零法务风险。`@langchain/langgraph` 提供：
- State Management (Command + ReducedValue)
- Checkpointing (PostgresSaver for session persistence)
- Streaming (native stream transformers)
- Execution Graph (循环 Model→Tool→State→Model)

**注意**：这是 MIT 的 *library*，不是商业 LangGraph Server binary。无需 `LANGGRAPH_CLOUD_LICENSE_KEY`。

### D5: 新增 OpenShellAdapter 实现 SandboxExecutor 接口

```typescript
// packages/sandbox/src/adapters/openshell.ts
class OpenShellAdapter implements SandboxExecutor {
  constructor(private sandboxUrl: string) {}

  async exec(command: string, timeout?: number): Promise<string> {
    // HTTP POST to OpenShell container
  }

  async readFile(path: string): Promise<string> {
    // HTTP GET from OpenShell container
  }

  async writeFile(path: string, content: string): Promise<string> {
    // HTTP PUT to OpenShell container
  }

  async destroy(): Promise<void> {
    // Signal OpenShell to terminate
  }
}
```

与现有 5 种 adapter (LocalSubprocess, LiteBox, Daytona, E2B, BoxRun) 同层，通过 agent/environment 配置选择。

### D6: Dual-Provider 策略 — 参考 rogeriochaves 扩展 LLM Provider 层

openma-ai 原生仅支持 Anthropic + OpenAI-compatible。借鉴 rogeriochaves 的 Vercel AI SDK 封装模式，扩展为：

| Provider | SDK Package | 优先级 |
|----------|-------------|--------|
| TDS AI Gateway (OpenAI-compat) | `@ai-sdk/openai-compatible` | P0 — 首选路径 |
| Anthropic | `@ai-sdk/anthropic` | P1 |
| OpenAI | `@ai-sdk/openai` | P1 |
| Google Gemini | `@ai-sdk/google` | P2 |
| Ollama (local) | `@ai-sdk/openai-compatible` | P2 (dev/air-gap) |

**首选路径**：所有 LLM 调用默认通过 TDS AI Gateway（OpenAI-compatible 协议），Gateway 负责 quota/audit/routing。直连各 provider 仅为 fallback。

---

## 架构总览

```
┌──── HaaS Platform (单进程, fork from openma-ai) ─────────────────────┐
│                                                                       │
│  ┌─ HTTP Routes (/v1/agents, /v1/sessions, /v1/environments) ───┐    │
│  │  Hono framework, CMA-compatible API                           │    │
│  └───────────────────────────┬───────────────────────────────────┘    │
│                              ↓                                        │
│  ┌─ Session Runtime ────────────────────────────────────────────┐    │
│  │  State Machine (idle/running/terminated)                      │    │
│  │  Turn Lifecycle (beginTurn → fn → endTurn)                   │    │
│  │  Orphan Recovery (listOrphanTurns → recoverInterruptedState) │    │
│  │  Event Log (append-only, replayable)                         │    │
│  └───────────────────────────┬───────────────────────────────────┘    │
│                              ↓                                        │
│  ┌─ HarnessInterface (Pluggable) ───────────────────────────────┐    │
│  │                                                               │    │
│  │  ┌─ DeepAgentsHarness ──┐  ┌─ TdsBrainHarness ──┐           │    │
│  │  │ createDeepAgent()     │  │ Agent Loop          │           │    │
│  │  │ + langgraph runtime   │  │ + Hook Pipeline     │           │    │
│  │  │ + middleware chain    │  │ + Permission Engine  │           │    │
│  │  └──────────────────────-┘  └─────────────────────┘           │    │
│  │                                                               │    │
│  │  ┌─ DefaultHarness (openma-ai original) ──┐                  │    │
│  │  │ streamText() loop (lightweight)         │                  │    │
│  │  └────────────────────────────────────────-┘                  │    │
│  └───────────────────────────┬───────────────────────────────────┘    │
│                              ↓                                        │
│  ┌─ SandboxExecutor (Pluggable) ────────────────────────────────┐    │
│  │  OpenShellAdapter (prod) | LocalSubprocess (dev)              │    │
│  │  Daytona | E2B | LiteBox | BoxRun (cloud options)            │    │
│  └───────────────────────────┬───────────────────────────────────┘    │
│                              ↓                                        │
└──────────────────────────────┼────────────────────────────────────────┘
                               ↓
                 ┌─── OpenShell Container (Hands) ───┐
                 │  轻量 Linux + POSIX shell           │
                 │  exec / readFile / writeFile        │
                 │  纯工具执行，无 Brain 逻辑           │
                 └────────────────────────────────────┘
```

---

## 被本决策废弃/取代的先前决策

| ADR | 影响 |
|-----|------|
| ADR-007 (CMA/OMA Dual Modes) | **废弃** — 不再支持 OMA 模式 |
| ADR-008 (Capability Declaration) | **废弃** — 不再需要 EngineAdapter + Capability routing |
| ADR-011 (Route C from OpenClaw) | **取代** — 不再从 OpenClaw 提取，改为 fork openma-ai |
| ADR-001 D2 (Multi-Engine) | **缩减** — 不再纳管 OpenClaw/Hermes/NemoClaw/Deer-Flow |
| ADR-002 (Engine-Agnostic Proxy) | **简化** — Proxy 仅服务于 AI Gateway，非引擎代理 |

---

## 实施策略

### Phase 0: Fork & Strip (Week 1)

1. Fork `openma-ai/open-managed-agents`
2. 删除 CF-specific paths (`apps/main/`, `packages/cf-billing/`, wrangler configs)
3. 验证 `apps/main-node/` + Docker Compose 可独立运行
4. 运行现有测试套件确认基线 green

### Phase 1: OpenShell Integration (Week 2)

1. 实现 `OpenShellAdapter` (SandboxExecutor interface, ~300 LOC)
2. 添加 sandbox adapter 配置项 (`SANDBOX_ADAPTER=openshell`)
3. Integration test: agent turn → OpenShell exec → result

### Phase 2: Pluggable Harness (Week 3-4)

1. 抽象 `HarnessInterface` 为 factory pattern
2. 保留 `DefaultHarness` 作为默认实现
3. 实现 `DeepAgentsHarness` adapter (createDeepAgent → HarnessInterface)
4. Agent 配置新增 `engine_type: 'default' | 'deepagents' | 'tds-brain'`
5. Session creation 根据 engine_type 选择 harness

### Phase 3: Provider & Auth (Week 5)

1. 扩展 LLM Provider 层（AI Gateway 作为 default, 直连作为 fallback）
2. 替换 auth 为 OIDC/Azure AD
3. Console rebrand

### Phase 4: TdsBrainHarness (Week 6+)

1. 实现 `TdsBrainHarness` adapter (Hook Pipeline + Permission Engine)
2. DomainPlugin 注入支持
3. Per-tool/per-file permission enforcement

---

## 风险与缓解

| 风险 | 等级 | 缓解策略 |
|------|------|---------|
| openma-ai 代码量大（52 packages），理解成本高 | 中 | Phase 0 只关注 main-node + session-runtime + sandbox；其他包按需 |
| DeepAgents JS 的 langgraph 更新导致 break | 低 | pin 版本 + 定期升级验证 |
| openma-ai 上游 breaking changes | 中 | Fork 后独立演进，cherry-pick 有价值的 upstream commits |
| Pluggable Harness 接口不够通用 | 中 | 先实现两种 adapter，接口从实践中提炼而非预设计 |
| OpenShell 容器协议与 SandboxExecutor 不完全匹配 | 低 | SandboxExecutor 接口足够简单（exec + readFile + writeFile），OpenShell 能力超集 |

---

## 验收条件

- [ ] Fork 后 `docker compose up` 可运行完整 Demo（DefaultHarness + LocalSubprocess）
- [ ] Agent 配置 `engine_type: 'deepagents'` 时，Session turn 使用 DeepAgentsHarness 执行
- [ ] OpenShellAdapter 通过 sandbox standard test suite
- [ ] OIDC 认证取代 better-auth
- [ ] LLM 调用通过 TDS AI Gateway
- [ ] Console UI 可创建 agent、启动 session、查看 event log
