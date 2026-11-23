import { describe, expect, it } from "vitest";
import { isAskOmaTextBuilderAgent, isInternalAskOmaSession } from "../src/lib/ask-oma-internal-session.js";
import {
  createAskOmaBuilderAgent,
  createAskOmaBuilderConversationAgent,
  createAskOmaDocumentBuilderAgent,
  createAskOmaRequirementExtractionAgent,
} from "../src/lib/ask-oma-diagnostic-agent.js";

describe("Ask OMA internal session classification", () => {
  it("recognizes Ask OMA internal sessions regardless of sandbox lifecycle", () => {
    expect(isInternalAskOmaSession({
      internal: true,
      ask_oma_read: "inspect",
      ask_oma_target: { type: "agent", id: "agent-1" },
    })).toBe(true);
  });

  it("does not classify arbitrary internal sessions as platform Ask OMA", () => {
    expect(isInternalAskOmaSession({ internal: true, ask_oma_read: "other" })).toBe(false);
    expect(isAskOmaTextBuilderAgent({ id: "agent_custom", metadata: { internal: true, ask_oma_builder: true } })).toBe(false);
  });

  it.each([
    [createAskOmaBuilderAgent, true],
    [createAskOmaBuilderConversationAgent, true],
    [createAskOmaDocumentBuilderAgent, false],
    [createAskOmaRequirementExtractionAgent, false],
  ] as const)("%p uses the text Builder runtime classification %s", (createAgent, expected) => {
    const agent = createAgent({ modelId: "org-model" });
    expect(isAskOmaTextBuilderAgent(agent)).toBe(expected);
  });
});
