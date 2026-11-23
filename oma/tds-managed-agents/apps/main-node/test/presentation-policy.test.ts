import { describe, expect, it } from "vitest";
import { resolvePresentationForTurn } from "../src/registry.js";

const agent = {
  id: "agent-1",
  name: "Reporting agent",
  model: "test-model",
  system: "test",
  tools: [],
  version: 1,
  created_at: "2026-08-26T00:00:00Z",
  presentation: {
    mode: "auto" as const,
    renderers: [
      { renderer: "io.vega-lite.chart", version: "1.0.0" },
      { renderer: "dev.tanstack.table", version: "1.0.0" },
    ],
  },
};

describe("presentation turn policy", () => {
  it("uses only the intersection of the Agent allowlist and client capabilities", () => {
    const effective = resolvePresentationForTurn(agent, {
      presentation: {
        mode: "auto",
        renderers: [
          { renderer: "dev.tanstack.table", version: "1.0.0" },
          { renderer: "com.example.unapproved", version: "1.0.0" },
        ],
      },
    });

    expect(effective.presentation?.renderers).toEqual([
      { renderer: "dev.tanstack.table", version: "1.0.0" },
    ]);
  });

  it("removes the presentation tool path when the user turns visualization off", () => {
    const effective = resolvePresentationForTurn(agent, { presentation: { mode: "off" } });
    expect(effective.presentation?.mode).toBe("off");
  });
});
