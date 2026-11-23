import { generateText, type ModelMessage } from "ai";
import { MockLanguageModelV3 } from "ai/test";
import { afterEach, expect, it, vi } from "vitest";
import sharp from "sharp";
import type { HarnessContext } from "@open-managed-agents/agent/harness/interface";
import type { SessionEvent } from "@open-managed-agents/shared";
import { buildTools } from "@open-managed-agents/agent/harness/tools";
import { resolveModel } from "@open-managed-agents/agent/harness/provider";
import { InMemoryHistory } from "@open-managed-agents/agent/runtime/history";
import { withReadImageBudget } from "../../agent/src/harness/shared/read-images";
import { SummarizeCompactionStrategy } from "../../agent/src/harness/compaction";
import { buildNodeHarness } from "../src/lib/node-harness-factory";
import { prepareReadImage } from "../src/lib/prepare-read-image";

const path = "/sandbox/preview.png";
const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } };
const makePng = () => sharp({ create: { width: 2000, height: 100, channels: 3, background: "#3876be" } }).png().toBuffer();
const agentConfig = (harness: "default" | "strands" | "deepagents"): HarnessContext["agent"] => ({
  id: "agent_test", name: "Image test", version: 1, created_at: "2026-01-01T00:00:00Z",
  model: "mock", system: "Inspect the screenshot.", harness,
  tools: [{ type: "agent_toolset_20260401", default_config: { enabled: false }, configs: [{ name: "read", enabled: true }] }],
});
const userMessage = (id: string): HarnessContext["userMessage"] => ({
  id, type: "user.message", content: [{ type: "text", text: "Inspect the screenshot." }],
});

afterEach(() => vi.unstubAllGlobals());

it.each(["default", "strands", "deepagents"] as const)("%s sends a native image and replays only references", async (harness) => {
  const png = await makePng();
  const legacy = png.toString("base64");
  const prepared = await prepareReadImage(legacy);
  expect((await sharp(Buffer.from(prepared.data, "base64")).metadata()).width).toBe(1536);
  const agent = agentConfig(harness);
  const readFileBytes = vi.fn(async () => png);
  const sandbox = { readFileBytes } as unknown as HarnessContext["runtime"]["sandbox"];
  const tools = await buildTools(agent, sandbox, { prepareReadImage });
  const history = new InMemoryHistory();
  history.append(userMessage("old"));
  history.append({ type: "agent.tool_use", id: "legacy-image", name: "read", input: { file_path: path } });
  history.append({ type: "agent.tool_result", tool_use_id: "legacy-image", content: legacy });
  for (let index = 0; index < 110; index++) {
    const id = `earlier-image-${index}`;
    history.append({ type: "agent.tool_use", id, name: "read", input: { file_path: path } });
    history.append({ type: "agent.tool_result", tool_use_id: id, content: legacy });
  }
  const wireRequests: Array<{ input: unknown[] }> = [];
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
    wireRequests.push(JSON.parse(init.body as string));
    return Response.json({ id: "resp_test", created_at: 1, model: "mock", output: [] });
  }));
  const responses = resolveModel("mock", "test-key", "https://test.invalid/v1", "oai-responses-compatible");
  if (typeof responses === "string" || responses.specificationVersion !== "v3") throw new Error("Expected a Responses model");

  let requests = 0;
  const read = { type: "tool-call" as const, toolName: harness === "deepagents" ? "read_file" : "read", toolCallId: "new-image", input: JSON.stringify({ file_path: path }) };
  const model = new MockLanguageModelV3({
    doGenerate: async (options) => {
      await responses.doGenerate(options);
      const first = requests++ === 0;
      return { content: first ? [read] : [{ type: "text", text: "Inspected." }], finishReason: { unified: first ? "tool-calls" : "stop", raw: undefined }, usage, warnings: [] };
    },
    doStream: async (options) => {
      await responses.doGenerate(options);
      const first = requests++ === 0;
      return { stream: new ReadableStream({ start(controller) {
        if (first) {
          controller.enqueue({ type: "tool-input-start", id: read.toolCallId, toolName: read.toolName });
          controller.enqueue({ type: "tool-input-delta", id: read.toolCallId, delta: read.input });
          controller.enqueue({ type: "tool-input-end", id: read.toolCallId });
          controller.enqueue(read);
        } else {
          controller.enqueue({ type: "text-start", id: "answer" });
          controller.enqueue({ type: "text-delta", id: "answer", delta: "Inspected." });
          controller.enqueue({ type: "text-end", id: "answer" });
        }
        controller.enqueue({ type: "finish", finishReason: { unified: first ? "tool-calls" : "stop", raw: undefined }, usage });
        controller.close();
      } }) };
    },
  });
  const runtime = {
    history, sandbox, broadcast: (event: SessionEvent) => { history.append(event); },
    broadcastStreamStart: vi.fn(), broadcastChunk: vi.fn(), broadcastStreamEnd: vi.fn(),
    broadcastThinkingStart: vi.fn(), broadcastThinkingChunk: vi.fn(), broadcastThinkingEnd: vi.fn(),
    broadcastToolInputStart: vi.fn(), broadcastToolInputChunk: vi.fn(), broadcastToolInputEnd: vi.fn(),
  };
  for (const id of ["first", "resume"]) {
    const message = userMessage(id);
    history.append(message);
    await buildNodeHarness(agent).run({ agent, model, tools, systemPrompt: agent.system, env: {}, userMessage: message, runtime });
  }
  expect(readFileBytes).toHaveBeenCalledExactlyOnceWith(path);
  expect(wireRequests[0].input).toContainEqual(expect.objectContaining({
    type: "function_call_output", call_id: "legacy-image", output: expect.stringContaining("Read it again"),
  }));
  expect(wireRequests[1].input).toContainEqual(expect.objectContaining({
    type: "function_call_output", call_id: "new-image",
    output: [expect.objectContaining({ type: "input_image", image_url: `data:image/webp;base64,${prepared.data}` })],
  }));
  expect(JSON.stringify(wireRequests[2])).not.toContain(prepared.data);
  expect(JSON.stringify(wireRequests)).not.toContain(legacy);

  await new SummarizeCompactionStrategy().compact(history.getEvents(), {
    model, contextWindowTokens: 200_000, systemPrompt: "", tools: {},
    applyCacheStrategy: (system, tools, messages) => ({ system, tools, messages }),
  });
  expect(JSON.stringify(wireRequests.at(-1))).not.toContain(prepared.data);
  expect(wireRequests).toHaveLength(4);
});

it("handles bare sandbox stdout and rejects malformed image output", async () => {
  const data = (await makePng()).toString("base64");
  const exec = vi.fn(async () => data);
  const tools = await buildTools(agentConfig("default"), { exec } as unknown as HarnessContext["runtime"]["sandbox"]);
  const read = () => tools.read.execute({ file_path: path }, { toolCallId: "read", messages: [] });
  expect(await read()).toMatchObject({ type: "image", source: { media_type: "image/png", data } });
  exec.mockResolvedValueOnce("exit=0\n" + data);
  expect(await read()).toMatchObject({ type: "image", source: { data } });
  exec.mockResolvedValueOnce("unrecognized output");
  expect(await read()).toMatch(/^Error:/);
});

it("keeps only the newest four read images in a long turn and preserves tool IDs", async () => {
  const data = (await makePng()).toString("base64");
  const messages: ModelMessage[] = [{ role: "user", content: "Read each screenshot." }];
  for (let index = 0; index < 6; index++) {
    const id = `read-${index}`;
    messages.push({
      role: "assistant",
      content: [{ type: "tool-call", toolCallId: id, toolName: "read", input: { file_path: path } }],
    }, {
      role: "tool",
      content: [{
        type: "tool-result", toolCallId: id, toolName: "read",
        output: { type: "content", value: [{ type: "image-data", data, mediaType: "image/png" }] },
      }],
    });
  }
  const model = new MockLanguageModelV3({
    doGenerate: async ({ prompt }) => {
      const results = prompt.flatMap((message) => message.role === "tool" ? message.content : []);
      expect(results.map((result) => result.toolCallId)).toEqual(Array.from({ length: 6 }, (_, index) => `read-${index}`));
      expect(results.map((result) => result.type === "tool-result" && result.output.type === "content" && result.output.value[0]?.type))
        .toEqual(["text", "text", "image-data", "image-data", "image-data", "image-data"]);
      return { content: [{ type: "text", text: "Inspected." }], finishReason: { unified: "stop", raw: undefined }, usage, warnings: [] };
    },
  });
  await generateText({ model: withReadImageBudget(model), messages });
});

it("does not serialize read images as text on a Chat Completions connection", async () => {
  const data = (await makePng()).toString("base64");
  const fetcher = vi.fn(async (_url: string, init: RequestInit) => {
    const request = JSON.parse(init.body as string);
    expect(request.messages).toContainEqual(expect.objectContaining({
      role: "tool", tool_call_id: "read", content: expect.stringContaining("cannot receive images"),
    }));
    expect(init.body).not.toContain(data);
    return Response.json({
      id: "chatcmpl_test", object: "chat.completion", created: 1, model: "mock",
      choices: [{ index: 0, message: { role: "assistant", content: "OK" }, finish_reason: "stop" }],
    });
  });
  vi.stubGlobal("fetch", fetcher);
  const model = resolveModel("mock", "test-key", "https://test.invalid/v1", "oai-compatible");
  await generateText({
    model: withReadImageBudget(model),
    messages: [
      { role: "user", content: "Inspect the screenshot." },
      { role: "assistant", content: [{ type: "tool-call", toolCallId: "read", toolName: "read", input: { file_path: path } }] },
      { role: "tool", content: [{ type: "tool-result", toolCallId: "read", toolName: "read", output: {
        type: "content", value: [{ type: "image-data", data, mediaType: "image/png" }],
      } }] },
    ],
  });
  expect(fetcher).toHaveBeenCalledOnce();
});
