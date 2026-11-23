# TDS Managed Agents — Implementation Plan

Current isolated-sandbox scope: [organization-wide primary/standby DNS with manual verification](docs/zh-CN/enterprise-dns-configuration.zh-CN.md) and [work command storage encryption](docs/zh-CN/work-command-storage-encryption.zh-CN.md). Local code is implemented; deployment acceptance is pending. Full secret transport and artifact collection are deferred in the [project TBD list](docs/TBD.md). These current scoped plans take precedence over historical sandbox milestone assumptions below.

Based on ADR-012 decisions. Fork from `openma-ai/open-managed-agents` (Apache-2.0).

---

## Plan Structure

Two major goals, executed sequentially:

| Goal | Objective | Duration | Risk |
|------|-----------|----------|------|
| **Goal 1** | Platform-Sandbox Integration Validation | Week 1-2 | Low — minimal code change, validates core assumption |
| **Goal 2** | Full Platform Implementation | Week 3-8 | Medium — major refactoring |

**Philosophy:** Validate first, then build. Goal 1 proves the openma-ai platform can drive real sandboxes (OpenShell + Daytona). If this fails, we discover it before investing in Goal 2.

---

## Prerequisites ✅

- [x] Fork of openma-ai/open-managed-agents (local)
- [x] OpenShell sandbox environment prepared
- [ ] Daytona OSS sandbox environment (to be prepared after OpenShell validation)

---

# Goal 1: Platform-Sandbox Integration Validation (Week 1-2)

**Success criteria:** Create an agent via openma-ai Console/API → start session → agent executes tools in OpenShell sandbox → results flow back → session completes. Replicate cma-verification scenarios on the open-source platform.

## 1.1 Implement OpenShellAdapter (~200-300 LOC)

**Reference:** `cma-verification/src/poll.ts` shows how OpenShell CLI is invoked:

```bash
openshell sandbox create -g <gateway> --name <name> --from <image> --policy <file> -- sh -c "<cmd>"
```

openma-ai's sandbox interface requires a different pattern — `SandboxExecutor` (programmatic, not CLI-driven). Two options:

### Option A: CLI-based adapter (fastest, matches cma-verification)

```typescript
// packages/sandbox/src/adapters/openshell.ts
import { execSync, spawn } from "node:child_process";
import type { SandboxExecutor } from "../ports";
import type { SandboxFactory, SandboxContext } from "../ports";

class OpenShellSandbox implements SandboxExecutor {
  private name: string;

  constructor(
    private gateway: string,
    private workdir: string,
    sessionId: string,
  ) {
    this.name = `tma-${sessionId.slice(0, 12)}`;
  }

  async exec(command: string, timeout?: number): Promise<string> {
    const timeoutMs = (timeout ?? 120) * 1000;
    const result = execSync(
      `openshell sandbox exec ${this.name} -- sh -c ${JSON.stringify(command)}`,
      { timeout: timeoutMs, encoding: "utf-8" },
    );
    return result;
  }

  async readFile(path: string): Promise<string> {
    return this.exec(`cat ${JSON.stringify(path)}`);
  }

  async writeFile(path: string, content: string): Promise<string> {
    // Upload via exec + heredoc or openshell cp
    await this.exec(`cat > ${JSON.stringify(path)} << 'TMAEOF'\n${content}\nTMAEOF`);
    return path;
  }

  async destroy(): Promise<void> {
    try {
      execSync(`openshell sandbox delete ${this.name}`, { stdio: "ignore" });
    } catch { /* ignore */ }
  }
}

export const sandboxFactory: SandboxFactory = async (ctx: SandboxContext) => {
  const gateway = process.env.OPENSHELL_GATEWAY ?? "local";
  const image = process.env.OPENSHELL_IMAGE ?? "ubuntu:22.04";
  const policyFile = process.env.OPENSHELL_POLICY ?? "";

  // Create sandbox on demand
  const name = `tma-${ctx.sessionId.slice(0, 12)}`;
  const args = [
    "sandbox", "create",
    "-g", gateway,
    "--name", name,
    "--from", image,
    ...(policyFile ? ["--policy", policyFile] : []),
  ];
  execSync(`openshell ${args.join(" ")}`, { stdio: "ignore" });

  return new OpenShellSandbox(gateway, ctx.workdir, ctx.sessionId);
};
```

### Option B: HTTP-based adapter (if OpenShell exposes REST API)

If your OpenShell setup has an HTTP gateway, implement via `fetch()` instead of `execSync()`. Same interface, different transport.

**Recommendation:** Start with Option A (CLI) since cma-verification already proves it works. Switch to HTTP if latency is a concern.

### Registration

```typescript
// apps/main-node/src/index.ts — add to SANDBOX_PROVIDER_PATHS
const SANDBOX_PROVIDER_PATHS: Record<string, string> = {
  subprocess: "@open-managed-agents/sandbox/adapters/local-subprocess",
  openshell:  "@open-managed-agents/sandbox/adapters/openshell",    // NEW
  daytona:    "@open-managed-agents/sandbox/adapters/daytona",
  // ...
};
```

## 1.2 Configure & Deploy openma-ai with OpenShell

**Environment:**

```bash
# .env for openma-ai main-node
SANDBOX_PROVIDER=openshell
OPENSHELL_GATEWAY=<your-gateway>       # e.g. "local" or "podman://..."
OPENSHELL_IMAGE=ubuntu:22.04           # or custom agent image
OPENSHELL_POLICY=./policies/default.yaml

# LLM — use existing Anthropic key or TDS AI Gateway
ANTHROPIC_API_KEY=sk-ant-xxx
# or
ANTHROPIC_BASE_URL=http://ai-gateway:8080
```

**Boot:**

```bash
docker compose up   # or pnpm --filter @open-managed-agents/main-node start
```

## 1.3 End-to-End Validation Scenarios

Replicate cma-verification's scenarios but on the openma-ai platform:

### Scenario 1: Basic Tool Execution

1. **Create agent** (via Console or REST API):
   ```json
   {
     "name": "code-reviewer",
     "system": "You are a code review assistant. Use bash to inspect files.",
     "model": { "provider": "anthropic", "name": "claude-sonnet-4-6" }
   }
   ```

2. **Create session** → send message: "List files in /workspace and summarize the README"

3. **Verify:**
   - [ ] Agent calls `bash` tool → OpenShell `exec()` fires
   - [ ] File content returns from sandbox
   - [ ] Agent produces summary
   - [ ] Event log records tool_use + tool_result
   - [ ] Session status transitions: idle → running → idle

### Scenario 2: File Read/Write

1. Send: "Create a file /workspace/hello.py with a hello world script, then run it"
2. **Verify:**
   - [ ] `writeFile()` → file appears in sandbox
   - [ ] `exec("python3 /workspace/hello.py")` → output captured
   - [ ] Agent reports success

### Scenario 3: Multi-turn with State Persistence

1. Turn 1: "Install numpy in the sandbox"
2. Turn 2: "Write a script that uses numpy to compute pi to 100 digits"
3. Turn 3: "Run the script"
4. **Verify:**
   - [ ] State persists across turns (same sandbox)
   - [ ] Installed packages survive between turns
   - [ ] Event log shows complete 3-turn history

### Scenario 4: Error Recovery (from cma-verification scenario design)

1. Send a task that takes > 30s
2. Mid-execution: kill the sandbox container manually
3. **Verify:**
   - [ ] Platform detects sandbox failure
   - [ ] Session transitions to error (or attempts recovery)
   - [ ] No silent data loss

### Scenario 5: Long-running Task (from cma-verification)

1. Send: "Clone this git repo and run a full security audit using available tools"
2. **Verify:**
   - [ ] Multiple tool calls in sequence
   - [ ] Streaming events visible in Console
   - [ ] Session completes without timeout

## 1.4 Daytona OSS Validation (after OpenShell passes)

Once OpenShell is validated, switch to Daytona:

```bash
SANDBOX_PROVIDER=daytona
DAYTONA_BASE_URL=http://daytona-server:3986
DAYTONA_API_KEY=xxx
```

**Rerun Scenarios 1-5.** Daytona adapter already exists in openma-ai — this should be mostly config change + integration testing.

## 1.5 Goal 1 Exit Criteria

- [ ] OpenShell: All 5 scenarios pass
- [ ] Daytona OSS: All 5 scenarios pass
- [ ] Performance: Turn latency < 3s for simple bash exec
- [ ] Stability: 10+ consecutive sessions without platform crash
- [ ] Console UI: Can observe session events in real-time

**After Goal 1 passes → proceed to Goal 2.**

---

# Goal 2: Full Platform Implementation (Week 3-8)

## Phase 0: CF Disable & Baseline ✅ (Already covered by Goal 1 setup)

CF paths: Disable, not delete. Keep all CF code in-tree but exclude from build/deploy pipeline.

```bash
# Daily development — only build/run Node path
pnpm --filter @open-managed-agents/main-node build
pnpm --filter @open-managed-agents/main-node start

# Or via turbo filter:
turbo build --filter='!@open-managed-agents/main' --filter='!@open-managed-agents/integrations'
```

Optional: Move CF-only devDependencies into their respective apps to reduce `pnpm install` time.

---

## Phase 1: Rebranding — open-managed-agents → tds-managed-agents (Week 3-4)

### 1.1 Scope

Total touchpoints: **~2200 occurrences across ~544 files** (including pnpm-lock.yaml).

Actual code changes (Node path + shared packages, excluding CF apps we don't build): **~250 files**. CF apps can be renamed later if/when we enable them.

### 1.2 Rename Strategy

| From | To |
|------|----|
| `@open-managed-agents/*` | `@tds/managed-agents-*` |
| `@openma/sdk` | `@tds/managed-agents-sdk` |
| `@openma/cli` | `@tds/managed-agents-cli` |
| `openma` (brand/UI) | `TDS Managed Agents` |
| `OMA_*` env vars | `TMA_*` env vars |
| `oma-server` (docker) | `tma-server` |
| `openma/main-node:dev` | `tds/managed-agents:dev` |

### 1.3 Execution Order

1. **package.json names** (20 files) — `sed`/`ast-grep` batch rename
2. **import paths** (~300 files) — `@open-managed-agents/X` → `@tds/managed-agents-X`
3. **env vars** (~30 occurrences) — `OMA_` → `TMA_`
4. **docker-compose.yml** — image names, service names
5. **UI branding** — `apps/console/` title, logo, favicon
6. **README/docs** — bulk replace
7. **pnpm-lock.yaml** — `pnpm install` regenerates

### 1.4 Verification

```bash
pnpm install
pnpm run typecheck   # Must pass with zero errors
pnpm run test        # Must match pre-rename pass rate
docker compose up    # Must boot successfully
```

**Exit criteria:** All original tests pass with new names. Docker image builds with new tag.

---

## Phase 2: Pluggable HarnessInterface — DeepAgents & TdsBrain (Week 4-6)

### Background: Existing Registry Pattern

openma-ai **already has a harness registry** — this is the best possible starting point:

```typescript
// apps/agent/src/harness/registry.ts (EXISTING)
const registry = new Map<string, HarnessFactory>();

export function registerHarness(name: string, factory: HarnessFactory) {
  registry.set(name, factory);
}

export function resolveHarness(name?: string): HarnessInterface {
  const key = name || "default";
  return registry.get(key)!();
}

// apps/agent/src/index.ts (EXISTING)
registerHarness("default", () => new DefaultHarness());
registerHarness("acp-proxy", () => new AcpProxyHarness());

// apps/agent/src/runtime/session-do.ts (EXISTING — already supports per-agent harness selection)
let harness: HarnessInterface;
harness = resolveHarness(agent.harness);  // ← reads from agent config!
```

**Key insight: The pluggable architecture ALREADY EXISTS.** We just need to register new implementations.

### 2.1 Phase 2A: DeepAgentsHarness (Week 2-3)

**Goal:** `registerHarness("deepagents", () => new DeepAgentsHarness())`

**New file:** `apps/agent/src/harness/deepagents-loop.ts`

```typescript
import { createDeepAgent } from "deepagents";
import type { HarnessInterface, HarnessContext, HarnessRuntime } from "./interface";

export class DeepAgentsHarness implements HarnessInterface {
  async run(ctx: HarnessContext): Promise<void> {
    const agent = createDeepAgent({
      model: ctx.model,           // from platform's resolved provider
      backend: ctx.sandbox,       // SandboxExecutor → BackendProtocol adapter
      middleware: [...],          // filesystem, subagents, summarization
      systemPrompt: ctx.systemPrompt,
    });

    // Convert platform event history → LangGraph messages
    const messages = this.deriveModelContext(ctx.events);

    // Run agent, stream events back to platform
    const stream = agent.stream({ messages });
    for await (const event of stream) {
      ctx.runtime.broadcast(translateToSessionEvent(event));
    }
  }
}
```

**Key adapter work:**

| Bridge | From (openma-ai) | To (DeepAgents JS) | Effort |
|--------|-------------------|---------------------|--------|
| Sandbox → Backend | `SandboxExecutor` | `SandboxBackendProtocolV2` | ~200 LOC adapter |
| LLM Model | Vercel AI SDK `LanguageModel` | langchain model string | ~50 LOC |
| Events | openma `SessionEvent` | LangGraph `ProtocolEvent` | ~150 LOC bidirectional |
| Tools | openma `buildTools()` result | langchain `ClientTool[]` | ~100 LOC |

**Dependencies to add:**

```json
{
  "deepagents": "^1.10.3",
  "@langchain/langgraph": "^1.3.0",
  "@langchain/core": "^1.1.44",
  "@langchain/langgraph-checkpoint": "^1.0.2"
}
```

**Registration:**

```typescript
// apps/agent/src/index.ts (or apps/main-node equivalent)
import { DeepAgentsHarness } from "./harness/deepagents-loop";
registerHarness("deepagents", () => new DeepAgentsHarness());
```

**Agent config:**

```json
{
  "name": "my-coding-agent",
  "harness": "deepagents",
  "model": { "provider": "anthropic", "name": "claude-sonnet-4-6" },
  "tools": [...]
}
```

**Verification:**
- Create agent with `harness: "deepagents"`
- Start session, send message
- Verify tool execution via sandbox
- Verify events appear in event log
- Verify streaming works via SSE

### 2.2 Phase 2B: TdsBrainHarness (Week 3-4)

**Goal:** `registerHarness("tds-brain", () => new TdsBrainHarness())`

**New file:** `apps/agent/src/harness/tds-brain-loop.ts`

```typescript
import type { HarnessInterface, HarnessContext, HarnessRuntime } from "./interface";

export class TdsBrainHarness implements HarnessInterface {
  private hookPipeline: HookPipeline;
  private permissionEngine: PermissionEngine;

  async run(ctx: HarnessContext): Promise<void> {
    // Custom Agent Loop with Hook Pipeline
    while (true) {
      const response = await this.callModel(ctx);

      if (response.stopReason === "end_turn") break;

      for (const toolCall of response.toolCalls) {
        // PreToolUse hooks (permission check, audit, domain logic)
        const allowed = await this.hookPipeline.preToolUse(toolCall, ctx);
        if (!allowed) { /* emit rejection event */ continue; }

        // Execute tool via sandbox
        const result = await ctx.sandbox.exec(toolCall.command);

        // PostToolUse hooks
        await this.hookPipeline.postToolUse(toolCall, result, ctx);

        ctx.runtime.broadcast(/* tool result event */);
      }
    }
  }
}
```

**Key components to port from tds-agent-harness:**

| Component | Source | Effort |
|-----------|--------|--------|
| Hook Pipeline | `@tds/agent-harness` hook system | ~300 LOC |
| Permission Engine | `@tds/agent-harness` permission module | ~200 LOC |
| DomainPlugin loader | `@tds/agent-harness` plugin registry | ~150 LOC |
| Tool Registry | Dynamic tool registration | ~100 LOC |

**Verification:** Same as Phase 2A + verify hook interception works (PreToolUse blocks a forbidden tool call).

### 2.3 Phase 2C: Agent Config Schema Update

Extend agent schema to support harness selection:

```typescript
// packages/shared/src/types.ts
interface AgentConfig {
  // ... existing fields ...
  harness?: string;  // "default" | "deepagents" | "tds-brain" — already supported in session-do.ts!
}
```

**Good news:** `session-do.ts` already reads `agent.harness` and calls `resolveHarness(agent.harness)`. We only need to ensure the API validation schema allows this field.

---

## Phase 3: Sandbox — OpenShell & Daytona OSS ✅ (Completed in Goal 1)

### 3.1 OpenShell Adapter

**New file:** `packages/sandbox/src/adapters/openshell.ts`

The existing pattern is clean — every adapter exports a `sandboxFactory`:

```typescript
import type { SandboxExecutor, SandboxFactory, SandboxContext } from "../ports";

class OpenShellSandbox implements SandboxExecutor {
  constructor(
    private baseUrl: string,
    private workdir: string,
  ) {}

  async exec(command: string, timeout?: number): Promise<string> {
    const res = await fetch(`${this.baseUrl}/exec`, {
      method: "POST",
      body: JSON.stringify({ command, timeout, workdir: this.workdir }),
    });
    return (await res.json()).output;
  }

  async readFile(path: string): Promise<string> {
    const res = await fetch(`${this.baseUrl}/files/${encodeURIComponent(path)}`);
    return res.text();
  }

  async writeFile(path: string, content: string): Promise<string> {
    await fetch(`${this.baseUrl}/files/${encodeURIComponent(path)}`, {
      method: "PUT",
      body: content,
    });
    return path;
  }

  async destroy(): Promise<void> {
    await fetch(`${this.baseUrl}/destroy`, { method: "POST" });
  }
}

export const sandboxFactory: SandboxFactory = async (ctx: SandboxContext) => {
  const baseUrl = process.env.OPENSHELL_URL ?? "http://localhost:3200";
  return new OpenShellSandbox(baseUrl, ctx.workdir);
};
```

**Registration in main-node:**

```typescript
// apps/main-node/src/index.ts
const SANDBOX_PROVIDER_PATHS: Record<string, string> = {
  subprocess: "@tds/managed-agents-sandbox/adapters/local-subprocess",
  openshell:  "@tds/managed-agents-sandbox/adapters/openshell",    // NEW
  daytona:    "@tds/managed-agents-sandbox/adapters/daytona",
  // ...
};
```

**Usage:** `SANDBOX_PROVIDER=openshell OPENSHELL_URL=http://openshell:3200 docker compose up`

**Effort:** ~200-300 LOC. 1-2 days.

### 3.2 Daytona OSS Adapter

openma-ai **already has a Daytona adapter** (`packages/sandbox/src/adapters/daytona.ts`, 423 lines).

**Work needed:**

| Task | Detail |
|------|--------|
| Verify OSS version compatibility | openma-ai targets Daytona Cloud SDK; verify it works with OSS self-hosted |
| Environment config | `DAYTONA_API_KEY`, `DAYTONA_BASE_URL` for on-premise |
| Integration test | Start Daytona OSS → create sandbox → exec → verify |

**Effort:** ~1-2 days (mostly testing, adapter exists).

### 3.3 Sandbox Selection

Already supported via `SANDBOX_PROVIDER` env var:

```bash
# Development
SANDBOX_PROVIDER=subprocess

# Production (OpenShell)
SANDBOX_PROVIDER=openshell
OPENSHELL_URL=http://openshell-gateway:3200

# Production (Daytona OSS)
SANDBOX_PROVIDER=daytona
DAYTONA_BASE_URL=http://daytona:3986
DAYTONA_API_KEY=xxx
```

---

## Phase 4: OIDC / Azure AD Authentication (Week 6-7)

### 4.1 Reference: flowx-copilot Implementation

flowx-copilot already has a working OIDC integration:

| File | Content |
|------|---------|
| `packages/server/src/auth/oidc-client.ts` | `OIDCClient` class: discovery, auth URL build, code exchange, token refresh, userinfo fetch |
| `packages/server/src/auth/session-store.ts` | Server-side session storage |
| `packages/server/src/server/routes/auth.ts` | `/auth/login` → redirect to OIDC, `/auth/callback` → exchange code, `/auth/refresh`, `/auth/logout` |

**Key library:** `openid-client` (standards-compliant OIDC client)

**Config pattern:**

```typescript
interface OIDCConfig {
  discoveryUrl: string       // https://login.microsoftonline.com/{tenant}/v2.0
  clientId: string           // Azure AD App Registration
  clientSecret: string
  redirectUri: string        // https://haas.tds.internal/auth/callback
  additionalScopes?: string[]
  claimIdentifyingUser?: string  // "email" or "preferred_username"
  claimGroups?: string           // "groups" for Azure AD group claims
}
```

### 4.2 Integration into TDS Managed Agents

openma-ai's auth middleware is **already pluggable** via `AuthMiddlewareDeps`:

```typescript
// packages/auth/src/index.ts (EXISTING)
interface AuthMiddlewareDeps {
  disabled: boolean;
  resolveSession(headers: Headers): Promise<AuthSession | null>;
  resolveApiKey(apiKey: string): Promise<ApiKeyResolution | null>;
  defaultTenantForUser(userId: string): Promise<string | null>;
  hasMembership(userId: string, tenantId: string): Promise<boolean>;
}
```

**Plan:**

1. **Copy** `oidc-client.ts` from flowx-copilot → `packages/auth/src/oidc-client.ts`
2. **Add OIDC auth routes** → `apps/main-node/src/routes/oidc-auth.ts`
   - `GET /auth/login` → redirect to Azure AD
   - `GET /auth/callback` → exchange code → create session
   - `POST /auth/refresh` → refresh token
   - `POST /auth/logout` → revoke + clear
3. **Wire `resolveSession`** to validate OIDC session cookie/JWT
4. **Map Azure AD claims → tenant:**
   - `groups` claim → tenant membership
   - `sub` / `oid` → user identity
5. **Keep API key auth** as parallel path (for SDK/CLI access)

**Env vars:**

```bash
AUTH_MODE=oidc                    # or "disabled" for dev
OIDC_DISCOVERY_URL=https://login.microsoftonline.com/{tenant}/v2.0
OIDC_CLIENT_ID=xxx
OIDC_CLIENT_SECRET=xxx
OIDC_REDIRECT_URI=https://haas.internal/auth/callback
```

**Effort:** ~3-5 days (mostly adapting flowx-copilot code to openma-ai's auth interface).

---

## Phase 5: LLM Provider Expansion (Week 7)

### 5.1 Current State

openma-ai uses Vercel AI SDK with two compatibility modes:

```typescript
type ApiCompat = "ant" | "ant-compatible" | "oai" | "oai-compatible";
```

### 5.2 Work Needed

| Task | Detail | Effort |
|------|--------|--------|
| TDS AI Gateway as default | `oai-compatible` with `ANTHROPIC_BASE_URL` → Gateway URL | ~1 day |
| Google Gemini | Add `@ai-sdk/google` (reference rogeriochaves) | ~0.5 day |
| Ollama | `oai-compatible` with local URL | Already works via `oai-compatible` |
| Model card registry | Per-tenant model allow-list | ~2 days |

**Key:** Most providers work via existing `oai-compatible` path. TDS AI Gateway is just a `baseURL` override.

---

## Phase 6: Other Work (Week 7-8)

### 6.1 CI/CD

| Task | Effort |
|------|--------|
| GitHub Actions pipeline (or internal CI) | 1 day |
| Docker image build + push | 0.5 day |
| Lint + typecheck + test gates | 0.5 day |

### 6.2 Deployment

| Task | Effort |
|------|--------|
| Docker Compose for on-premise (PG + server) | Already exists, adapt |
| Helm chart (if K8s needed) | Reference rogeriochaves helm/ dir, 2-3 days |
| Health check + liveness probe | Already exists in openma-ai |

### 6.3 Observability

openma-ai already has `packages/observability/` (request metrics + tracing). Verify it works with our stack.

### 6.4 Console UI Customization

| Task | Effort |
|------|--------|
| Logo + branding swap | 0.5 day |
| Remove CF-specific UI (billing, CF deploy) | 1 day |
| Add harness selector to agent creation form | 0.5 day |

### 6.5 Documentation

| Task | Effort |
|------|--------|
| Internal deployment guide | 1 day |
| Agent creation guide (3 harness types) | 1 day |
| Sandbox configuration guide | 0.5 day |

---

## Summary Timeline

| Week | Goal / Phase | Deliverable |
|------|-------|-------------|
| 1 | **Goal 1** — OpenShell adapter | OpenShellAdapter implemented, basic exec works |
| 2 | **Goal 1** — Validation | All 5 scenarios pass (OpenShell + Daytona) |
| 3-4 | Goal 2 / Phase 1 | Rebranding to `tds-managed-agents` complete |
| 4-5 | Goal 2 / Phase 2A | `DeepAgentsHarness` registered, agent turn works |
| 5-6 | Goal 2 / Phase 2B | `TdsBrainHarness` basic loop, hook pipeline |
| 6-7 | Goal 2 / Phase 4 | OIDC/Azure AD auth working |
| 7 | Goal 2 / Phase 5 | LLM provider expansion |
| 8 | Goal 2 / Phase 6 | CI/CD, deployment, docs, console polish |

**Total: ~8 weeks to MVP (2 weeks validation + 6 weeks implementation).**

---

## Risk Register

| Risk | Likelihood | Impact | Mitigation |
|------|-----------|--------|------------|
| DeepAgents event ↔ openma event translation lossy | Medium | High | Build comprehensive test suite for event bijection |
| Rebranding introduces import breakage | Medium | Medium | Automated find-replace + full typecheck gate |
| OpenShell API doesn't match SandboxExecutor exactly | Low | Low | SandboxExecutor is simple (exec+read+write), OpenShell is superset |
| OIDC token refresh edge cases | Medium | Medium | Copy battle-tested flowx-copilot code, add retry logic |
| openma-ai upstream diverges significantly | Medium | Low | Fork is intentional divergence; cherry-pick selectively |
