import { describe, expect, it, vi } from "vitest";
import type { Event } from "../lib/events";
import {
  copyResponseText,
  latestAgentResponseKind,
  normalizeSessionTitle,
  provisioningPresentation,
  describeModelServiceUnavailable,
  shouldHideProvisioningInConversation,
  shouldRenderConversationEvent,
  isBranchableResponse,
  shouldShowProvisioningActivity,
} from "./SessionDetail";

describe("provisioningPresentation", () => {
  it("normalizes a user-entered session name and rejects blank names", () => {
    expect(normalizeSessionTitle("  Past Due monitor  ")).toBe("Past Due monitor");
    expect(normalizeSessionTitle("   ")).toBeNull();
  });

  it("identifies an Azure upstream 503 as a model service outage", () => {
    expect(describeModelServiceUnavailable(
      "No output generated; Azure upstream HTTP 503; gateway HTTP 500",
      "gpt-5.6-luna",
    )).toEqual({
      title: "Model service temporarily unavailable: gpt-5.6-luna",
      detail: "gpt-5.6-luna is temporarily unavailable from its provider (Azure upstream HTTP 503). Please retry shortly or select another model/deployment.",
    });
  });

  it("recognizes a presentation as the latest Agent response", () => {
    expect(latestAgentResponseKind([
      { type: "agent.message", content: [{ type: "text", text: "Earlier Markdown" }] },
      { type: "agent.presentation", blocks: [] },
    ] as Event[])).toBe("presentation");
    expect(latestAgentResponseKind([
      { type: "agent.presentation", blocks: [] },
      { type: "agent.message", content: [{ type: "text", text: "Newer Markdown" }] },
    ] as Event[])).toBe("message");
    expect(latestAgentResponseKind([])).toBeUndefined();
  });

  it("copies the complete Agent response to the clipboard", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });

    await copyResponseText("First paragraph\n\nSecond paragraph");

    expect(writeText).toHaveBeenCalledWith("First paragraph\n\nSecond paragraph");
  });

  it("renders dependency installation as platform preparation rather than agent thinking", () => {
    expect(provisioningPresentation({
      type: "session.provisioning_progress",
      phase: "install_dependencies",
      status: "running",
      source: "skill_preflight",
      skill_id: "skill_123",
      runtime: "python",
      message: "Installing declared Python dependencies",
      elapsed_ms: 4200,
    })).toEqual({
      detail: "Installing declared Python dependencies (4.2s)",
      tone: "running",
    });
  });

  it("keeps provisioning events out of the durable conversation history", () => {
    const events = [
      {
        type: "session.provisioning_progress",
        phase: "install_dependencies",
        status: "running",
      },
      {
        type: "session.provisioning_degraded",
        phase: "install_dependencies",
        status: "completed",
      },
    ] as Event[];

    expect(shouldHideProvisioningInConversation(events, 0)).toBe(true);
    expect(shouldHideProvisioningInConversation(events, 1)).toBe(true);
  });

  it("does not create Conversation children for invisible bridge events", () => {
    expect(shouldRenderConversationEvent({ type: "session.thread_created" } as Event)).toBe(false);
    expect(shouldRenderConversationEvent({ type: "span.model_request_start" } as Event)).toBe(false);
    expect(shouldRenderConversationEvent({ type: "agent.tool_use", id: "call_1", name: "task", input: {} } as Event)).toBe(true);
  });

  it("offers branching only for persisted assistant messages with a sequence", () => {
    expect(isBranchableResponse({ type: "agent.message", seq: 12 } as Event)).toBe(true);
    expect(isBranchableResponse({ type: "agent.presentation", seq: 12 } as Event)).toBe(false);
    expect(isBranchableResponse({ type: "agent.message" } as Event)).toBe(false);
  });

  it("only surfaces a live provisioning update for the active user turn", () => {
    const event = { type: "session.provisioning_progress" } as Event;
    const activeTurn = {
      historical: false,
      loadingHistory: false,
      activeTurn: true,
      alreadySeen: false,
    };

    expect(shouldShowProvisioningActivity(event, activeTurn)).toBe(true);
    expect(shouldShowProvisioningActivity(event, { ...activeTurn, historical: true })).toBe(false);
    expect(shouldShowProvisioningActivity(event, { ...activeTurn, loadingHistory: true })).toBe(false);
    expect(shouldShowProvisioningActivity(event, { ...activeTurn, activeTurn: false })).toBe(false);
    expect(shouldShowProvisioningActivity(event, { ...activeTurn, alreadySeen: true })).toBe(false);
    expect(shouldShowProvisioningActivity(
      { type: "session.provisioning_completed", status: "completed" } as Event,
      activeTurn,
    )).toBe(false);
  });
});
