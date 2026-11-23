import { describe, expect, it } from "vitest";
import { AskOmaDiagnosticSessionService } from "../src/lib/ask-oma-diagnostic-session-service.js";

const report = JSON.stringify({
  schema_version: "oma.ask-oma-diagnostic-report.v1",
  summary: "A grounded answer",
  observations: [],
  hypotheses: [],
  recommendations: [],
  limitations: [],
});

describe("AskOmaDiagnosticSessionService", () => {
  it("waits for a successful response when a lease error is followed by the traced reply", async () => {
    const leaseError = {
      type: "session.error",
      error: {
        type: "harness_turn_failed",
        message: "session sess_trace is owned by another work lease",
        retry_status: "retryable",
      },
    };
    const reply = { type: "agent.message", content: [{ type: "text", text: "OMA explanation completed" }] };
    const running = { type: "session.status_running" };
    let reads = 0;
    const service = new AskOmaDiagnosticSessionService({
      sessions: { create: async () => ({ session: { id: "sess_trace" } }) } as never,
      router: {
        appendEvent: async () => ({ status: 202, body: "{}" }),
        getEvents: async () => {
          reads += 1;
          return { data: reads === 1 ? [running, leaseError] : [running, leaseError, reply], has_more: false };
        },
      } as never,
      store: {} as never,
      evidence: {} as never,
      enqueueSession: async () => {},
      resolveModelId: async () => "gpt-5.6-terra",
      waitMs: 500,
    });

    await expect(service.explain({
      tenantId: "tenant_a",
      question: "What is OMA?",
      createdBy: { type: "user", id: "user_a" },
    })).resolves.toMatchObject({ answer: "OMA explanation completed", session_id: "sess_trace" });
  });

  it("uses a private frozen session and normal events without public-session access", async () => {
    const creates: unknown[] = [];
    const appends: unknown[] = [];
    const enqueued: Array<{ tenantId: string; sessionId: string }> = [];
    const mappings = new Map<string, { session_id: string; archived_at: number | null }>();
    let reads = 0;
    const service = new AskOmaDiagnosticSessionService({
      sessions: {
        create: async (input: unknown) => {
          creates.push(input);
          return { session: { id: "sess_internal" } };
        },
        archive: async () => ({}),
      } as never,
      router: {
        appendEvent: async (_id: string, event: unknown) => { appends.push(event); return { status: 202, body: "{}" }; },
        getEvents: async () => ({ data: reads++ === 0 ? [] : [{ type: "agent.message", content: [{ type: "text", text: report }] }], has_more: false }),
      } as never,
      store: {
        get: async ({ tenantId, runId }: { tenantId: string; runId: string }) => mappings.get(`${tenantId}/${runId}`) ?? null,
        create: async ({ tenantId, runId, sessionId }: { tenantId: string; runId: string; sessionId: string }) => {
          const value = { session_id: sessionId, archived_at: null };
          mappings.set(`${tenantId}/${runId}`, value);
          return { tenant_id: tenantId, eval_run_id: runId, created_at: 0, last_used_at: 0, ...value };
        },
        touch: async () => {},
        listExpired: async () => [],
        archive: async () => null,
      } as never,
      evidence: {
        buildRun: async () => ({ evidence_refs: ["trial_1"], limitations: [], run: {}, normalized: {}, schema_version: "oma.ask-oma-eval-evidence.v1" }),
      } as never,
      enqueueSession: async (input) => { enqueued.push(input); },
      resolveModelId: async () => "org-default-model",
      waitMs: 5,
    });

    const result = await service.analyze({ tenantId: "tenant_a", run: { id: "run_a" } as never, question: "Why failed?" });

    expect(result.session_id).toBe("sess_internal");
    // Eval Run diagnostics travel through the same private structured-output
    // session as Agent inspections. The public answer must always be the
    // compact Markdown projection, never the model's JSON wire contract.
    expect(result.answer).toContain("## What matters");
    expect(result.answer).toContain("A grounded answer");
    expect(result.answer).not.toContain('"schema_version"');
    expect(creates).toHaveLength(1);
    expect(creates[0]).toMatchObject({
      agentId: "agent_internal_ask_oma_diagnostic",
      environmentId: "env-internal-ask-oma-diagnostic",
      metadata: { internal: true, eval_run_id: "run_a" },
    });
    expect(appends).toHaveLength(1);
    expect(appends[0]).toMatchObject({ type: "user.message" });
    expect(enqueued).toEqual([{ tenantId: "tenant_a", sessionId: "sess_internal" }]);
  });

  it("replaces a terminated internal diagnostic session instead of failing the Eval Run request", async () => {
    const creates: unknown[] = [];
    const archived: string[] = [];
    let mapping = { session_id: "sess_terminated", archived_at: null as number | null };
    let reads = 0;
    const service = new AskOmaDiagnosticSessionService({
      sessions: {
        get: async () => ({ status: "terminated" }),
        create: async (input: unknown) => { creates.push(input); return { session: { id: "sess_fresh" } }; },
      } as never,
      router: {
        appendEvent: async () => ({ status: 202, body: "{}" }),
        getEvents: async () => ({ data: reads++ === 0 ? [] : [{ type: "agent.message", content: [{ type: "text", text: report }] }], has_more: false }),
      } as never,
      store: {
        get: async () => mapping,
        archive: async () => { archived.push(mapping.session_id); mapping = { ...mapping, archived_at: Date.now() }; return null; },
        create: async ({ sessionId }: { sessionId: string }) => { mapping = { session_id: sessionId, archived_at: null }; return {} as never; },
        touch: async () => {}, listExpired: async () => [],
      } as never,
      evidence: { buildRun: async () => ({ evidence_refs: [], limitations: [] }) } as never,
      enqueueSession: async () => {},
      resolveModelId: async () => "org-default-model",
    });

    const result = await service.analyze({ tenantId: "tenant_a", run: { id: "run_a" } as never, question: "Why failed?" });
    expect(result.session_id).toBe("sess_fresh");
    expect(archived).toEqual(["sess_terminated"]);
    expect(creates).toHaveLength(1);
  });

  it("isolates a user-initiated diagnostic from a shared legacy Eval Run session", async () => {
    const creates: unknown[] = [];
    let reads = 0;
    const service = new AskOmaDiagnosticSessionService({
      sessions: {
        create: async (input: unknown) => { creates.push(input); return { session: { id: "sess_user" } }; },
      } as never,
      router: {
        appendEvent: async () => ({ status: 202, body: "{}" }),
        getEvents: async () => ({ data: reads++ === 0 ? [] : [{ type: "agent.message", content: [{ type: "text", text: report }] }], has_more: false }),
      } as never,
      store: {
        get: async () => { throw new Error("user diagnostics must not reuse the shared mapping"); },
        touch: async () => { throw new Error("user diagnostics must not touch the shared mapping"); },
      } as never,
      evidence: { buildRun: async () => ({ evidence_refs: [], limitations: [] }) } as never,
      enqueueSession: async () => {},
      resolveModelId: async () => "org-default-model",
    });

    await service.analyze({
      tenantId: "tenant_a",
      run: { id: "run_a" } as never,
      question: "Why failed?",
      createdBy: { type: "user", id: "user_a" },
    });

    expect(creates).toHaveLength(1);
    expect(creates[0]).toMatchObject({
      createdBy: { type: "system", id: "oma_platform" },
      metadata: { ask_oma_requested_by: { type: "user", id: "user_a" } },
    });
  });

  it("records an explicit Session target instead of labeling it as an Eval Run", async () => {
    const creates: unknown[] = [];
    let reads = 0;
    const service = new AskOmaDiagnosticSessionService({
      sessions: { create: async (input: unknown) => { creates.push(input); return { session: { id: "sess_diagnostic" } }; } } as never,
      router: {
        appendEvent: async () => ({ status: 202, body: "{}" }),
        getEvents: async () => ({ data: reads++ === 0 ? [] : [{ type: "agent.message", content: [{ type: "text", text: report }] }], has_more: false }),
      } as never,
      store: {} as never,
      evidence: {} as never,
      enqueueSession: async () => {},
      resolveModelId: async () => "org-default-model",
      resolveEnvironment: async () => ({ id: "env_quick_start", name: "Quick Start execution", config: { type: "local_subprocess", kind: "built_in", default: true }, created_at: "2026-01-01T00:00:00.000Z" }),
    });

    const result = await service.analyzeEvidence({
      tenantId: "tenant_a",
      targetKey: "session:sess_source",
      target: { type: "session", id: "sess_source" },
      evidence: { evidence_refs: [], limitations: [] },
      question: "What happened?",
      createdBy: { type: "user", id: "user_a" },
    });

    expect(creates[0]).toMatchObject({
      title: "Ask OMA diagnostic for Session sess_source",
      metadata: { ask_oma_target: { type: "session", id: "sess_source" } },
    });
    // Session diagnostics must take the same human-readable rendering path
    // as Eval Runs; otherwise the shared AskOmaPanel would expose JSON.
    expect(result.answer).toContain("## What matters");
    expect(result.answer).toContain("A grounded answer");
    expect(result.answer).not.toContain('"schema_version"');
  });

  it("renders an Agent inspection as a human-readable report instead of raw JSON", async () => {
    const service = new AskOmaDiagnosticSessionService({
      sessions: { create: async () => ({ session: { id: "sess_inspection" } }) } as never,
      router: {
        appendEvent: async () => ({ status: 202, body: "{}" }),
        getEvents: async () => ({
          data: [{ type: "agent.message", content: [{ type: "text", text: report }] }],
          has_more: false,
        }),
      } as never,
      store: {} as never,
      evidence: {} as never,
      enqueueSession: async () => {},
      resolveModelId: async () => "org-default-model",
      waitMs: 5,
    });

    const result = await service.inspectAgent({
      tenantId: "tenant_a",
      agent: { id: "agent_a", name: "Agent A", version: 1, model: "model", system: "Be helpful.", tools: [] } as never,
      question: "What is configured?",
      createdBy: { type: "user", id: "user_a" },
    });

    expect(result.answer).toContain("## What matters");
    expect(result.answer).toContain("A grounded answer");
    expect(result.answer).not.toContain('"schema_version"');
  });

  it("waits for the new reply rather than returning a legacy response from diagnostic history", async () => {
    let reads = 0;
    const service = new AskOmaDiagnosticSessionService({
      sessions: { create: async () => ({ session: { id: "sess_internal" } }) } as never,
      router: {
        appendEvent: async () => ({ status: 202, body: "{}" }),
        getEvents: async () => {
          reads += 1;
          const legacy = { type: "agent.message", content: [{ type: "text", text: '{"question":"old raw json"}' }] };
          return reads === 1
            ? { data: [legacy], has_more: false }
            : { data: [legacy, { type: "agent.message", content: [{ type: "text", text: report }] }], has_more: false };
        },
      } as never,
      store: { get: async () => null, create: async () => ({}), touch: async () => {}, listExpired: async () => [] } as never,
      evidence: { buildRun: async () => ({ evidence_refs: [], limitations: [] }) } as never,
      enqueueSession: async () => {},
      resolveModelId: async () => "org-default-model",
    });

    const result = await service.analyze({ tenantId: "tenant_a", run: { id: "run_a" } as never, question: "What failed?" });
    expect(result.answer).toContain("A grounded answer");
    expect(result.answer).not.toContain("old raw json");
  });

  it("returns Ask OMA history only for the requesting principal", async () => {
    const service = new AskOmaDiagnosticSessionService({
      sessions: {
        list: async () => [
          {
            id: "sess_mine",
            title: "Ask OMA diagnostic for Eval Run run_a",
            status: "idle",
            created_at: "2026-09-13T00:00:00.000Z",
            updated_at: null,
            created_by_type: "user",
            created_by_id: "user_a",
            metadata: { internal: true, ask_oma_diagnostic: true, eval_run_id: "run_a" },
          },
          {
            id: "sess_other",
            title: "Ask OMA business brief draft",
            status: "idle",
            created_at: "2026-09-12T00:00:00.000Z",
            updated_at: null,
            created_by_type: "user",
            created_by_id: "user_b",
            metadata: { internal: true, ask_oma_builder: true },
          },
          {
            id: "sess_business",
            title: "Customer support",
            status: "idle",
            created_at: "2026-09-11T00:00:00.000Z",
            updated_at: null,
            created_by_type: "user",
            created_by_id: "user_a",
            metadata: {},
          },
        ],
      } as never,
      router: {} as never,
      store: {} as never,
      evidence: {} as never,
      enqueueSession: async () => {},
      resolveModelId: async () => "org-default-model",
    });

    await expect(service.listHistory({
      tenantId: "tenant_a",
      createdBy: { type: "user", id: "user_a" },
    })).resolves.toEqual([
      expect.objectContaining({
        id: "sess_mine",
        kind: "diagnostic",
        target: { type: "eval_run", id: "run_a" },
      }),
    ]);
  });

  it("does not expose another principal's Ask OMA transcript", async () => {
    const service = new AskOmaDiagnosticSessionService({
      sessions: {
        get: async () => ({
          id: "sess_other",
          title: "Ask OMA diagnostic for Eval Run run_a",
          status: "idle",
          created_at: "2026-09-13T00:00:00.000Z",
          updated_at: null,
          created_by_type: "user",
          created_by_id: "user_b",
          metadata: { internal: true, ask_oma_diagnostic: true, eval_run_id: "run_a" },
        }),
      } as never,
      router: { getEvents: async () => { throw new Error("events must not be read"); } } as never,
      store: {} as never,
      evidence: {} as never,
      enqueueSession: async () => {},
      resolveModelId: async () => "org-default-model",
    });

    await expect(service.getHistory({
      tenantId: "tenant_a",
      createdBy: { type: "user", id: "user_a" },
      sessionId: "sess_other",
    })).resolves.toBeNull();
  });

  it("keeps an OMA Platform-created session in the requesting user's activity list", async () => {
    const service = new AskOmaDiagnosticSessionService({
      sessions: { list: async () => [{
        id: "sess_platform", title: "Ask OMA explanation", status: "idle",
        created_at: "2026-09-13T00:00:00.000Z", updated_at: null,
        created_by_type: "system", created_by_id: "oma_platform",
        metadata: { internal: true, ask_oma_read: "explain", ask_oma_requested_by: { type: "user", id: "user_a" }, ask_oma_search_text: "How does session recovery work?" },
      }] } as never,
      router: {} as never, store: {} as never, evidence: {} as never,
      enqueueSession: async () => {},
      resolveModelId: async () => "org-default-model",
    });

    await expect(service.listHistory({ tenantId: "tenant_a", createdBy: { type: "user", id: "user_a" } })).resolves.toEqual([
      expect.objectContaining({ id: "sess_platform", kind: "read" }),
    ]);
  });

  it("paginates and filters the requesting user's Ask OMA activities", async () => {
    const service = new AskOmaDiagnosticSessionService({
      sessions: { listPage: async () => ({ items: [{
        id: "sess_page", title: "Ask OMA explanation", status: "idle",
        created_at: "2026-09-13T00:00:00.000Z", updated_at: null,
        created_by_type: "system", created_by_id: "oma_platform",
        metadata: { internal: true, ask_oma_read: "explain", ask_oma_requested_by: { type: "user", id: "user_a" }, ask_oma_search_text: "How does session recovery work?" },
      }], nextCursor: "next-page" }) } as never,
      router: {} as never, store: {} as never, evidence: {} as never,
      enqueueSession: async () => {},
      resolveModelId: async () => "org-default-model",
    });

    await expect(service.listHistoryPage({ tenantId: "tenant_a", createdBy: { type: "user", id: "user_a" }, q: "recovery", createdAfter: "2026-09-01T00:00:00.000Z", createdBefore: "2026-09-30T00:00:00.000Z", limit: 1 })).resolves.toEqual({
      data: [expect.objectContaining({ id: "sess_page", kind: "read" })], nextCursor: "next-page",
    });
  });

  it("does not skip matching activities when an underlying session page reaches the requested size", async () => {
    const session = (id: string) => ({ id, title: "Ask OMA explanation", status: "idle", created_at: "2026-09-13T00:00:00.000Z", updated_at: null, created_by_type: "system", created_by_id: "oma_platform", metadata: { internal: true, ask_oma_read: "explain", ask_oma_requested_by: { type: "user", id: "user_a" } } });
    const service = new AskOmaDiagnosticSessionService({
      sessions: { listPage: async () => ({ items: [session("sess_one"), session("sess_two")], nextCursor: "next-page" }) } as never,
      router: {} as never, store: {} as never, evidence: {} as never,
      enqueueSession: async () => {},
      resolveModelId: async () => "org-default-model",
    });

    await expect(service.listHistoryPage({ tenantId: "tenant_a", createdBy: { type: "user", id: "user_a" }, limit: 1 })).resolves.toMatchObject({
      data: [expect.objectContaining({ id: "sess_one" }), expect.objectContaining({ id: "sess_two" })], nextCursor: "next-page",
    });
  });

  it("returns only rendered user and agent messages in a permitted history transcript", async () => {
    const service = new AskOmaDiagnosticSessionService({
      sessions: {
        get: async () => ({
          id: "sess_mine",
          title: "Ask OMA diagnostic for Eval Run run_a",
          status: "idle",
          created_at: "2026-09-13T00:00:00.000Z",
          updated_at: null,
          created_by_type: "user",
          created_by_id: "user_a",
          metadata: { internal: true, ask_oma_diagnostic: true, ask_oma_target: { type: "eval_run", id: "run_a" } },
        }),
      } as never,
      router: {
        getEvents: async () => ({
          data: [
            { type: "user.message", content: [{ type: "text", text: "What failed?" }] },
            { type: "agent.tool_use", name: "get_eval_evidence", input: { secret_like_detail: "not for History" } },
            { type: "agent.message", content: [{ type: "text", text: report }] },
          ],
          has_more: false,
        }),
      } as never,
      store: {} as never,
      evidence: {} as never,
      enqueueSession: async () => {},
      resolveModelId: async () => "org-default-model",
    });

    const result = await service.getHistory({
      tenantId: "tenant_a",
      createdBy: { type: "user", id: "user_a" },
      sessionId: "sess_mine",
    });

    expect(result?.transcript).toEqual([
      { role: "user", text: "What failed?" },
      { role: "assistant", text: "## What matters\n\nA grounded answer" },
    ]);
    expect(JSON.stringify(result?.transcript)).not.toContain("schema_version");
  });

  it("creates an owned, no-capability Ask OMA explanation that appears in History", async () => {
    const creates: unknown[] = [];
    const linked: string[] = [];
    const enqueued: Array<{ tenantId: string; sessionId: string }> = [];
    let reads = 0;
    const service = new AskOmaDiagnosticSessionService({
      sessions: {
        create: async (input: unknown) => { creates.push(input); return { session: { id: "sess_explain" } }; },
        list: async () => [{
          id: "sess_explain",
          title: "Ask OMA explanation",
          status: "idle",
          created_at: "2026-09-13T00:00:00.000Z",
          updated_at: null,
          created_by_type: "user",
          created_by_id: "user_a",
          metadata: { internal: true, ask_oma_read: "explain" },
        }],
      } as never,
      router: {
        appendEvent: async () => ({ status: 202, body: "{}" }),
        getEvents: async () => ({ data: reads++ === 0 ? [] : [{ type: "agent.message", content: [{ type: "text", text: "OMA uses Agents and Sessions." }] }], has_more: false }),
      } as never,
      store: {} as never,
      evidence: {} as never,
      enqueueSession: async (input) => { enqueued.push(input); },
      resolveModelId: async () => "org-default-model",
    });

    await expect(service.explain({
      tenantId: "tenant_a",
      question: "What is the difference between an Agent and a Session?",
      createdBy: { type: "user", id: "user_a" },
      onSessionCreated: async (sessionId) => { linked.push(sessionId); },
    })).resolves.toEqual({ answer: "OMA uses Agents and Sessions.", session_id: "sess_explain" });

    expect(linked).toEqual(["sess_explain"]);
    expect(enqueued).toEqual([{ tenantId: "tenant_a", sessionId: "sess_explain" }]);

    expect(creates[0]).toMatchObject({
      agentId: "agent_internal_ask_oma_read",
      metadata: { internal: true, ask_oma_read: "explain", ask_oma_requested_by: { type: "user", id: "user_a" } },
      createdBy: { type: "system", id: "oma_platform" },
    });
    await expect(service.listHistory({ tenantId: "tenant_a", createdBy: { type: "user", id: "user_a" } })).resolves.toEqual([
      expect.objectContaining({ kind: "read", target: null }),
    ]);
  });

  it("reports the private Builder Session before waiting for its draft", async () => {
    const linked: string[] = [];
    let reads = 0;
    const service = new AskOmaDiagnosticSessionService({
      sessions: { create: async () => ({ session: { id: "sess_builder" } }) } as never,
      router: {
        appendEvent: async () => ({ status: 202, body: "{}" }),
        getEvents: async () => ({ data: reads++ === 0 ? [] : [{ type: "agent.message", content: [{ type: "text", text: JSON.stringify({ name: "Past-due monitor", business_goal: "Monitor risk." }) }] }], has_more: false }),
      } as never,
      store: {} as never,
      evidence: {} as never,
      enqueueSession: async () => {},
      resolveModelId: async () => "org-default-model",
    });

    await expect(service.draftBusinessBrief({
      tenantId: "tenant_a",
      brief: { request: "Build a monitor" },
      createdBy: { type: "user", id: "user_a" },
      onSessionCreated: async (sessionId) => { linked.push(sessionId); },
    })).resolves.toMatchObject({ session_id: "sess_builder", draft: { name: "Past-due monitor" } });

    expect(linked).toEqual(["sess_builder"]);
  });

  it("keeps Business Builder requirements in one ordinary Ask OMA session", async () => {
    const creates: unknown[] = [];
    const appends: unknown[] = [];
    let reads = 0;
    const response = JSON.stringify({
      reply: "I can draft a monitor. Which threshold should trigger escalation?",
      summary: {
        agent_name: "Past-due risk monitor", business_goal: "Monitor past-due risk", audience: "Collections operations",
        inputs: ["Daily aging data"], outputs: ["Risk alert"], constraints: ["Do not send messages automatically"],
        confirmed: ["Read-only analysis"], suggestions: [], open_questions: ["Choose a threshold"], source_notes: [],
        connection_recommendations: [
          { connection_id: "mcp_erp", reason: "Read daily aging data from ERP." },
          { connection_id: "slack", reason: "Prepare escalation updates for Slack." },
          { connection_id: "mcp_not_visible", reason: "Must be discarded." },
          { connection_id: "https://unregistered.example/mcp", reason: "Must be discarded." },
          { connection_id: "mcp_erp", reason: "Duplicate must be discarded." },
          { connection_id: "github", reason: " " },
        ],
        skill_recommendations: [
          { skill_id: "pdf", reason: "Read the supplied policy documents." },
          { skill_id: "skill_not_available", reason: "This must be discarded." },
        ],
      },
    });
    const events = [{ type: "agent.message", content: [{ type: "text", text: response }] }];
    const service = new AskOmaDiagnosticSessionService({
      sessions: {
        create: async (input: unknown) => { creates.push(input); return { session: { id: "sess_builder_conversation" } }; },
        get: async () => ({ metadata: { internal: true, ask_oma_builder_conversation: true, ask_oma_requested_by: { type: "user", id: "user_a" } } }),
        update: async () => ({}),
      } as never,
      router: {
        appendEvent: async (_id: string, event: unknown) => { appends.push(event); return { status: 202, body: "{}" }; },
        getEvents: async () => ({ data: reads++ === 0 ? [] : events, has_more: false }),
      } as never,
      store: {} as never,
      evidence: {} as never,
      enqueueSession: async () => {},
      resolveModelId: async () => "org-default-model",
      resolveEnvironment: async () => ({ id: "env_quick_start", name: "Quick Start execution", config: { type: "local_subprocess", kind: "built_in", default: true }, created_at: "2026-01-01T00:00:00.000Z" }),
    });

    const result = await service.startBuilderConversation({
      tenantId: "tenant_a", message: "Add finance escalation", createdBy: { type: "user", id: "user_a" },
      agentContext: {
        mode: "edit",
        agent_id: "agent_existing",
        current_draft: {
          name: "Existing monitor",
          business_instructions: "Monitor daily risk.",
          output_format: "State the risk and owner.",
        },
      },
      availableConnections: [
        { connection_id: "mcp_erp", name: "ERP", description: "Receivables", systems: ["ERP"], data: ["Aging data"] },
        { connection_id: "slack", name: "Slack", description: "Team chat", systems: ["Slack"], data: ["Messages"] },
        { connection_id: "github", name: "GitHub", description: "Repositories", systems: ["GitHub"], data: ["Issues"] },
      ],
      availableSkills: [
        { skill_id: "pdf", name: "PDF Processing", description: "Read PDF documents." },
      ],
    });

    expect(result).toMatchObject({ session_id: "sess_builder_conversation", reply: "I can draft a monitor. Which threshold should trigger escalation?", summary: {
      business_goal: "Monitor past-due risk",
      connection_recommendations: [
        { connection_id: "mcp_erp", reason: "Read daily aging data from ERP." },
        { connection_id: "slack", reason: "Prepare escalation updates for Slack." },
      ],
      skill_recommendations: [{ skill_id: "pdf", reason: "Read the supplied policy documents." }],
    } });
    expect(result.transcript).toEqual([{ role: "assistant", text: "I can draft a monitor. Which threshold should trigger escalation?" }]);
    expect(creates[0]).toMatchObject({ agentId: "agent_internal_ask_oma_builder_conversation", environmentId: "env_quick_start", environmentSnapshot: { name: "Quick Start execution" }, metadata: { ask_oma_builder_conversation: true } });
    const firstTurn = appends[0] as { content: Array<{ text: string }> };
    expect(JSON.parse(firstTurn.content[0]!.text)).toMatchObject({
      kind: "oma.ask_oma_builder_conversation_turn.v1",
      message: "Add finance escalation",
      agent_context: {
        mode: "edit",
        agent_id: "agent_existing",
        current_draft: { business_instructions: "Monitor daily risk." },
      },
      available_connections: expect.arrayContaining([expect.objectContaining({ connection_id: "mcp_erp", data: ["Aging data"] })]),
      available_skills: [{ skill_id: "pdf", name: "PDF Processing", description: "Read PDF documents." }],
    });
    // Reloading with a changed catalog must not revive recommendations the user can no longer access.
    const reloaded = await service.getBuilderConversation({
      tenantId: "tenant_a", sessionId: "sess_builder_conversation", createdBy: { type: "user", id: "user_a" },
      availableConnections: [{ connection_id: "slack", name: "Slack", description: "Team chat", systems: [], data: [] }],
    });
    expect(reloaded?.summary.connection_recommendations).toEqual([
      { connection_id: "slack", reason: "Prepare escalation updates for Slack." },
    ]);
  });

  it("records an Agent inspection in the requesting user's private Ask OMA history", async () => {
    const creates: unknown[] = [];
    const enqueued: Array<{ tenantId: string; sessionId: string }> = [];
    let reads = 0;
    const service = new AskOmaDiagnosticSessionService({
      sessions: {
        create: async (input: unknown) => { creates.push(input); return { session: { id: "sess_inspect" } }; },
        list: async () => [{
          id: "sess_inspect", title: "Ask OMA Agent inspection for agent_a", status: "idle",
          created_at: "2026-09-13T00:00:00.000Z", updated_at: null,
          created_by_type: "user", created_by_id: "user_a",
          metadata: { internal: true, ask_oma_read: "inspect", ask_oma_target: { type: "agent", id: "agent_a" } },
        }],
      } as never,
      router: {
        appendEvent: async () => ({ status: 202, body: "{}" }),
        getEvents: async () => ({ data: reads++ === 0 ? [] : [{ type: "agent.message", content: [{ type: "text", text: "This Agent has no connected MCP servers." }] }], has_more: false }),
      } as never,
      store: {} as never,
      evidence: {} as never,
      enqueueSession: async (input) => { enqueued.push(input); },
      resolveModelId: async () => "org-default-model",
    });

    const inspection = await service.inspectAgent({
      tenantId: "tenant_a",
      agent: { id: "agent_a", name: "Inspector target", version: 2, created_at: "2026-09-13T00:00:00.000Z", model: "model-a" } as never,
      question: "Which configured integrations are available?",
      createdBy: { type: "user", id: "user_a" },
    });

    expect(inspection.session_id).toBe("sess_inspect");
    expect(enqueued).toEqual([{ tenantId: "tenant_a", sessionId: "sess_inspect" }]);
    expect(inspection.answer).toContain("## What matters");
    expect(inspection.answer).toContain("This Agent has no connected MCP servers.");

    expect(creates[0]).toMatchObject({
      agentId: "agent_internal_ask_oma_inspect",
      metadata: { internal: true, ask_oma_read: "inspect", ask_oma_target: { type: "agent", id: "agent_a" } },
    });
    await expect(service.listHistory({ tenantId: "tenant_a", createdBy: { type: "user", id: "user_a" } })).resolves.toEqual([
      expect.objectContaining({ kind: "read", target: { type: "agent", id: "agent_a" } }),
    ]);
  });

  it("surfaces an internal Ask OMA session error instead of waiting for a generic timeout", async () => {
    const service = new AskOmaDiagnosticSessionService({
      sessions: { create: async () => ({ session: { id: "sess_failed" } }) } as never,
      router: {
        appendEvent: async () => ({ status: 202, body: "{}" }),
        getEvents: async () => ({
          data: [{
            type: "session.error",
            error: { type: "model_failed", message: "Model service temporarily unavailable.", retry_status: "retryable" },
          }],
          has_more: false,
        }),
      } as never,
      store: {} as never,
      evidence: {} as never,
      enqueueSession: async () => {},
      resolveModelId: async () => "org-default-model",
      waitMs: 5,
    });

    await expect(service.explain({
      tenantId: "tenant_a",
      question: "What is an Agent?",
      createdBy: { type: "user", id: "user_a" },
    })).rejects.toThrow("Model service temporarily unavailable");
  });
});
