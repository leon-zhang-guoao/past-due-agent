import { tool, type ModelMessage, type ToolResultPart } from "ai";
import type { SessionEvent } from "@open-managed-agents/shared";
import { z } from "zod";
import type { HarnessRuntime } from "./interface";

const INLINE_RESULT_BYTES = 16 * 1024;
const PREVIEW_BYTES = 768;
const PAGE_BYTES = 2048;
const READBACK_BYTES_PER_REQUEST = 8 * 1024;
const encoder = new TextEncoder();

type ResultLog = NonNullable<HarnessRuntime["toolResultLog"]>;

type StoredResult = {
  seq: number;
  callId: string;
  text: string;
};

function storedResult(event: SessionEvent): StoredResult | undefined {
  const { seq } = event as { seq?: number };
  if (seq === undefined) return;
  if (event.type !== "agent.mcp_tool_result" && event.type !== "agent.tool_result") return;
  const callId = event.type === "agent.mcp_tool_result" ? event.mcp_tool_use_id : event.tool_use_id;
  const content = event.content;
  if (typeof content === "string") return { seq, callId, text: content };
  if (content.every((part) => part.type === "text")) return { seq, callId, text: JSON.stringify(content) };
}

function referenceSequence(sessionId: string, reference: string): number | undefined {
  const prefix = `result:${sessionId}:`;
  const seq = reference.startsWith(prefix) ? Number(reference.slice(prefix.length)) : NaN;
  if (Number.isSafeInteger(seq) && seq > 0 && reference === prefix + seq) return seq;
}

export function toolResultReferenceStatus(
  sessionId: string, references: string[], events: SessionEvent[],
): { available: string[]; expired: string[] } {
  const results = new Map(events.map(storedResult).flatMap((result) => result ? [[result.seq, result.text] as const] : []));
  const available: string[] = [];
  const expired: string[] = [];
  for (const reference of references) {
    const seq = referenceSequence(sessionId, reference);
    if (seq === undefined) continue;
    const text = results.get(seq);
    if (text !== undefined && byteLength(text) > INLINE_RESULT_BYTES) available.push(reference);
    else expired.push(reference);
  }
  return { available, expired };
}

function modelText(output: ToolResultPart["output"]): string | undefined {
  switch (output.type) {
    case "text":
    case "error-text":
      return output.value;
    case "json":
    case "error-json":
      return JSON.stringify(output.value);
    case "content":
      if (output.value.every((part) => part.type === "text")) {
        return JSON.stringify(output.value);
      }
  }
}

function byteLength(text: string): number {
  return encoder.encode(text).byteLength;
}

/** Range positions count UTF-16 code units in the canonical event content. */
function takePage(text: string, offset: number, length: number, maxBytes: number): { page: string; end: number } {
  let end = offset;
  let bytes = 0;
  while (end < text.length && end - offset < length) {
    const point = text.codePointAt(end)!;
    const units = point > 0xffff ? 2 : 1;
    const width = point <= 0x7f ? 1 : point <= 0x7ff ? 2 : units === 2 ? 4 : 3;
    if (bytes + width > maxBytes || end + units > offset + length) break;
    end += units;
    bytes += width;
  }
  return { page: text.slice(offset, end), end };
}

function textOutput(part: ToolResultPart, value: string): ToolResultPart {
  return {
    ...part,
    output: { type: part.output.type.startsWith("error-") ? "error-text" : "text", value },
  };
}

export function createToolResultProjection(log: ResultLog, configuredTools: Record<string, unknown>) {
  let toolName = "read_tool_result";
  while (Object.hasOwn(configuredTools, toolName)) toolName = `_${toolName}`;

  const prefix = `result:${log.sessionId}:`;
  const previews = new WeakMap<ToolResultPart, string>();

  const readInput = z.object({
    reference: z.string().max(512),
    offset: z.number().int().safe().nonnegative().default(0),
    length: z.number().int().safe().positive().default(PAGE_BYTES),
  });
  const readTool = tool({
    description: "Read a bounded range of an oversized result in this Session. The original event content is returned verbatim. Continue using next_offset, which is a UTF-16 offset in the original text.",
    inputSchema: readInput,
    execute: async (input) => {
      // Strands' FunctionTool forwards arguments from the model without
      // applying the schema's defaults or validating the range.
      const parsed = readInput.safeParse(input);
      if (!parsed.success) return "Invalid tool result reference or range.";
      const { reference, offset, length } = parsed.data;
      const seq = referenceSequence(log.sessionId, reference);
      if (seq === undefined) {
        return "Tool result reference is unavailable in this Session.";
      }

      const event = (await log.read()).find((event) => (event as { seq?: number }).seq === seq);
      const result = event && storedResult(event);
      if (!result || byteLength(result.text) <= INLINE_RESULT_BYTES) {
        return "Tool result reference is missing or expired.";
      }
      if (offset >= result.text.length) return `Offset out of range (length=${result.text.length}).`;
      const first = result.text.charCodeAt(offset);
      const previous = result.text.charCodeAt(offset - 1);
      if (first >= 0xdc00 && first <= 0xdfff && previous >= 0xd800 && previous <= 0xdbff) {
        return "Offset splits a Unicode character. Start one code unit earlier.";
      }
      const { page, end } = takePage(result.text, offset, Math.min(length, PAGE_BYTES), PAGE_BYTES);
      if (end === offset) return "Requested length splits a Unicode character. Request at least 2 code units.";
      const next = end === result.text.length ? "end" : end;
      return `start=${offset}; end=${end}; total=${result.text.length}; next_offset=${next}\n${page}`;
    },
  });

  function renderPreview(result: StoredResult): string | undefined {
    if (byteLength(result.text) <= INLINE_RESULT_BYTES) return;
    const { page, end } = takePage(result.text, 0, PREVIEW_BYTES, PREVIEW_BYTES);
    return `Oversized tool result. Preview [0,${end}) of ${result.text.length} UTF-16 code units. Reference ${prefix}${result.seq}. Use ${toolName} for exact ranges.\n${page}`;
  }

  function previewEvent(event: SessionEvent): string | undefined {
    const result = storedResult(event);
    if (result) return renderPreview(result);
  }

  async function project(messages: ModelMessage[]): Promise<ModelMessage[]> {
    let results: Map<string, StoredResult> | undefined;
    let pageBudget = READBACK_BYTES_PER_REQUEST;
    const projected: ModelMessage[] = [];

    // Limit accumulated readbacks in the current request, favoring the latest.
    // Walk backward for allocation and restore the original message/part order.
    for (const message of messages.toReversed()) {
      if (message.role !== "tool") {
        projected.push(message);
        continue;
      }
      const content: typeof message.content = [];
      for (const part of message.content.toReversed()) {
        if (part.type !== "tool-result") {
          content.push(part);
          continue;
        }
        const text = modelText(part.output);
        const bytes = text === undefined ? 0 : byteLength(text);
        if (part.toolName === toolName) {
          if (bytes > pageBudget) {
            content.push(textOutput(part, `Earlier page omitted from this request. Use ${toolName} to read the range again.`));
          } else {
            pageBudget -= bytes;
            content.push(part);
          }
          continue;
        }
        if (bytes <= INLINE_RESULT_BYTES) {
          content.push(part);
          continue;
        }
        let preview = previews.get(part);
        if (preview === undefined) {
          if (!results) {
            results = new Map();
            for (const event of await log.read()) {
              const result = storedResult(event);
              if (result) results.set(result.callId, result);
            }
          }
          const result = results.get(part.toolCallId);
          if (!result) throw new Error("Oversized tool result is missing from the durable Session log.");
          preview = renderPreview(result);
          if (preview === undefined) {
            content.push(part);
            continue;
          }
          previews.set(part, preview);
        }
        content.push(textOutput(part, preview));
      }
      projected.push({ ...message, content: content.reverse() });
    }
    return projected.reverse();
  }

  return { toolName, readTool, project, previewEvent };
}
