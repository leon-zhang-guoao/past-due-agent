import { describe, expect, it } from "vitest";
import { resolveWorkerWorkTypes } from "./work-types.js";

describe("resolveWorkerWorkTypes", () => {
  it("advertises batch writes only on the OpenSandbox SDK runner", () => {
    expect(resolveWorkerWorkTypes({ provider: "opensandbox", runner: "opensandbox" })).toContain("sandbox.write_files");
    expect(resolveWorkerWorkTypes({ provider: "openshell", runner: "openshell" })).not.toContain("sandbox.write_files");
    expect(resolveWorkerWorkTypes({ provider: "opensandbox", runner: "host-command" })).not.toContain("sandbox.write_files");
  });
  it("respects explicit work filters and rejects unsupported batch declarations", () => {
    expect(resolveWorkerWorkTypes({ provider: "opensandbox", runner: "opensandbox", configured: "sandbox.write_file" })).toEqual(["sandbox.write_file"]);
    expect(() => resolveWorkerWorkTypes({ provider: "openshell", runner: "openshell", configured: "sandbox.write_files" })).toThrow("requires the OpenSandbox");
  });
});
