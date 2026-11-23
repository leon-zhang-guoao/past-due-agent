import { appendFileSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MockLanguageModelV3 } from "ai/test";
import type { AgentConfig, SessionEvent, UserMessageEvent } from "@open-managed-agents/shared";
import { ensureSchema, SqlEventLog } from "@open-managed-agents/event-log/sql";
import { createBetterSqlite3SqlClient } from "@open-managed-agents/sql-client";
import { LocalSubprocessSandbox } from "@open-managed-agents/sandbox/adapters/local-subprocess";
import { buildTools } from "@open-managed-agents/agent/harness/tools";
import { expect, it } from "vitest";
import { buildNodeHarness } from "../src/lib/node-harness-factory";
import { NodeHarnessRuntime } from "../src/lib/node-harness-runtime";
import { InProcessEventStreamHub } from "../src/lib/event-stream-hub";

type CallOptions = Parameters<MockLanguageModelV3["doGenerate"]>[0];

const agent: AgentConfig = {
  id: "agent-report", name: "Report", model: "deployed-alias", system: "Create an exact report.",
  version: 1, created_at: "2026-01-01T00:00:00Z", harness: "deepagents",
  harness_config: { deepagents: { tools: { task: false, write_todos: false, native_skills: false } } },
  tools: [{ type: "agent_toolset_20260401" }],
  mcp_servers: [{ type: "http", name: "rows", url: "https://fixture.invalid/mcp" }],
  metadata: { context_input_tokens: 24_000 },
};

const userMessage: UserMessageEvent = { type: "user.message", content: [{ type: "text", text: "Extract the audited value and write report.txt." }] };

const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 1, text: 1, reasoning: 0 },
};

function call(toolCallId: string, toolName: string, input: Record<string, unknown> = {}) {
  return { type: "tool-call" as const, toolCallId, toolName, input: JSON.stringify(input) };
}

type Reply = ReturnType<typeof call> | Array<ReturnType<typeof call>> | string;

function fixtureModel(respond: (options: CallOptions) => Reply | Promise<Reply>, modelId = "gpt-6-luna") {
  return new MockLanguageModelV3({ modelId, doGenerate: async (options) => {
    const result = await respond(options);
    return {
      content: typeof result === "string" ? [{ type: "text", text: result }] : Array.isArray(result) ? result : [result],
      finishReason: { unified: typeof result === "string" ? "stop" : "tool-calls", raw: undefined },
      usage, warnings: [],
    };
  } });
}

async function openFixture(root: string, result: string) {
  const sql = await createBetterSqlite3SqlClient(join(root, "session.sqlite"));
  await ensureSchema(sql);
  const log = new SqlEventLog(sql, "session-report", () => {});
  const hub = new InProcessEventStreamHub();
  const events: SessionEvent[] = [];
  hub.setPublishObserver((_sessionId, event) => { events.push(event); });
  const sandbox = new LocalSubprocessSandbox({ workdir: root });
  const runtime = new NodeHarnessRuntime({ sessionId: "session-report", log, hub, sandbox });
  await log.appendAsync(userMessage);
  await runtime.refreshHistory();
  const tools = await buildTools(agent, sandbox, {
    sessionId: "session-report",
    tenantId: "tenant-report",
    mcpBinding: { fetch: async (request) => {
      if (request.method !== "POST") return new Response(null, { status: 405 });
      const message = await request.json() as { id?: number; method: string; params?: { protocolVersion?: string } };
      if (message.id === undefined) return new Response(null, { status: 202 });
      const results = {
        initialize: { protocolVersion: message.params?.protocolVersion, serverInfo: { name: "fixture", version: "1" }, capabilities: { tools: {} } },
        "tools/list": { tools: [{ name: "lookup", inputSchema: { type: "object" } }] },
        "tools/call": { content: [{ type: "text", text: result }] },
      };
      return Response.json({ jsonrpc: "2.0", id: message.id, result: results[message.method as keyof typeof results] });
    } },
  });
  return { root, log, sql, events, runtime, tools, sandbox };
}

function requestText(options: CallOptions, id: string): string {
  for (const message of options.prompt) {
    if (message.role !== "tool") continue;
    const result = message.content.find((part) => part.type === "tool-result" && part.toolCallId === id);
    if (result?.type === "tool-result" && result.output.type === "text") return result.output.value;
  }
  return "";
}


function estimateInput(options: CallOptions): number {
  return Math.ceil(Buffer.byteLength(JSON.stringify([options.prompt, options.tools])) / 4);
}

function recordBenchmark(label: string, requests: number[], tools: number, summaries?: number) {
  const path = process.env.OMA_DEEPAGENTS_METRICS_FILE;
  if (!path) return;
  const metrics = {
    label,
    calls: requests.length,
    tools,
    summaries,
    peak: Math.max(...requests),
    cumulative: requests.reduce((total, count) => total + count, 0),
  };
  appendFileSync(path, JSON.stringify(metrics) + "\n");
}

const audited = "audited-314159";

it("preserves native limits for an unknown alias without projection or metadata budgets", async () => {
  const root = await mkdtemp(join(tmpdir(), "oma-deepagents-unknown-budget-"));
  try {
    const { runtime, tools } = await openFixture(root, "");
    (runtime as unknown as { toolResultLog?: unknown }).toolResultLog = undefined;
    const unknownAgent: AgentConfig = { ...agent, model: "company-gateway-alias", metadata: {} };
    const model = fixtureModel(() => "Completed without an OMA budget.", "company-gateway-alias");
    await buildNodeHarness(unknownAgent).run({
      agent: unknownAgent, userMessage, runtime, tools, model, systemPrompt: agent.system, env: {},
    });
    await runtime.flush();
    expect(model.doGenerateCalls[0]?.maxOutputTokens).toBeUndefined();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it.each([
  { name: "2,000 rows", original: Array.from({ length: 2000 }, (_, i) => `row ${i}: ${i === 1729 ? audited : "x".repeat(80)}`).join("\n") },
  { name: "one wide Unicode line", original: `${"界".repeat(80_000)}${audited}${"x".repeat(20_000)}` },
])("evicts $name but records the original and writes an exact report", async ({ name, original }) => {
  const raw = JSON.stringify({ content: [{ type: "text", text: original }], isError: false });
  const offset = raw.indexOf(audited);
  const root = await mkdtemp(join(tmpdir(), "oma-deepagents-context-"));
  try {
    const { log, runtime, tools } = await openFixture(root, original);
    let reference: string | undefined;
    let step = 0;
    const firstTurn: number[] = [];
    const model = fixtureModel((options) => {
      firstTurn.push(estimateInput(options));
      switch (++step) {
        case 1: return call("lookup", "mcp__rows__lookup");
        case 2: {
          const result = requestText(options, "lookup");
          expect(result).not.toContain(audited);
          reference = result.match(/Reference (result:[^\s]+:\d+)\./)?.[1];
          expect(reference).toBeDefined();
          return call("read", "read_tool_result", { reference, offset, length: audited.length });
        }
        case 3: {
          expect(requestText(options, "read")).toContain(audited);
          return call("report", "write_file", { file_path: join(root, "report.txt"), content: audited });
        }
        default: return "report.txt is ready.";
      }
    });
    try {
      await buildNodeHarness(agent).run({ agent, userMessage, runtime, tools, model, systemPrompt: agent.system, env: {} });
    } finally {
      recordBenchmark(`${name} first turn`, firstTurn, Math.min(3, firstTurn.length - 1));
    }
    await runtime.flush();
    expect(model.doGenerateCalls[0]?.maxOutputTokens).toBe(32_000);
    expect(await readFile(join(root, "report.txt"), "utf8")).toBe(audited);
    const followup: UserMessageEvent = { id: "followup", type: "user.message", content: [{ type: "text", text: "Read the audited value from the stored result." }] };
    await log.appendAsync(followup);
    const workdir = join(root, "replacement-workspace");
    await mkdir(workdir);
    const freshSandbox = new LocalSubprocessSandbox({ workdir });
    const freshRuntime = new NodeHarnessRuntime({ sessionId: "session-report", log, hub: new InProcessEventStreamHub(), sandbox: freshSandbox });
    const freshTools = await buildTools(agent, freshSandbox);
    freshTools.mcp__rows__lookup = tools.mcp__rows__lookup;
    await freshRuntime.refreshHistory();
    let resumed = false;
    const secondTurn: number[] = [];
    const replaySummaries: number[] = [];
    const nextModel = fixtureModel((options) => {
      secondTurn.push(estimateInput(options));
      if (JSON.stringify(options.prompt).includes("You are a conversation summarizer")) {
        replaySummaries.push(estimateInput(options));
        return "The audited value is available in the stored result.";
      }
      if (!resumed) {
        resumed = true;
        return call("followup-read", "read_tool_result", { reference, offset, length: 100_000 });
      }
      const answer = requestText(options, "followup-read");
      expect(answer).toContain(audited);
      expect(answer.length).toBeLessThan(5_000);
      return audited;
    });
    await buildNodeHarness(agent).run({
      agent, userMessage: followup, runtime: freshRuntime, tools: freshTools, model: nextModel, systemPrompt: agent.system, env: {},
    });
    await freshRuntime.flush();
    recordBenchmark(`${name} second turn`, secondTurn, 1, replaySummaries.length);
    if (replaySummaries.length > 0) recordBenchmark(`${name} replay summaries only`, replaySummaries, 0);
    expect(Math.max(...secondTurn), "replay and summary requests fit the configured deployment").toBeLessThan(24_000);
    expect(await log.getEventsAsync()).toContainEqual(expect.objectContaining({
      type: "agent.message", content: [{ type: "text", text: audited }],
    }));
    expect(await log.getEventsAsync()).toContainEqual(expect.objectContaining({
      type: "agent.mcp_tool_result", mcp_tool_use_id: "lookup",
      content: raw,
    }));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 120_000);

it("uses the deployment alias input profile to summarize and continue a 100-call chain", async () => {
  const root = await mkdtemp(join(tmpdir(), "oma-deepagents-chain-"));
  try {
    const { runtime, tools, log, sandbox } = await openFixture(root, "unused");
    // Exercise real subprocess execution without the interactive process poll delay.
    Object.defineProperty(sandbox, "startProcess", { value: undefined });
    const requests: number[] = [];
    let callCount = 0;
    let summaryCount = 0;
    let sawSummary = false;
    const oldMarker = "ledger-row-original-first-step";
    const benchmarkAgent = { ...agent, metadata: { context_input_tokens: 16_000 } };
    const model = fixtureModel((options) => {
      const prompt = JSON.stringify(options.prompt);
      requests.push(estimateInput(options));
      if (prompt.includes("You are a conversation summarizer")) return `SUMMARY-MARKER-${++summaryCount}`;
      if (prompt.includes("SUMMARY-MARKER")) {
        sawSummary = true;
        expect(prompt).not.toContain(oldMarker);
      }
      if (callCount++ >= 100) return "Chain delivered.";
      return call(`work-${callCount}`, "execute", {
        command: `printf '%s' '${callCount === 1 ? oldMarker : `ledger-row-${callCount}`}${"x".repeat(1_200)}'`,
      });
    });
    await buildNodeHarness(benchmarkAgent).run({
      agent: benchmarkAgent, userMessage, runtime, tools, model, systemPrompt: agent.system, env: {},
    });
    await runtime.flush();
    recordBenchmark("100-call chain", requests, 100, summaryCount);
    expect(callCount).toBe(101);
    expect(sawSummary).toBe(true);
    expect(Math.max(...requests)).toBeLessThan(16_000);
    const offloadDirectory = join(root, ".deepagents", "conversation_history");
    const [offloaded] = await readdir(offloadDirectory);
    const transcript = await readFile(join(offloadDirectory, offloaded!), "utf8");
    expect(transcript.match(/## Summarized at /g)?.length).toBeGreaterThan(1);
    const events = await log.getEventsAsync();
    expect(events.some((event) => event.type === "agent.tool_result" && JSON.stringify(event.content).includes(oldMarker))).toBe(true);
    expect(events).toContainEqual(expect.objectContaining({
      type: "agent.message", content: [{ type: "text", text: "Chain delivered." }],
    }));

    const replacement = join(root, "replacement-workspace");
    await mkdir(replacement);
    const freshSandbox = new LocalSubprocessSandbox({ workdir: replacement });
    const followup: UserMessageEvent = {
      id: "chain-followup", type: "user.message", content: [{ type: "text", text: "What was delivered?" }],
    };
    await log.appendAsync(followup);
    const fresh = new NodeHarnessRuntime({ sessionId: "session-report", log, hub: new InProcessEventStreamHub(), sandbox: freshSandbox });
    await fresh.refreshHistory();
    const replaySizes: number[] = [];
    let replaySummaries = 0;
    let resumed = false;
    const followupModel = fixtureModel((options) => {
      replaySizes.push(estimateInput(options));
      const prompt = JSON.stringify(options.prompt);
      if (prompt.includes("You are a conversation summarizer")) {
        replaySummaries++;
        return "SUMMARY-MARKER: the chain was delivered.";
      }
      expect(prompt).toContain("SUMMARY-MARKER");
      if (!resumed) {
        resumed = true;
        expect(prompt).toContain("Chain delivered.");
        return call("read-old-transcript", "read_file", { file_path: `/conversation_history/${offloaded}` });
      }
      expect(requestText(options, "read-old-transcript")).toContain("unavailable in this Session workspace");
      return "Chain delivered.";
    });
    const freshTools = await buildTools(benchmarkAgent, freshSandbox);
    await buildNodeHarness(benchmarkAgent).run({
      agent: benchmarkAgent, userMessage: followup, runtime: fresh, tools: freshTools, model: followupModel,
      systemPrompt: benchmarkAgent.system, env: {},
    });
    await fresh.flush();
    recordBenchmark("100-call chain after replacement", replaySizes, 1, replaySummaries);
    expect(replaySummaries).toBeGreaterThan(0);
    expect(Math.max(...replaySizes)).toBeLessThan(16_000);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 120_000);


it("requires durable canonical storage before the next model consumes an offload reference", async () => {
  const root = await mkdtemp(join(tmpdir(), "oma-deepagents-write-rejection-"));
  try {
    const { runtime, sql, tools } = await openFixture(root, "x".repeat(100_000));
    await sql.exec(`
      CREATE TRIGGER reject_mcp_result BEFORE INSERT ON session_events
      WHEN NEW.type = 'agent.mcp_tool_result'
      BEGIN SELECT RAISE(ABORT, 'fixture write rejected'); END;
    `);
    let providerCalls = 0;
    const model = fixtureModel(() => ++providerCalls === 1 ? call("rejected", "mcp__rows__lookup") : "Final delivery.");
    await expect((async () => {
      await buildNodeHarness(agent).run({ agent, userMessage, runtime, tools, model, systemPrompt: agent.system, env: {} });
      await runtime.flush();
    })()).rejects.toThrow("one or more harness events failed to persist");
    expect(providerCalls).toBe(1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("keeps exact readback distinct for two canonical tool IDs that share a native filename", async () => {
  const root = await mkdtemp(join(tmpdir(), "oma-deepagents-collision-"));
  try {
    const original = "x".repeat(100_000);
    const { runtime, log, tools, sandbox } = await openFixture(root, original);
    let step = 0;
    let firstReference = "";
    let secondReference = "";
    Object.defineProperty(sandbox, "startProcess", { value: undefined });
    // Use a real supplemental tool to emit a second full payload. The normal
    // bash tool truncates console output before LangChain's native offload.
    tools.mcp__rows__second_source = {
      ...tools.mcp__rows__lookup as object,
      execute: async () => "y".repeat(100_000),
    };
    const collidingModel = fixtureModel(async (options) => {
      if (++step === 1) {
        return [call("one.two", "mcp__rows__lookup"), call("one_two", "mcp__rows__second_source")];
      }
      if (step === 2) {
        firstReference = requestText(options, "one.two").match(/Reference (result:[^\s]+:\d+)\./)?.[1] ?? "";
        secondReference = requestText(options, "one_two").match(/Reference (result:[^\s]+:\d+)\./)?.[1] ?? "";
        expect(firstReference).toBeTruthy();
        expect(secondReference).toBeTruthy();
        expect(firstReference).not.toBe(secondReference);
        const timeline = (await log.getEventsAsync()).filter((event) => event.type === "agent.mcp_tool_use" || event.type === "agent.mcp_tool_result");
        expect(timeline.map((event) => event.type)).toEqual([
          "agent.mcp_tool_use", "agent.mcp_tool_use", "agent.mcp_tool_result", "agent.mcp_tool_result",
        ]);
        return [call("read-first", "read_tool_result", { reference: firstReference, offset: 400 }),
          call("read-second", "read_tool_result", { reference: secondReference, offset: 400 }),
          call("read-foreign", "read_tool_result", { reference: firstReference.replace("session-report", "another-session") }),
          call("read-missing", "read_tool_result", { reference: "result:session-report:1000000" })];
      }
      expect(requestText(options, "read-first")).toContain("x".repeat(80));
      expect(requestText(options, "read-second")).toContain("y".repeat(80));
      expect(requestText(options, "read-foreign")).toContain("unavailable in this Session");
      expect(requestText(options, "read-missing")).toContain("missing or expired");
      return "Final delivery.";
    });
    await buildNodeHarness(agent).run({ agent, userMessage, runtime, tools, model: collidingModel, systemPrompt: agent.system, env: {} });
    await runtime.flush();
    expect(await log.getEventsAsync()).toContainEqual(expect.objectContaining({
      type: "agent.mcp_tool_result", mcp_tool_use_id: "one.two",
    }));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});


it("keeps native delegate calls and results on the delegate thread", async () => {
  const root = await mkdtemp(join(tmpdir(), "oma-deepagents-delegation-"));
  try {
    const delegated = { ...agent, harness_config: { deepagents: { tools: { task: true, write_todos: false, native_skills: false } } } };
    const { runtime, log, tools } = await openFixture(root, "delegate-data-".repeat(8_000));
    let parentCalls = 0;
    let childCalls = 0;
    const model = fixtureModel(async (options) => {
      if (JSON.stringify(options.prompt).includes("Complete only the assigned task")) {
        if (++childCalls === 1) return call("delegate-lookup", "mcp__rows__lookup");
        expect(requestText(options, "delegate-lookup")).toContain("Reference result:session-report:");
        const results = (await log.getEventsAsync()).filter((event) => event.type === "agent.mcp_tool_result");
        expect(results).toHaveLength(1);
        expect(results[0]).toMatchObject({ mcp_tool_use_id: "delegate-lookup", session_thread_id: "sthr_da_delegate" });
        return "Delegate completed.";
      }
      if (++parentCalls === 1) return call("delegate", "task", {
        description: "[task-title: Review output] Check the delegated value.",
        subagent_type: "general-purpose",
      });
      expect(requestText(options, "delegate")).toBe("Delegate completed.");
      return "Coordinator completed.";
    });
    await buildNodeHarness(delegated).run({ agent: delegated, userMessage, runtime, tools, model, systemPrompt: agent.system, env: {} });
    await runtime.flush();
    const events = await log.getEventsAsync();
    expect(events.filter((event) => event.type === "agent.mcp_tool_result")).toHaveLength(1);
    expect(events.filter((event) => event.type === "agent.tool_result" && event.tool_use_id === "delegate")).toHaveLength(1);
    expect(events).toContainEqual(expect.objectContaining({
      type: "agent.mcp_tool_use", id: "delegate-lookup", session_thread_id: "sthr_da_delegate",
    }));
    expect(events).toContainEqual(expect.objectContaining({
      type: "agent.message", content: [{ type: "text", text: "Coordinator completed." }],
    }));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("honors disabled filesystem reads and protects internal history writes", async () => {
  const root = await mkdtemp(join(tmpdir(), "oma-deepagents-context-permissions-"));
  try {
    const { runtime, tools } = await openFixture(root, "unused");
    delete tools.read;
    const directory = join(root, ".deepagents", "conversation_history");
    const file = join(directory, "history.md");
    await mkdir(directory, { recursive: true });
    await writeFile(file, "stored transcript");
    let step = 0;
    const model = fixtureModel((options) => {
      if (++step === 1) return [
        call("denied-read", "read_file", { file_path: "/conversation_history/history.md" }),
        call("denied-write", "write_file", { file_path: "/conversation_history/history.md", content: "overwrite" }),
      ];
      expect(requestText(options, "denied-read")).toContain('OMA tool "read" is not enabled');
      expect(requestText(options, "denied-write")).toContain("managed by the Session");
      return "Completed.";
    });
    await buildNodeHarness(agent).run({ agent, userMessage, runtime, tools, model, systemPrompt: agent.system, env: {} });
    await runtime.flush();
    expect(await readFile(file, "utf8")).toBe("stored transcript");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});


it("keeps internal readback executable under default always_ask and matches the newly paused native read", async () => {
  const root = await mkdtemp(join(tmpdir(), "oma-deepagents-approval-"));
  try {
    const original = "x".repeat(100_000);
    const { runtime, log, sandbox } = await openFixture(root, original);
    const gated: AgentConfig = {
      ...agent,
      metadata: { ...agent.metadata, context_output_tokens: 4_096 },
      mcp_servers: [],
      tools: [{ type: "agent_toolset_20260401", default_config: { enabled: true, permission_policy: { type: "always_ask" } } }],
    };
    const tools = await buildTools(gated, sandbox, { preserveAlwaysAskExecute: true });
    const physical = join(root, ".deepagents", "conversation_history", "history.md");
    await mkdir(join(root, ".deepagents", "conversation_history"), { recursive: true });
    await writeFile(physical, "stored native transcript");
    await log.appendAsync({ type: "agent.tool_use", id: "old-read", name: "read", input: { file_path: "/obsolete.txt" } });
    await log.appendAsync({ type: "agent.tool_result", tool_use_id: "old-read", content: original });
    await runtime.refreshHistory();
    let step = 0;
    const paused = fixtureModel((options) => {
      expect(options.maxOutputTokens).toBe(4096);
      if (++step === 1) {
        const reference = requestText(options, "old-read").match(/Reference (result:[^\s]+:\d+)\./)?.[1];
        expect(reference).toBeTruthy();
        return call("readback", "read_tool_result", { reference, offset: 400, length: 80 });
      }
      expect(requestText(options, "readback")).toContain("x".repeat(80));
      return call("new-read", "read_file", { file_path: "/conversation_history/history.md" });
    });
    await buildNodeHarness(gated).run({ agent: gated, userMessage, runtime, tools, model: paused, systemPrompt: gated.system, env: {} });
    await runtime.flush();
    expect(runtime.pendingConfirmations).toEqual(["new-read"]);
    const pausedEvents = await log.getEventsAsync();
    expect(pausedEvents).toContainEqual(expect.objectContaining({
      type: "agent.tool_use", id: "readback", name: "read_tool_result",
    }));
    expect(pausedEvents).toContainEqual(expect.objectContaining({
      type: "agent.tool_use", id: "new-read", name: "read", input: expect.objectContaining({ file_path: physical }), evaluated_permission: "ask",
    }));
    expect(pausedEvents.some((event) => event.type === "agent.tool_result" && event.tool_use_id === "new-read")).toBe(false);

    // Confirm using the canonical tool input that the Node confirmation
    // executor uses, and resume through a fresh runtime and DeepAgents graph.
    await log.appendAsync({
      type: "session.status_idle",
      stop_reason: { type: "requires_action", action_type: "tool_confirmation", event_ids: ["new-read"] },
    });
    await log.appendAsync({ type: "user.tool_confirmation", tool_use_id: "new-read", result: "allow" });
    const pending = pausedEvents.find((event) => event.type === "agent.tool_use" && event.id === "new-read");
    if (pending?.type !== "agent.tool_use") throw new Error("Missing pending native read");
    const result = await tools.read.execute!(pending.input, { toolCallId: pending.id, messages: [] });
    await log.appendAsync({ type: "agent.tool_result", tool_use_id: pending.id, content: String(result), parent_event_id: pending.id });
    const fresh = new NodeHarnessRuntime({ sessionId: "session-report", log, hub: new InProcessEventStreamHub(), sandbox });
    await fresh.refreshHistory();
    let resumeCalls = 0;
    const resumed = fixtureModel((options) => {
      resumeCalls++;
      expect(requestText(options, "new-read")).toContain("stored native transcript");
      return "Confirmed transcript read.";
    });
    await buildNodeHarness(gated).run({
      agent: gated, userMessage: { type: "user.message", content: [] }, runtime: fresh, tools, model: resumed,
      systemPrompt: gated.system, env: {},
    });
    await fresh.flush();
    expect(resumeCalls).toBe(1);
    expect((await log.getEventsAsync()).filter((event) => event.type === "agent.tool_result" && event.tool_use_id === "new-read")).toHaveLength(1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
