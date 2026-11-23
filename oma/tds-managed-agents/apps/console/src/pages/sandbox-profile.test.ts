import { describe, expect, it } from "vitest";
import { sandboxProfileForImage } from "./sandbox-profile";

describe("sandboxProfileForImage", () => {
  it("describes the known AIO image without inspecting a live sandbox", () => {
    expect(sandboxProfileForImage("ghcr.io/agent-infra/sandbox:1.11.0")).toMatchObject({
      name: "AIO Sandbox",
      executionUser: expect.stringContaining("Unknown"),
      interfaces: expect.arrayContaining(["Browser/Chrome", "Jupyter"]),
      services: expect.arrayContaining(["MCP browser", "MCP markitdown"]),
    });
  });
});
