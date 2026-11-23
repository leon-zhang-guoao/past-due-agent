import { describe, expect, it } from "vitest";
import { isAskOmaBuilderDocument } from "./ask-oma-builder-documents.js";

describe("isAskOmaBuilderDocument", () => {
  it("accepts JSON trajectories by extension and JSON media type", () => {
    expect(isAskOmaBuilderDocument({ filename: "trajectory.json", media_type: "application/octet-stream" })).toBe(true);
    expect(isAskOmaBuilderDocument({ filename: "trajectory.data", media_type: "application/json" })).toBe(true);
    expect(isAskOmaBuilderDocument({ filename: "trajectory.data", media_type: "text/json" })).toBe(true);
  });

  it("continues to reject unsupported attachment types", () => {
    expect(isAskOmaBuilderDocument({ filename: "trajectory.xml", media_type: "application/xml" })).toBe(false);
  });
});
