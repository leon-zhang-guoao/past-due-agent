import { describe, expect, it } from "vitest";
import { createActionRendererRegistry, type ActionRendererSpec } from "./action-renderers";

const spec: ActionRendererSpec = {
  id: "test.renderer",
  version: "1.0.0",
  mode: "evidence",
  payload: { message: "hello" },
};

describe("action renderer registry", () => {
  it("resolves an exact renderer id and version", () => {
    const adapter = { id: spec.id, version: spec.version };
    const registry = createActionRendererRegistry([adapter]);

    expect(registry.find(spec)).toBe(adapter);
  });

  it("does not resolve a different version", () => {
    const registry = createActionRendererRegistry([
      { id: spec.id, version: "2.0.0" },
    ]);

    expect(registry.find(spec)).toBeUndefined();
  });

  it("allows an adapter to reject a payload", () => {
    const registry = createActionRendererRegistry([{
      id: spec.id,
      version: spec.version,
      canRender: () => false,
    }]);

    expect(registry.find(spec)).toBeUndefined();
  });
});
