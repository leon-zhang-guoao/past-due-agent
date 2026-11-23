import { describe, expect, it } from "vitest";
import { strandsToolsDeliveredPresentation } from "../../apps/agent/src/harness/strands-loop";

describe("Strands presentation turn control", () => {
  it("recognizes a successful presentation tool result", () => {
    expect(strandsToolsDeliveredPresentation({
      content: [{
        type: "toolResultBlock",
        status: "success",
        content: [{ type: "textBlock", text: "Presentation delivered." }],
      }],
    })).toBe(true);
  });

  it("does not end the turn for a rejected presentation", () => {
    expect(strandsToolsDeliveredPresentation({
      content: [{
        type: "toolResultBlock",
        status: "success",
        content: [{ type: "textBlock", text: "Presentation rejected: invalid fallback" }],
      }],
    })).toBe(false);
  });
});
