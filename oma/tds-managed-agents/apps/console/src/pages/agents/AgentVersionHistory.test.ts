import { describe, expect, it } from "vitest";

import { mergeAgentVersionHistory } from "./agent-version-history";

const version = (value: number) => ({
  id: "agent_1",
  name: "Past due analyst",
  model: "gpt-5.6-luna",
  version: value,
  created_at: "2026-09-01T00:00:00.000Z",
});

describe("mergeAgentVersionHistory", () => {
  it("includes the live Agent configuration and replaces any stale copy of that version", () => {
    const current = { ...version(3), system: "Current instructions" };
    const result = mergeAgentVersionHistory([
      version(1),
      version(2),
      { ...version(3), system: "Stale instructions" },
    ], current);

    expect(result.map((item) => item.version)).toEqual([1, 2, 3]);
    expect(result.find((item) => item.version === 3)?.system).toBe("Current instructions");
  });
});
