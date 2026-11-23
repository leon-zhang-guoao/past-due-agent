import { describe, expect, it } from "vitest";
import {
  isPresentationRenderCommand,
  latestResponseHasRenderableData,
  presentationToolDelivered,
  presentationToolChoiceFor,
  shouldFinishPresentationRenderCommand,
} from "../../apps/agent/src/harness/default-loop";
import type { UserMessageEvent } from "@open-managed-agents/shared";

const command = (action?: string): UserMessageEvent => ({
  type: "user.message",
  content: [{ type: "text", text: "internal command" }],
  metadata: { presentation: { action } },
});

describe("presentation render command", () => {
  it("forces the presentation tool only for an explicit render command", () => {
    expect(presentationToolChoiceFor(command("render_latest_response"), {
      present_response_blocks: {},
    })).toEqual({ type: "tool", toolName: "present_response_blocks" });
    expect(presentationToolChoiceFor(command("render_latest_response"), {
      present_response_blocks: {},
    }, false)).toBeUndefined();
    expect(presentationToolChoiceFor(command(), { present_response_blocks: {} })).toBeUndefined();
  });

  it("does not force a missing presentation tool", () => {
    expect(presentationToolChoiceFor(command("render_latest_response"), {})).toBeUndefined();
  });

  it("marks only the explicit command as a terminal presentation turn", () => {
    expect(isPresentationRenderCommand(command("render_latest_response"))).toBe(true);
    expect(isPresentationRenderCommand(command())).toBe(false);
  });

  it("finishes after the first delivered presentation instead of recursing", () => {
    expect(shouldFinishPresentationRenderCommand(command("render_latest_response"), [
      { toolName: "present_response_blocks" },
    ])).toBe(true);
    expect(shouldFinishPresentationRenderCommand(command("render_latest_response"), [
      { toolName: "read" },
    ])).toBe(false);
    expect(shouldFinishPresentationRenderCommand(command(), [
      { toolName: "present_response_blocks" },
    ])).toBe(false);
  });

  it("stops ordinary turns only after presentation delivery, not rejection", () => {
    expect(presentationToolDelivered({ steps: [{
      toolCalls: [{ toolName: "present_response_blocks" }],
      toolResults: [{ toolName: "present_response_blocks", output: "Presentation delivered." }],
    }] })).toBe(true);
    expect(presentationToolDelivered({ steps: [{
      toolCalls: [{ toolName: "present_response_blocks" }],
      toolResults: [{ toolName: "present_response_blocks", output: "Presentation rejected: invalid fallback" }],
    }] })).toBe(false);
  });

  it("only treats structured response data as eligible for explicit rendering", () => {
    expect(latestResponseHasRenderableData([
      { type: "agent.message", content: [{ type: "text", text: "A concise prose summary." }] },
    ])).toBe(false);
    expect(latestResponseHasRenderableData([
      { type: "agent.message", content: [{ type: "text", text: "| Country | Ratio |\n|---|---:|\n| US | 13.8% |" }] },
    ])).toBe(true);
    expect(latestResponseHasRenderableData([
      { type: "agent.message", content: [{ type: "text", text: "```json\n[{\"month\": \"Aug\", \"value\": 42}]\n```" }] },
    ])).toBe(true);
    expect(latestResponseHasRenderableData([
      { type: "agent.message", content: [{ type: "text", text: "Q1 revenue was $12m, Q2 was $15m, and Q3 was $18m. The trend rose each quarter." }] },
    ])).toBe(true);
    expect(latestResponseHasRenderableData([
      { type: "agent.message", content: [{ type: "text", text: "一季度收入 120 万，二季度收入 150 万，呈增长趋势。" }] },
    ])).toBe(true);
    expect(latestResponseHasRenderableData([
      { type: "agent.message", content: [{ type: "text", text: "苹果 40%，香蕉 60%。" }] },
    ])).toBe(true);
    expect(latestResponseHasRenderableData([
      { type: "agent.message", content: [{ type: "text", text: "The report covers Q1 revenue of $12m." }] },
    ])).toBe(false);
  });
});
