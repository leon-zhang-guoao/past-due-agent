import { afterEach, expect, it, vi } from "vitest";
import { DefaultHarness } from "@open-managed-agents/agent/harness/default-loop";
import { InMemoryHistory } from "@open-managed-agents/agent/runtime/history";
import type { SessionEvent } from "@open-managed-agents/shared";
import { MockLanguageModelV3 } from "ai/test";
import type { HarnessContext } from "@open-managed-agents/agent/harness/interface";
import { buildTools } from "@open-managed-agents/agent/harness/tools";
import { bindDecision } from "../src/lib/node-decisions";

afterEach(() => vi.unstubAllGlobals());

const agent: HarnessContext["agent"] = {
  id: "agent_test", name: "Decisions", version: 1, model: "luna",
  created_at: "2026-01-01T00:00:00Z", system: "Classify text.", tools: [],
};
const sandbox = {} as HarnessContext["runtime"]["sandbox"];

it.each([200, 503])("runs predicate Decisions through the built-in policy (upstream %i)", async (status) => {
  const gateway = vi.fn(async (_url: string, _request: RequestInit) => status === 200
    ? Response.json({ answers: [{ type: "predicate", name: "oma_decision", probability: 0.75 }] })
    : new Response("private gateway details", { status }));
  vi.stubGlobal("fetch", gateway);
  const requestDecision = bindDecision({
    model: "deployment-alias", baseUrl: "https://gateway.test/v1/", apiKey: "fixture-key",
    customHeaders: null,
  });
  expect(await buildTools(agent, sandbox, {})).not.toHaveProperty("decide");
  const policyAgent = {
    ...agent,
    tools: [{
      type: "agent_toolset_20260401", default_config: { enabled: false },
      configs: [{ name: "decide", enabled: true, permission_policy: { type: "always_ask" as const } }],
    }],
  };
  const disabled = await buildTools({
    ...agent, tools: [{ type: "agent_toolset_20260401", configs: [{ name: "decide", enabled: false }] }],
  }, sandbox, { requestDecision });
  expect(disabled).not.toHaveProperty("decide");
  const pending = await buildTools(policyAgent, sandbox, { requestDecision });
  expect(pending.decide?.execute).toBeUndefined();
  expect(gateway).not.toHaveBeenCalled();
  const tools = await buildTools(agent, sandbox, { requestDecision });
  let modelCalls = 0;
  const model = new MockLanguageModelV3({
    doStream: async () => {
      const first = modelCalls++ === 0;
      return { stream: new ReadableStream({
        start(controller) {
          if (first) {
            controller.enqueue({
              type: "tool-call", toolName: "decide", toolCallId: "decision-1",
              input: JSON.stringify({ input: "The parcel arrived.", question: "Was it delivered?" }),
            });
          } else {
            controller.enqueue({ type: "text-start", id: "done" });
            controller.enqueue({ type: "text-delta", id: "done", delta: "Decision checked." });
            controller.enqueue({ type: "text-end", id: "done" });
          }
          controller.enqueue({
            type: "finish", finishReason: { unified: first ? "tool-calls" : "stop", raw: undefined },
            usage: { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } },
          });
          controller.close();
        },
      }) };
    },
  });
  const history = new InMemoryHistory();
  const userMessage = { type: "user.message", content: [{ type: "text", text: "Private turn context" }] } as HarnessContext["userMessage"];
  history.append(userMessage);
  const events: SessionEvent[] = [];
  await new DefaultHarness().run({
    agent: { ...agent, metadata: { compaction_enabled: false } }, model, tools, userMessage,
    systemPrompt: agent.system, env: {}, runtime: {
      history, sandbox, broadcast: (event) => { events.push(event); history.append(event); },
      broadcastStreamStart: vi.fn(), broadcastChunk: vi.fn(), broadcastStreamEnd: vi.fn(),
      broadcastThinkingStart: vi.fn(), broadcastThinkingChunk: vi.fn(), broadcastThinkingEnd: vi.fn(),
      broadcastToolInputStart: vi.fn(), broadcastToolInputChunk: vi.fn(), broadcastToolInputEnd: vi.fn(),
    },
  });
  expect(events).toContainEqual(expect.objectContaining({ type: "agent.tool_use", name: "decide" }));
  expect(events).toContainEqual(expect.objectContaining({
    type: "agent.tool_result", content: expect.stringContaining(status === 200 ? '"probability":0.75' : "HTTP 503"),
  }));
  expect(modelCalls).toBe(2);
  expect(gateway).toHaveBeenCalledTimes(1);
  const [url, request] = gateway.mock.calls[0];
  expect(url).toBe("https://gateway.test/v1/decisions");
  expect(new Headers(request.headers).get("authorization")).toBe("Bearer fixture-key");
  expect(JSON.parse(String(request.body))).toEqual({
    model: "deployment-alias", input: "The parcel arrived.",
    questions: [{ name: "oma_decision", type: "predicate", instructions: "Was it delivered?" }],
  });
});

it("uses a Model Card's custom Decisions API URL", async () => {
  const gateway = vi.fn(async () => Response.json({
    answers: [{ type: "predicate", name: "oma_decision", probability: 0.8 }],
  }));
  vi.stubGlobal("fetch", gateway);
  const requestDecision = bindDecision({
    model: "gpt-6-luna", baseUrl: "https://gateway.test/v1",
    decisionsUrl: "https://gateway.test/ai/decision/gpt-6-luna/decisions",
    apiKey: "fixture-key", customHeaders: null,
  });
  await expect(requestDecision({ input: "Synthetic evidence", question: "Is this valid?" }))
    .resolves.toMatchObject({ status: "answered", probability: 0.8 });
  expect(gateway.mock.calls[0]?.[0]).toBe("https://gateway.test/ai/decision/gpt-6-luna/decisions");
});

it.each([
  [Response.json({ answers: [{ type: "refusal", name: "oma_decision" }] }), "refused"],
  [Response.json({ answers: [{ type: "predicate", name: "oma_decision", probability: 2 }] }), "error"],
  [new Response("private gateway details", { status: 503 }), "error"],
])("handles an unavailable predicate result after approval", async (response, status) => {
  const gateway = vi.fn(async () => response);
  vi.stubGlobal("fetch", gateway);
  const tools = await buildTools(agent, sandbox, {
    preserveAlwaysAskExecute: true,
    requestDecision: bindDecision({
      model: "alias", baseUrl: "https://gateway.test/v1", apiKey: "fixture-key", customHeaders: null,
    }),
  });
  const options = { toolCallId: "approved", messages: [] };
  expect(await tools.decide!.execute!({ input: "", question: "Is it ready?" }, options))
    .toMatchObject({ status: "error" });
  expect(gateway).not.toHaveBeenCalled();
  const result = await tools.decide!.execute!({ input: "Example", question: "Is it ready?" }, options);
  expect(result).toMatchObject({ status });
  expect(JSON.stringify(result)).not.toContain("private gateway details");
});

const choiceInput = {
  type: "choice",
  input: "The parcel arrived.",
  question: "What is its status?",
  choices: [{ value: "delivered" }, { value: "pending" }],
};

it("rejects invalid choice options and multiple questions before fetching", async () => {
  const fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  const tools = await buildTools(agent, sandbox, {
    requestDecision: bindDecision({ model: "alias", baseUrl: "https://gateway.test/v1", apiKey: "fixture", customHeaders: null }),
  });
  for (const input of [
    { ...choiceInput, choices: [{ value: "delivered" }] },
    { ...choiceInput, choices: [{ value: "same" }, { value: " same " }] },
    { ...choiceInput, choices: Array.from({ length: 21 }, (_, index) => ({ value: String(index) })) },
    { ...choiceInput, choices: [{ value: " " }, { value: "pending" }] },
    { ...choiceInput, questions: [{ question: "Another question?" }] },
  ]) {
    expect(await tools.decide!.execute!(input, { toolCallId: "invalid", messages: [] }))
      .toMatchObject({ status: "error" });
  }
  expect(fetcher).not.toHaveBeenCalled();
});

it.each([
  { type: "choice", choice: "unknown", confidence: 0.5, probabilities: [] },
  { type: "choice", choice: "delivered", confidence: 0.5, probabilities: [
    { value: "delivered", probability: 0.5 }, { value: "delivered", probability: 0.5 },
  ] },
  { type: "choice", choice: "delivered", confidence: -1, probabilities: [
    { value: "delivered", probability: 0.5 }, { value: "pending", probability: 0.5 },
  ] },
  { type: "choice", choice: "delivered", confidence: 0.5, probabilities: [
    { value: "delivered", probability: 1 }, { value: "pending", probability: 1 },
  ] },
  { type: "predicate", probability: 0.5 },
])("rejects an invalid upstream choice answer %#", async (answer) => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ answers: [{ name: "oma_decision", ...answer }] })));
  const tools = await buildTools(agent, sandbox, {
    requestDecision: bindDecision({ model: "alias", baseUrl: "https://gateway.test/v1", apiKey: "fixture", customHeaders: null }),
  });
  expect(await tools.decide!.execute!(choiceInput, { toolCallId: "invalid-answer", messages: [] }))
    .toMatchObject({ status: "error", message: expect.stringContaining("invalid answer") });
});
