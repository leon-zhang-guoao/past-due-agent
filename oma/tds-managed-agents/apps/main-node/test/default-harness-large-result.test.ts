import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { APICallError, jsonSchema, tool } from "ai";
import { MockLanguageModelV3 } from "ai/test";
import { ModelError, RateLimitedError, type AgentConfig, type SessionEvent, type UserMessageEvent } from "@open-managed-agents/shared";
import { ensureSchema, SqlEventLog } from "@open-managed-agents/event-log/sql";
import { createBetterSqlite3SqlClient } from "@open-managed-agents/sql-client";
import { LocalSubprocessSandbox } from "@open-managed-agents/sandbox/adapters/local-subprocess";
import { buildTools } from "@open-managed-agents/agent/harness/tools";
import { expect, it } from "vitest";
import { buildNodeHarness } from "../src/lib/node-harness-factory";
import { NodeHarnessRuntime } from "../src/lib/node-harness-runtime";
import { InProcessEventStreamHub } from "../src/lib/event-stream-hub";
import { copySessionEventPrefix, removeSessionEventLog } from "../src/lib/node-session-branching";
import { ensureSessionExecutionInputSchema, SqlSessionExecutionInputQueue } from "../src/lib/node-session-execution-runner";
import { resolveDefaultContextBudget } from "../../agent/src/harness/default-context-budget";
import { resolveModelCapabilities } from "../../agent/src/harness/shared/model-capabilities";
import { knownExternalContextWindowTokens } from "../../agent/src/harness/shared/external-context-compaction";

type LanguageModelV3CallOptions = Parameters<MockLanguageModelV3["doStream"]>[0];
type LanguageModelV3StreamPart = Awaited<ReturnType<MockLanguageModelV3["doStream"]>>["stream"] extends ReadableStream<infer Part> ? Part : never;

const agent: AgentConfig = {
  id: "agent-report", name: "Report", model: "fixture", system: "Create an exact report.",
  version: 1, created_at: "2026-01-01T00:00:00Z",
  tools: [{ type: "agent_toolset_20260401" }],
  mcp_servers: [{ type: "http", name: "rows", url: "https://fixture.invalid/mcp" }],
  metadata: { compaction_enabled: false },
};

const userMessage: UserMessageEvent = { type: "user.message", content: [{ type: "text", text: "Extract the audited value and write report.txt." }] };

const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 1, text: 1, reasoning: 0 },
};

function harnessModel(
  respond: (options: LanguageModelV3CallOptions, step: number) => LanguageModelV3StreamPart[],
  summarize?: (options: LanguageModelV3CallOptions) => string,
  modelOptions: {
    modelId?: string;
    finishReason?: (parts: LanguageModelV3StreamPart[], step: number) => string;
    emptySteps?: number[];
  } = {},
) {
  const requests: LanguageModelV3CallOptions[] = [];
  const summaries: LanguageModelV3CallOptions[] = [];
  const model = new MockLanguageModelV3({
    ...(modelOptions.modelId ? { modelId: modelOptions.modelId } : {}),
    doGenerate: async (options) => {
      summaries.push(options);
      return {
        content: [{ type: "text", text: summarize?.(options) ?? "" }],
        finishReason: { unified: "stop", raw: "stop" },
        usage, warnings: [],
      };
    },
    doStream: async (options) => {
      requests.push(options);
      const parts = modelOptions.emptySteps?.includes(requests.length) ? [] : respond(options, requests.length);
      const unified = modelOptions.finishReason?.(parts, requests.length)
        ?? (parts.some((part) => part.type === "tool-call") ? "tool-calls" : "stop");
      return { stream: new ReadableStream<LanguageModelV3StreamPart>({ start(stream) {
        for (const part of parts) stream.enqueue(part);
        stream.enqueue({ type: "finish", finishReason: { unified, raw: unified }, usage });
        stream.close();
      } }) };
    },
  });
  return { requests, summaries, model };
}

it("uses GPT-6 model capabilities across the shared context budget resolver", async () => {
  const capabilities = resolveModelCapabilities("gpt-6-luna");
  expect(capabilities).toMatchObject({ contextWindowTokens: 1_050_000, maxInputTokens: 922_000, maxOutputTokens: 128_000 });
  expect(knownExternalContextWindowTokens("gpt-6-luna")).toBe(1_050_000);
  const budget = resolveDefaultContextBudget({}, knownExternalContextWindowTokens("gpt-6-luna"), capabilities);
  expect(budget).toMatchObject({ input: 922_000, output: 32_000, source: "model_capability_registry" });
});

it("retries one empty GPT-6 length response with a larger output budget and no tool replay", async () => {
  const gptAgent: AgentConfig = { ...agent, model: "gpt-6-luna", metadata: { compaction_enabled: false } };
  await sessionFixture("", async ({ runtime, tools, events, lookupCount }) => {
    let modelCalls = 0;
    const { model, requests } = harnessModel(() => {
      modelCalls += 1;
      if (modelCalls === 1) return [toolCall("lookup", "mcp__rows__lookup")];
      if (modelCalls === 2) return [];
      return [{ type: "text-start", id: "answer" }, { type: "text-delta", id: "answer", delta: "Recovered answer." }, { type: "text-end", id: "answer" }];
    }, undefined, {
      modelId: "gpt-6-luna",
      finishReason: (_parts, step) => step === 2 ? "length" : step === 1 ? "tool-calls" : "stop",
    });
    await buildNodeHarness(gptAgent).run({ agent: gptAgent, userMessage, runtime, tools, model, systemPrompt: agent.system, env: {} });
    await runtime.flush();
    expect(requests).toHaveLength(3);
    expect(requests.map((request) => request.maxOutputTokens)).toEqual([32_000, 32_000, 128_000]);
    expect(lookupCount()).toBe(1);
    expect(events).toContainEqual(expect.objectContaining({
      type: "agent.message",
      content: [{ type: "text", text: "Recovered answer." }],
    }));
    expect(events.some((event) => event.type === "session.error")).toBe(false);
  });
});

it("does not raise an explicitly configured gateway output ceiling", async () => {
  const gptAgent: AgentConfig = {
    ...agent,
    model: "gpt-6-luna",
    metadata: { compaction_enabled: false, context_output_tokens: 4_096 },
  };
  await sessionFixture("", async ({ runtime, tools }) => {
    const { model, requests } = harnessModel(() => [], undefined, {
      modelId: "gpt-6-luna",
      finishReason: () => "length",
    });
    await expect(buildNodeHarness(gptAgent).run({
      agent: gptAgent, userMessage, runtime, tools, model, systemPrompt: agent.system, env: {},
    })).rejects.toThrow("output budget 4096");
    expect(requests).toHaveLength(1);
    expect(requests[0]?.maxOutputTokens).toBe(4_096);
  });
});

it("keeps a length-recovery request inside an explicitly configured model window", async () => {
  const gptAgent: AgentConfig = {
    ...agent,
    model: "gpt-6-luna",
    metadata: { compaction_enabled: false, context_window_tokens: 50_000 },
  };
  await sessionFixture("", async ({ runtime, tools }) => {
    const { model, requests } = harnessModel(() => [{
      type: "text-start", id: "answer",
    }, { type: "text-delta", id: "answer", delta: "Recovered answer." }, { type: "text-end", id: "answer" }], undefined, {
      modelId: "gpt-6-luna",
      emptySteps: [1],
      finishReason: (_parts, step) => step === 1 ? "length" : "stop",
    });
    await buildNodeHarness(gptAgent).run({
      agent: gptAgent, userMessage, runtime, tools, model, systemPrompt: agent.system, env: {},
    });
    await runtime.flush();
    expect(requests.map((request) => request.maxOutputTokens)).toEqual([32_000, 33_616]);
    expect(requests[1]?.maxOutputTokens).toBeLessThanOrEqual(50_000 - 16_384);
  });
});

function toolCall(toolCallId: string, toolName: string, input: Record<string, unknown> = {}): LanguageModelV3StreamPart {
  return { type: "tool-call", toolCallId, toolName, input: JSON.stringify(input) };
}

async function sessionFixture(
  text: string,
  body: (fixture: Awaited<ReturnType<typeof openFixture>>) => Promise<void>,
  abortSignal?: AbortSignal,
) {
  const root = await mkdtemp(join(tmpdir(), "oma-large-result-"));
  try {
    await body(await openFixture(root, text, abortSignal));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

async function openFixture(root: string, result: string, abortSignal?: AbortSignal) {
  const sql = await createBetterSqlite3SqlClient(join(root, "session.sqlite"));
  await ensureSchema(sql);
  const log = new SqlEventLog(sql, "session-report", () => {});
  const hub = new InProcessEventStreamHub();
  const events: SessionEvent[] = [];
  hub.setPublishObserver((_sessionId, event) => { events.push(event); });
  const sandbox = new LocalSubprocessSandbox({ workdir: root });
  const runtime = new NodeHarnessRuntime({ sessionId: "session-report", log, hub, sandbox, abortSignal });
  await log.appendAsync(userMessage);
  await runtime.refreshHistory();
  let lookupCount = 0;
  const tools = await buildTools(agent, sandbox, {
    sessionId: "session-report",
    tenantId: "tenant-report",
    mcpBinding: { fetch: async (request) => {
      if (request.method !== "POST") return new Response(null, { status: 405 });
      const message = await request.json() as { id?: number; method: string; params?: { protocolVersion?: string } };
      if (message.id === undefined) return new Response(null, { status: 202 });
      if (message.method === "tools/call") lookupCount++;
      const results = {
        initialize: { protocolVersion: message.params?.protocolVersion, serverInfo: { name: "fixture", version: "1" }, capabilities: { tools: {} } },
        "tools/list": { tools: [{ name: "lookup", inputSchema: { type: "object" } }] },
        "tools/call": { content: [{ type: "text", text: result }] },
      };
      return Response.json({ jsonrpc: "2.0", id: message.id, result: results[message.method as keyof typeof results] });
    } },
  });
  return { root, log, sql, events, runtime, tools, sandbox, lookupCount: () => lookupCount };
}

function requestText(options: LanguageModelV3CallOptions, id: string): string {
  for (const message of options.prompt) {
    if (message.role !== "tool") continue;
    const result = message.content.find((part) => part.type === "tool-result" && part.toolCallId === id);
    if (result?.type === "tool-result" && result.output.type === "text") return result.output.value;
  }
  return "";
}

it.each([
  { name: "2,000 rows", original: Array.from({ length: 2000 }, (_, i) => `row ${i}: ${i === 1729 ? "audited-314159" : "x".repeat(80)}`).join("\n") },
  { name: "a wide single line", original: `${"界".repeat(24_000)}audited-314159${"x".repeat(20_000)}` },
])("pages $name from the real MCP result and writes the exact report", async ({ original }) => {
  await sessionFixture(original, async ({ root, log, runtime, tools, events }) => {
    const report = join(root, "report.txt");
    const expected = "audited-314159";
    const wire = JSON.stringify({ content: [{ type: "text", text: original }], isError: false });
    const offset = wire.indexOf(expected);
    const { model, requests } = harnessModel((options, step) => {
      if (step === 1) return [toolCall("lookup", "mcp__rows__lookup")];
      if (step === 2) {
        expect(JSON.stringify(options.prompt).includes(expected)).toBe(false);
        const preview = requestText(options, "lookup");
        const reference = preview.match(/result:session-report:\d+/)?.[0];
        expect(reference).toBeDefined();
        return [toolCall("page", "read_tool_result", { reference, offset, length: expected.length })];
      }
      if (step === 3) {
        const exact = requestText(options, "page").split("\n").at(-1);
        expect(exact).toBe(expected);
        return [toolCall("write", "write", { file_path: report, content: exact })];
      }
      return [{ type: "text-start", id: "final" }, { type: "text-delta", id: "final", delta: "report.txt is ready." }, { type: "text-end", id: "final" }];
    });
    await buildNodeHarness(agent).run({ agent, userMessage, runtime, tools, model, systemPrompt: agent.system, env: {} });
    await runtime.flush();
    expect(requests).toHaveLength(4);
    expect(await readFile(report, "utf8")).toBe(expected);
    const originalResult = { type: "agent.mcp_tool_result", mcp_tool_use_id: "lookup", content: wire, parent_event_id: "lookup" };
    expect(events).toContainEqual(expect.objectContaining(originalResult));
    expect(await log.getEventsAsync()).toContainEqual(expect.objectContaining(originalResult));
    expect(events).toContainEqual(expect.objectContaining({ type: "agent.message", content: [{ type: "text", text: "report.txt is ready." }] }));
  });
});

it("fails the turn before publishing a reference if the original result cannot be saved", async () => {
  await sessionFixture("x".repeat(30_000), async ({ sql, runtime, tools, events }) => {
    await sql.exec(`
      CREATE TRIGGER reject_mcp_result BEFORE INSERT ON session_events
      WHEN NEW.type = 'agent.mcp_tool_result'
      BEGIN SELECT RAISE(ABORT, 'fixture write rejected'); END;
    `);
    const { model, requests } = harnessModel(() => [toolCall("lookup", "mcp__rows__lookup")]);
    await expect(buildNodeHarness(agent).run({ agent, userMessage, runtime, tools, model, systemPrompt: agent.system, env: {} }))
      .rejects.toThrow("one or more harness events failed to persist");
    expect(requests).toHaveLength(1);
    expect(events.some((event) => event.type === "agent.mcp_tool_result")).toBe(false);
  });
});

it("bounds both wide-Unicode pages and the total readback included in a request", async () => {
  const original = "💡".repeat(20_000);
  const offset = JSON.stringify({ content: [{ type: "text", text: original }] }).indexOf("💡");
  await sessionFixture(original, async ({ runtime, tools, events }) => {
    const { model, requests } = harnessModel((options, step) => {
      if (step === 1) return [toolCall("lookup", "mcp__rows__lookup")];
      if (step === 2) {
        const reference = requestText(options, "lookup").match(/result:session-report:\d+/)?.[0];
        expect(reference).toBeDefined();
        const reads = Array.from({ length: 8 }, (_, i) => toolCall(`page-${i}`, "read_tool_result", {
          reference, offset, length: 99_999,
        }));
        return [...reads, toolCall("cross-session", "read_tool_result", {
          reference: reference!.replace("session-report", "another-session"), offset: 0, length: 32,
        })];
      }
      expect(requestText(options, "cross-session")).toContain("unavailable in this Session");
      const pages = Array.from({ length: 8 }, (_, i) => requestText(options, `page-${i}`));
      const included = pages.filter((page) => page.includes("next_offset="));
      expect(included.length).toBeGreaterThan(0);
      expect(included.length).toBeLessThan(8);
      for (const page of included) {
        const [header, slice] = page.split("\n");
        expect(header).toContain(`start=${offset}; end=${offset + 1024};`);
        expect(slice).toBe("💡".repeat(512));
      }
      expect(Buffer.byteLength(included.join(""), "utf8")).toBeLessThanOrEqual(8192);
      return [{ type: "text-start", id: "done" }, { type: "text-delta", id: "done", delta: "Checked the bounded pages." }, { type: "text-end", id: "done" }];
    });
    await buildNodeHarness(agent).run({ agent, userMessage, runtime, tools, model, systemPrompt: agent.system, env: {} });
    await runtime.flush();
    expect(requests).toHaveLength(3);
    expect(events.filter((event) => event.type === "agent.tool_result")).toHaveLength(9);
    expect(events.filter((event) => event.type === "session.requires_action")).toHaveLength(0);
  });
});

it("summarizes a 100-request tool chain and keeps the latest tool group and exact delivery", async () => {
  const filler = "sample data ".repeat(90);
  const reportAgent: AgentConfig = {
    ...agent,
    metadata: { context_window_tokens: 12_000, context_output_tokens: 1_000 },
  };
  await sessionFixture(filler, async ({ root, runtime, tools, log, events, sandbox }) => {
    const report = join(root, "report.txt");
    const expected = "Audited total: 314159";
    let sawSummary = false;
    const { requests, summaries, model } = harnessModel((options, step) => {
      const prompt = JSON.stringify(options.prompt);
      expect(prompt).toContain("Extract the audited value");
      if (step >= 2 && step <= 99) {
        const latest = options.prompt.at(-1);
        expect(JSON.stringify(latest)).toContain(filler);
        expect(JSON.stringify(latest)).toContain(`lookup-${step - 1}`);
      }
      if (prompt.includes("Collected progress summary")) sawSummary = true;
      if (sawSummary) {
        expect(prompt).toContain("Collected progress summary");
        expect(prompt).not.toContain('"toolCallId":"lookup-1"');
        expect(prompt).not.toContain('"toolCallId":"lookup-1-other"');
      }
      const calls = options.prompt.flatMap((message) => message.role === "assistant"
        ? message.content.filter((part) => part.type === "tool-call").map((part) => part.toolCallId) : []);
      const results = options.prompt.flatMap((message) => message.role === "tool"
        ? message.content.filter((part) => part.type === "tool-result").map((part) => part.toolCallId) : []);
      expect(results).toEqual(calls);
      if (step === 1) return [
        toolCall("lookup-1-other", "mcp__rows__lookup"),
        toolCall("lookup-1", "mcp__rows__lookup"),
      ];
      if (step < 99) return [toolCall(`lookup-${step}`, "mcp__rows__lookup")];
      if (step === 99) return [toolCall("write", "write", { file_path: report, content: expected })];
      return [{ type: "text-start", id: "final" }, { type: "text-delta", id: "final", delta: "report.txt is ready." }, { type: "text-end", id: "final" }];
    }, () => "Collected progress summary: continue the lookups, then write report.txt with the audited total 314159.");
    await buildNodeHarness(reportAgent).run({ agent: reportAgent, userMessage, runtime, tools, model, systemPrompt: agent.system, env: {} });
    await runtime.flush();

    const estimatedInput = (options: LanguageModelV3CallOptions) =>
      Math.ceil(Buffer.byteLength(JSON.stringify([options.prompt, options.tools, options.responseFormat])) / 4);
    const allRequests = [...requests, ...summaries];
    expect(requests).toHaveLength(100);
    expect(summaries.length).toBeGreaterThan(1);
    expect(sawSummary).toBe(true);
    const peak = Math.max(...allRequests.map(estimatedInput));
    const cumulative = allRequests.reduce((sum, options) => sum + estimatedInput(options), 0);
    expect(peak).toBeLessThan(11_000);
    expect(cumulative).toBeLessThan(750_000);
    for (const options of allRequests) expect(options.maxOutputTokens).toBe(1_000);
    console.info(`[fixture] requests=${requests.length} summaries=${summaries.length} peak=${peak} cumulative=${cumulative}`);
    expect(await readFile(report, "utf8")).toBe(expected);
    expect((await log.getEventsAsync()).filter((event) => event.type === "agent.mcp_tool_result")).toHaveLength(99);
    expect(events).toContainEqual(expect.objectContaining({ type: "agent.message", content: [{ type: "text", text: "report.txt is ready." }] }));

    const followUp: UserMessageEvent = { type: "user.message", content: [{ type: "text", text: "Confirm the report is complete." }] };
    await log.appendAsync(followUp);
    const rebuilt = new NodeHarnessRuntime({ sessionId: "session-report", log, hub: new InProcessEventStreamHub(), sandbox });
    await rebuilt.refreshHistory();
    const resumed = harnessModel((options) => {
      const prompt = JSON.stringify(options.prompt);
      expect(prompt).toContain("Collected progress summary");
      expect(prompt).toContain("Confirm the report is complete.");
      expect(prompt).not.toContain('"toolCallId":"lookup-1"');
      return modelText("done", "The report is complete.");
    });
    await buildNodeHarness(reportAgent).run({
      agent: reportAgent, userMessage: followUp, runtime: rebuilt, tools, model: resumed.model, systemPrompt: agent.system, env: {},
    });
    expect(resumed.summaries).toHaveLength(0);
    expect((await log.getEventsAsync()).filter((event) => event.type === "agent.mcp_tool_result")).toHaveLength(99);
  });
});

it.each(["system", "tools", "output reserve"] as const)("rejects fixed input that exceeds the budget due to %s", async (cause) => {
  await sessionFixture("", async ({ runtime, events }) => {
    const reportAgent: AgentConfig = {
      ...agent,
      metadata: {
        context_window_tokens: 4_000,
        context_output_tokens: cause === "output reserve" ? 3_600 : 400,
      },
    };
    const systemPrompt = cause === "system" ? "large system prompt ".repeat(850) : agent.system;
    const tools = cause === "tools" ? {
      wide: tool({ inputSchema: jsonSchema({
        type: "object",
        properties: { value: { type: "string", description: "large input schema ".repeat(850) } },
      }) }),
    } : {};
    const { requests, summaries, model } = harnessModel(() => []);
    await expect(buildNodeHarness(reportAgent).run({ agent: reportAgent, userMessage, runtime, tools, model, systemPrompt, env: {} }))
      .rejects.toThrow(/Context budget exceeded by fixed input.*input_limit=/);
    expect(requests).toHaveLength(0);
    expect(summaries).toHaveLength(0);
    expect(events.some((event) => event.type === "agent.message")).toBe(false);
  });
});

it("continues with the existing context after an empty summary until it exceeds the budget", async () => {
  const filler = "sample data ".repeat(90);
  const reportAgent: AgentConfig = {
    ...agent,
    metadata: { context_window_tokens: 10_000, context_output_tokens: 1_000 },
  };
  await sessionFixture(filler, async ({ runtime, tools, log }) => {
    const { requests, summaries, model } = harnessModel((options, step) => {
      if (step > 1) expect(JSON.stringify(options.prompt)).toContain('"toolCallId":"lookup-1"');
      return [toolCall(`lookup-${step}`, "mcp__rows__lookup")];
    }, () => "");
    await expect(buildNodeHarness(reportAgent).run({ agent: reportAgent, userMessage, runtime, tools, model, systemPrompt: agent.system, env: {} }))
      .rejects.toThrow(/Context budget exceeded.*summary was incomplete/);
    await runtime.flush();
    expect(summaries.length).toBeGreaterThan(1);
    expect(requests.length).toBeLessThan(100);
    expect((await log.getEventsAsync()).filter((event) => event.type === "agent.mcp_tool_result")).toHaveLength(requests.length);
  });
});

it("bounds every summary request when the starting history requires multiple batches", async () => {
  const reportAgent: AgentConfig = {
    ...agent,
    metadata: { context_window_tokens: 7_000, context_output_tokens: 1_000 },
  };
  await sessionFixture("", async ({ runtime, tools, log }) => {
    for (let index = 0; index < 12; index++) {
      await log.appendAsync({
        type: "agent.message",
        content: [{ type: "text", text: `Archived report segment ${index}\n${"historical scan ".repeat(180)}` }],
      });
      await log.appendAsync({
        type: "user.message",
        content: [{ type: "text", text: `Continue the archive after segment ${index}.` }],
      });
    }
    await log.appendAsync(userMessage);
    await runtime.refreshHistory();

    let batches = 0;
    const { requests, summaries, model } = harnessModel((options) => {
      const prompt = JSON.stringify(options.prompt);
      expect(prompt).toContain(`archive handoff ${batches}`);
      expect(prompt).toContain("Extract the audited value");
      expect(prompt).not.toContain("Archived report segment 0");
      return [{ type: "text-start", id: "final" }, { type: "text-delta", id: "final", delta: "Archive reviewed." }, { type: "text-end", id: "final" }];
    }, (options) => {
      const prompt = JSON.stringify(options.prompt);
      const estimatedInput = Math.ceil(Buffer.byteLength(prompt) / 4);
      expect(estimatedInput + 256 + options.maxOutputTokens!).toBeLessThanOrEqual(7_000);
      if (batches > 0) expect(prompt).toContain(`archive handoff ${batches}`);
      batches += 1;
      return `archive handoff ${batches}`;
    });
    await buildNodeHarness(reportAgent).run({ agent: reportAgent, userMessage, runtime, tools, model, systemPrompt: agent.system, env: {} });
    expect(requests).toHaveLength(1);
    expect(summaries.length).toBeGreaterThan(1);
  });
});

function modelText(id: string, delta: string): LanguageModelV3StreamPart[] {
  return [{ type: "text-start", id }, { type: "text-delta", id, delta }, { type: "text-end", id }];
}

async function appendOldToolGroups(log: SqlEventLog) {
  for (let step = 1; step < 8; step++) {
    await log.appendAsync({ type: "agent.tool_use", id: `legacy-${step}`, name: "read", input: {} });
    await log.appendAsync({
      type: "agent.tool_result", tool_use_id: `legacy-${step}`, content: `Old field value to be compacted ${"archive ".repeat(320)}`,
    });
  }
}

it("restores a compacted Default request and its exact readback after rebuilding the runtime", async () => {
  const exact = "audited-314159";
  const original = `${"legacy raw rows ".repeat(3000)}${exact}`;
  const reportAgent: AgentConfig = {
    ...agent,
    metadata: { context_window_tokens: 8_000, context_output_tokens: 1_000 },
  };
  await sessionFixture(original, async ({ root, log, sql, runtime, tools, sandbox }) => {
    const run = (model: MockLanguageModelV3, active: NodeHarnessRuntime, message = userMessage, config = reportAgent) =>
      buildNodeHarness(config).run({
        agent: config, userMessage: message, runtime: active, tools, model, systemPrompt: agent.system, env: {},
      });
    const rebuild = async (sessionId: string, source: SqlEventLog) => {
      const active = new NodeHarnessRuntime({ sessionId, log: source, hub: new InProcessEventStreamHub(), sandbox });
      await active.refreshHistory();
      return active;
    };
    const originalWire = JSON.stringify({ content: [{ type: "text", text: original }], isError: false });
    await log.appendAsync({ type: "span.model_request_start", model: "fixture" });
    await log.appendAsync({ type: "agent.mcp_tool_use", id: "legacy-lookup", mcp_server_name: "rows", name: "mcp__rows__lookup", input: {} });
    await log.appendAsync({ type: "agent.mcp_tool_result", mcp_tool_use_id: "legacy-lookup", content: originalWire });
    await log.appendAsync({ type: "span.model_request_end", model: "fixture" });
    await appendOldToolGroups(log);
    await runtime.refreshHistory();

    let reference = "";
    const prior = harnessModel((options, step) => {
      if (step === 1) return [toolCall("durable-lookup", "mcp__rows__lookup")];
      expect(requestText(options, "durable-lookup")).toContain("Oversized tool result.");
      return [{ type: "text-start", id: "first" }, { type: "text-delta", id: "first", delta: "Ready for follow-up." }, { type: "text-end", id: "first" }];
    }, (options) => {
      reference ||= JSON.stringify(options.prompt).match(/Reference (result:[^.]+)\./)?.[1] ?? "";
      return "The compacted report handoff.";
    });
    await run(prior.model, runtime);
    await runtime.flush();
    expect(prior.summaries.length).toBeGreaterThan(0);
    expect(reference).toMatch(/^result:session-report:/);

    const followUp: UserMessageEvent = { type: "user.message", content: [{ type: "text", text: "Read the exact value from the earlier lookup." }] };
    await log.appendAsync(followUp);
    const fresh = await rebuild("session-report", log);
    const report = join(root, "report.txt");
    const offset = originalWire.indexOf(exact);
    const resumed = harnessModel((options, step) => {
      const prompt = JSON.stringify(options.prompt);
      expect(prompt).toContain("The compacted report handoff.");
      expect(prompt).toContain("Read the exact value from the earlier lookup.");
      expect(prompt).toContain(reference);
      expect(prompt).not.toContain('"toolCallId":"legacy-1"');
      if (step === 1) return [toolCall("resumed-page", "read_tool_result", { reference, offset, length: exact.length })];
      if (step === 2) {
        expect(requestText(options, "resumed-page").split("\n")[1]).toBe(exact);
        return [toolCall("resumed-write", "write", { file_path: report, content: exact })];
      }
      return [{ type: "text-start", id: "final" }, { type: "text-delta", id: "final", delta: "Verified the value." }, { type: "text-end", id: "final" }];
    });
    await run(resumed.model, fresh, followUp);
    await fresh.flush();
    expect(resumed.summaries).toHaveLength(0);
    expect(await readFile(report, "utf8")).toBe(exact);
    expect((await log.getEventsAsync()).filter((event) => event.type === "agent.mcp_tool_result")).toHaveLength(2);

    const sourceEvents = await log.getEventsAsync();
    const response = sourceEvents.findLast((event) => event.type === "agent.message") as SessionEvent & { seq: number };
    expect(response).toBeDefined();
    await ensureSessionExecutionInputSchema(sql);
    const branch = new SqlEventLog(sql, "session-branch", () => {});
    const resultSeq = Number(reference.split(":").at(-1));
    await copySessionEventPrefix(sql, {
      sourceSessionId: "session-report", branchSessionId: "session-branch", responseSeq: response.seq,
    });
    const queue = new SqlSessionExecutionInputQueue(sql);
    const claim = () => queue.claimNext({ sessionId: "session-branch", workId: "branch-run", workerId: "worker", leaseEpoch: 1 });
    await expect(claim()).resolves.toBeNull();
    await branch.appendAsync(followUp);
    await expect(claim()).resolves.toMatchObject({ payload: { event: followUp } });
    // A branch reprojects the authorized copied raw events with its own scope.
    // Use a larger window to inspect that uncompressed history directly.
    const wideAgent = { ...reportAgent, metadata: { context_window_tokens: 30_000, context_output_tokens: 1_000 } };
    const branchReference = `result:session-branch:${resultSeq}`;
    const branchModel = harnessModel((options, step) => {
      const prompt = JSON.stringify(options.prompt);
      expect(prompt).not.toContain("The compacted report handoff.");
      expect(requestText(options, "legacy-lookup")).toContain(branchReference);
      if (step === 1) return [
        toolCall("source-scope", "read_tool_result", { reference, offset, length: exact.length }),
        toolCall("branch-scope", "read_tool_result", { reference: branchReference, offset, length: exact.length }),
      ];
      expect(requestText(options, "source-scope")).toBe("Tool result reference is unavailable in this Session.");
      expect(requestText(options, "branch-scope").split("\n")[1]).toBe(exact);
      return modelText("branch-final", "Verified from branch history.");
    });
    await run(branchModel.model, await rebuild("session-branch", branch), followUp, wideAgent);

    // Simulate the original result aging out while the checkpoint remains.
    await sql.prepare("DELETE FROM session_events WHERE session_id = ? AND seq = ?").bind("session-report", resultSeq).run();
    const expired = harnessModel((options, step) => {
      expect(JSON.stringify(options.prompt)).toContain(`Tool result references missing or expired: ${reference}.`);
      if (step === 1) return [toolCall("expired-page", "read_tool_result", { reference })];
      expect(requestText(options, "expired-page")).toBe("Tool result reference is missing or expired.");
      return modelText("expired-final", "The earlier result has expired.");
    });
    await run(expired.model, await rebuild("session-report", log), followUp, wideAgent);

    await removeSessionEventLog(sql, "session-report");
    await log.appendAsync(followUp);
    const deleted = harnessModel((options, step) => {
      expect(JSON.stringify(options.prompt)).not.toContain("The compacted report handoff.");
      if (step === 1) return [toolCall("deleted-page", "read_tool_result", { reference })];
      expect(requestText(options, "deleted-page")).toBe("Tool result reference is missing or expired.");
      return modelText("deleted-final", "The earlier result was deleted.");
    });
    await run(deleted.model, await rebuild("session-report", log), followUp, wideAgent);
  });
});

it("replays a compacted approval continuation with the original goal and one confirmed side effect", async () => {
  const config: AgentConfig = {
    ...agent,
    mcp_servers: [],
    tools: [{ type: "agent_toolset_20260401", configs: [{
      name: "write", enabled: true, permission_policy: { type: "always_ask" },
    }] }],
    metadata: { context_window_tokens: 8_000, context_output_tokens: 1_000 },
  };
  await sessionFixture("", async ({ root, log, runtime, sandbox }) => {
    const tools = await buildTools(config, sandbox);
    const run = (model: MockLanguageModelV3, active: NodeHarnessRuntime, message = userMessage) =>
      buildNodeHarness(config).run({
        agent: config, userMessage: message, runtime: active, tools, model, systemPrompt: agent.system, env: {},
      });
    await appendOldToolGroups(log);
    await runtime.refreshHistory();
    const filename = join(root, "approved.txt");
    const input = { file_path: filename, content: "approved exactly once" };
    const approval = harnessModel(() => [toolCall("approval-id", "write", input)], () => "The approval handoff.");
    await run(approval.model, runtime);
    await runtime.flush();
    expect(approval.summaries.length).toBeGreaterThan(0);
    expect(runtime.pendingConfirmations).toEqual(["approval-id"]);
    await expect(readFile(filename, "utf8")).rejects.toMatchObject({ code: "ENOENT" });

    // Replay the events emitted by the Node confirmation path before starting
    // its empty-message continuation on a fresh runtime after worker recovery.
    await log.appendAsync({
      type: "session.status_idle",
      stop_reason: { type: "requires_action", action_type: "tool_confirmation", event_ids: ["approval-id"] },
    });
    await log.appendAsync({ type: "user.tool_confirmation", tool_use_id: "approval-id", result: "allow" });
    const confirmed = await buildTools(config, sandbox, { preserveAlwaysAskExecute: true });
    const output = await confirmed.write.execute(input, { toolCallId: "approval-id", messages: [] });
    await log.appendAsync({
      type: "agent.tool_result", tool_use_id: "approval-id", content: output, parent_event_id: "approval-id",
    });
    const fresh = new NodeHarnessRuntime({ sessionId: "session-report", log, hub: new InProcessEventStreamHub(), sandbox });
    await fresh.refreshHistory();
    const resumed = harnessModel((options) => {
      const prompt = JSON.stringify(options.prompt);
      expect(prompt).toContain("The approval handoff.");
      expect(prompt).toContain("Extract the audited value and write report.txt.");
      expect(prompt).not.toContain('"toolCallId":"legacy-1"');
      expect(prompt).toContain('"type":"tool-call","toolCallId":"approval-id"');
      expect(requestText(options, "approval-id")).toBe(filename);
      return modelText("finished", "The approved file is ready.");
    });
    await run(resumed.model, fresh, { type: "user.message", content: [{ type: "text", text: "" }] });
    await fresh.flush();
    expect(resumed.summaries).toHaveLength(0);
    expect(fresh.pendingConfirmations).toEqual([]);
    expect(await readFile(filename, "utf8")).toBe(input.content);
    const persisted = await log.getEventsAsync();
    expect(persisted.filter((event) => event.type === "agent.tool_use" && event.id === "approval-id")).toHaveLength(1);
    expect(persisted.filter((event) => event.type === "agent.tool_result" && event.tool_use_id === "approval-id")).toHaveLength(1);
  });
});

function rejectedWindow(statusCode = 400, code = "context_length_exceeded") {
  return new APICallError({
    message: statusCode === 429 ? "Too Many Requests" : "Bad Request",
    url: "https://fixture.invalid/model",
    requestBodyValues: {},
    statusCode,
    responseBody: JSON.stringify({ error: { code } }),
    isRetryable: false,
  });
}

it("recovers the rejected model request and executes each completed MCP call once", async () => {
  await sessionFixture("retrieved rows ".repeat(300), async ({ log, runtime, tools, lookupCount }) => {
    const { model, requests, summaries } = harnessModel((_options, step) => {
      if (step < 4) return [toolCall(`lookup-${step}`, "mcp__rows__lookup")];
      if (step === 4) throw rejectedWindow();
      return [{ type: "text-start", id: "done" }, { type: "text-delta", id: "done", delta: "Done with all three lookups." }, { type: "text-end", id: "done" }];
    }, () => "All three lookups completed. Report the audited value from the latest result.");

    await buildNodeHarness(agent).run({ agent, userMessage, runtime, tools, model, systemPrompt: agent.system, env: {} });
    await runtime.flush();

    expect(requests).toHaveLength(5);
    expect(summaries).toHaveLength(1);
    const rejected = JSON.stringify(requests[3]!.prompt);
    const retry = JSON.stringify(requests[4]!.prompt);
    expect(retry.length).toBeLessThan(rejected.length);
    expect(retry).toContain("lookups completed");
    expect(retry).toContain("Extract the audited value");
    const latest = JSON.stringify(requests[4]!.prompt.at(-1));
    expect(latest).toContain('"toolCallId":"lookup-3"');
    expect(latest).toContain("retrieved rows");
    expect(retry).not.toContain('"toolCallId":"lookup-1"');
    expect(lookupCount()).toBe(3);
    const saved = await log.getEventsAsync();
    expect(saved.filter((event) => event.type === "agent.mcp_tool_result")).toHaveLength(3);
    expect(saved).toContainEqual(expect.objectContaining({ type: "agent.message", content: [{ type: "text", text: "Done with all three lookups." }] }));
  });
});

it("recovers an explicit streamed rejection before the provider emits content", async () => {
  await sessionFixture("retrieved rows ".repeat(300), async ({ log, runtime, tools, lookupCount }) => {
    const { model, requests, summaries } = harnessModel((_options, step) => {
      if (step < 3) return [toolCall(`lookup-${step}`, "mcp__rows__lookup")];
      if (step === 3) return [
        { type: "stream-start", warnings: [] },
        { type: "response-metadata", id: "provider-rejected" },
        { type: "error", error: { type: "error", code: "context_length_exceeded", message: "Context window exceeded." } },
      ];
      return [{ type: "text-start", id: "done" }, { type: "text-delta", id: "done", delta: "Delivered." }, { type: "text-end", id: "done" }];
    }, () => "Earlier lookup completed.");

    await buildNodeHarness(agent).run({ agent, userMessage, runtime, tools, model, systemPrompt: agent.system, env: {} });
    await runtime.flush();

    expect(requests).toHaveLength(4);
    expect(summaries).toHaveLength(1);
    expect(lookupCount()).toBe(2);
    expect(await log.getEventsAsync()).toContainEqual(expect.objectContaining({
      type: "agent.message", content: [{ type: "text", text: "Delivered." }],
    }));
  });
});

it.each([
  { name: "HTTP 429", failure: () => rejectedWindow(429), expected: RateLimitedError },
  { name: "another HTTP 400", failure: () => rejectedWindow(400, "invalid_tool_schema"), expected: ModelError },
])("preserves $name without applying overflow recovery", async ({ failure, expected }) => {
  await sessionFixture("retrieved rows ".repeat(300), async ({ runtime, tools, lookupCount }) => {
    const { model, requests, summaries } = harnessModel((_options, step) => {
      if (step < 3) return [toolCall(`lookup-${step}`, "mcp__rows__lookup")];
      throw failure();
    }, () => "Earlier lookup completed.");
    await expect(buildNodeHarness(agent).run({ agent, userMessage, runtime, tools, model, systemPrompt: agent.system, env: {} }))
      .rejects.toBeInstanceOf(expected);
    expect(requests).toHaveLength(3);
    expect(summaries).toHaveLength(0);
    expect(lookupCount()).toBe(2);
  });
});

it("stops after one smaller request when the provider still rejects the window", async () => {
  await sessionFixture("retrieved rows ".repeat(300), async ({ runtime, tools, lookupCount }) => {
    const { model, requests, summaries } = harnessModel((_options, step) => {
      if (step < 4) return [toolCall(`lookup-${step}`, "mcp__rows__lookup")];
      throw rejectedWindow();
    }, () => "Earlier lookups completed.");
    await expect(buildNodeHarness(agent).run({ agent, userMessage, runtime, tools, model, systemPrompt: agent.system, env: {} }))
      .rejects.toBeInstanceOf(ModelError);
    expect(requests).toHaveLength(5);
    expect(summaries).toHaveLength(1);
    expect(lookupCount()).toBe(3);
  });
});

it("preserves the original overflow failure when only fixed input is available", async () => {
  await sessionFixture("", async ({ runtime, tools }) => {
    const { model, requests, summaries } = harnessModel(() => { throw rejectedWindow(); });
    await expect(buildNodeHarness(agent).run({ agent, userMessage, runtime, tools, model, systemPrompt: agent.system, env: {} }))
      .rejects.toBeInstanceOf(ModelError);
    expect(requests).toHaveLength(1);
    expect(summaries).toHaveLength(0);
  });
});

it.each([
  {
    output: "assistant text",
    parts: [{ type: "text-start", id: "partial" }, { type: "text-delta", id: "partial", delta: "Partial report." }],
  },
  { output: "a tool call", parts: [toolCall("lookup-late", "mcp__rows__lookup")] },
] satisfies { output: string; parts: LanguageModelV3StreamPart[] }[])("never recovers overflow after emitting $output", async ({ parts }) => {
  await sessionFixture("retrieved rows ".repeat(300), async ({ runtime, tools, lookupCount }) => {
    const rejection = rejectedWindow();
    const { model, requests, summaries } = harnessModel((_options, step) => {
      if (step < 3) return [toolCall(`lookup-${step}`, "mcp__rows__lookup")];
      return [...parts, { type: "error", error: rejection }];
    }, () => "Earlier lookup completed.");
    await expect(buildNodeHarness(agent).run({ agent, userMessage, runtime, tools, model, systemPrompt: agent.system, env: {} }))
      .rejects.toBeInstanceOf(ModelError);
    expect(requests).toHaveLength(3);
    expect(summaries).toHaveLength(0);
    expect(lookupCount()).toBe(parts[0]?.type === "tool-call" ? 3 : 2);
  });
});

it("honors cancellation while an overflow rejection is arriving", async () => {
  const controller = new AbortController();
  await sessionFixture("retrieved rows ".repeat(300), async ({ events, runtime, tools, lookupCount }) => {
    const { model, requests, summaries } = harnessModel((_options, step) => {
      if (step < 3) return [toolCall(`lookup-${step}`, "mcp__rows__lookup")];
      controller.abort();
      throw rejectedWindow();
    }, () => "Earlier lookup completed.");
    await expect(buildNodeHarness(agent).run({ agent, userMessage, runtime, tools, model, systemPrompt: agent.system, env: {} }))
      .rejects.toMatchObject({ name: "AbortError" });
    await runtime.flush();
    expect(requests).toHaveLength(3);
    expect(summaries).toHaveLength(0);
    expect(lookupCount()).toBe(2);
    expect(events).toContainEqual(expect.objectContaining({ type: "span.model_request_end", finish_reason: "aborted" }));
  }, controller.signal);
});
