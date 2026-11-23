/** Diagnostic only: no model request, credentials, or production writes.
 * Verify historical interleaved events project to valid model messages.
 * Optional: --trajectory /absolute/path.json replays the first failed request.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { eventsToMessages, eventsToMessagesAsync } from "../../apps/agent/src/runtime/history";
import type { SessionEvent } from "@open-managed-agents/shared";
import type { ModelMessage } from "ai";

const call = (id: string): SessionEvent => ({
  type: "agent.mcp_tool_use", id, mcp_server_name: "diagnostic", name: "lookup", input: {},
} as SessionEvent);
const result = (id: string): SessionEvent => ({
  type: "agent.mcp_tool_result", mcp_tool_use_id: id, content: "ok",
} as SessionEvent);
const fixture = [call("A"), call("B"), result("A"), call("C"), result("B"), result("C")];

function missingResults(messages: ModelMessage[]) {
  const pending = new Set<string>();
  const violations: Array<{ index: number; nextRole: string; missingResults: string[] }> = [];
  for (const [index, message] of messages.entries()) {
    if (message.role !== "tool" && pending.size) {
      violations.push({ index, nextRole: message.role, missingResults: [...pending] });
      pending.clear();
    }
    if (!Array.isArray(message.content)) continue;
    for (const part of message.content) {
      if (part.type === "tool-call") pending.add(part.toolCallId);
      if (part.type === "tool-result") pending.delete(part.toolCallId);
    }
  }
  if (pending.size) violations.push({ index: messages.length, nextRole: "end", missingResults: [...pending] });
  return violations;
}

const pathIndex = process.argv.indexOf("--trajectory");
let events = fixture;
if (pathIndex >= 0) {
  const trace = JSON.parse(readFileSync(process.argv[pathIndex + 1], "utf8"));
  const failed = trace.events.find((event: any) => event.type === "span.model_request_end" && event.is_error);
  assert(failed, "trajectory must have a failed model request");
  const start = trace.events.find((event: any) => event.type === "span.model_request_start" && event.id === failed.model_request_start_id);
  assert(start, "failed model request must have a start event");
  events = trace.events.filter((event: any) => event.seq < start.seq);
}

for (const [name, messages] of [
  ["sync", eventsToMessages(events)],
  ["async", await eventsToMessagesAsync(events, async () => null)],
] as const) {
  const violations = missingResults(messages);
  console.log(JSON.stringify({ projection: name, eventCount: events.length, violations }));
  assert.deepEqual(violations, []);
}

// Each of the three complete transactions is load-bearing. Removing any one
// pair from the six-event fixture makes the remaining projection valid.
for (const removed of ["A", "B", "C"]) {
  const reduced = fixture.filter((event) => (
    event.type === "agent.mcp_tool_use" ? event.id : (event as any).mcp_tool_use_id
  ) !== removed);
  assert.deepEqual(missingResults(await eventsToMessagesAsync(reduced)), []);
}
console.log("Projection valid; all three transaction-removal controls passed.");

// Reproduce the error wrapper with the installed AI SDK, without HTTP calls.
if (process.argv.includes("--sdk-error")) {
  const { streamText, APICallError } = await import("ai");
  const { MockLanguageModelV3 } = await import("ai/test");
  const { describeHarnessFailure } = await import("../../packages/shared/src/errors");
  const upstream = new APICallError({
    message: "An assistant message with 'tool_calls' must be followed by tool messages responding to each 'tool_call_id'.",
    url: "https://diagnostic.invalid", requestBodyValues: {}, statusCode: 400, isRetryable: false,
  });
  let observed: unknown;
  const stream = streamText({
    model: new MockLanguageModelV3({ doStream: async () => { throw upstream; } }),
    prompt: "diagnostic", maxRetries: 0,
    onError: ({ error }) => { observed = error; },
  });
  await stream.consumeStream();
  assert.equal(observed, upstream);
  try {
    await stream.finishReason;
    assert.fail("expected NoOutputGeneratedError");
  } catch (error) {
    assert.equal((error as Error).message, "No output generated. Check the stream for errors.");
    const failure = describeHarnessFailure(error);
    assert.equal(failure.retryable, true);
    console.log(JSON.stringify({ upstreamStatus: upstream.statusCode, upstreamRetryable: upstream.isRetryable, rawSdkFailureBeforeHarnessHandling: failure }));
  }
}
