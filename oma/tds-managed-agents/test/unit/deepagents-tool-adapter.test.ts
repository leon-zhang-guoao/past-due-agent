import { describe, expect, it, vi } from "vitest";
import { DeepAgentsToolAdapter, toDeepAgentsToolName, toOmaToolName } from "../../apps/agent/src/harness/deepagents/tool-adapter";
import { z } from "zod";

function tool(execute: (input: Record<string, unknown>) => unknown) {
  return {
    description: "test",
    inputSchema: z.object({}).passthrough(),
    execute: vi.fn(async (input: Record<string, unknown>) => execute(input)),
  };
}

describe("DeepAgentsToolAdapter", () => {
  it("maps tool names between deepagents and OMA", () => {
    expect(toOmaToolName("execute")).toBe("bash");
    expect(toOmaToolName("read_file")).toBe("read");
    expect(toDeepAgentsToolName("bash")).toBe("execute");
    expect(toDeepAgentsToolName("edit")).toBe("edit_file");
  });

  it("validates the Phase 1 whitelist", () => {
    const tools = {
      bash: tool(() => "exit=0\nok"),
      read: tool(() => "hello"),
      write: tool(() => "ok"),
      edit: tool(() => "ok"),
      glob: tool(() => "Found 1 file\n/workspace/a.ts"),
      grep: tool(() => "/workspace/a.ts:1:hello"),
    };

    expect(() => DeepAgentsToolAdapter.validatePhase1Tools({ tools })).not.toThrow();
  });

  it("adapts skill materialization as a supplemental DeepAgents tool", async () => {
    const materialize = tool(() => ({
      type: "json",
      value: {
        mounted: [{
          source_path: "references/rules.md",
          target_path: "/sandbox/.skills/review/references/rules.md",
        }],
      },
    }));
    materialize.inputSchema = z.object({
      skill_id: z.string(),
      paths: z.array(z.string()),
    });

    expect(() => DeepAgentsToolAdapter.validatePhase1Tools({
      tools: {
        bash: tool(() => "exit=0\nok"),
        materialize_skill_assets: materialize,
      },
    })).not.toThrow();

    const supplemental = DeepAgentsToolAdapter.createSupplementalTools({
      tools: { materialize_skill_assets: materialize },
    });

    expect(supplemental).toHaveLength(1);
    expect(supplemental[0]?.name).toBe("materialize_skill_assets");
    await expect(supplemental[0]?.invoke({
      skill_id: "skill_review",
      paths: ["references/rules.md"],
    })).resolves.toContain("references/rules.md");
    expect(materialize.execute).toHaveBeenCalledWith(
      {
        skill_id: "skill_review",
        paths: ["references/rules.md"],
      },
      expect.objectContaining({ messages: [] }),
    );
  });

  it("adapts executable MCP tools as supplemental DeepAgents tools", async () => {
    const inputSchema = {
      type: "object",
      properties: {
        entity_type: { type: "string" },
      },
    };
    const listEntities = {
      description: "List Open Atlas entities",
      inputSchema: {
        _type: undefined,
        jsonSchema: inputSchema,
        validate: undefined,
      },
      execute: vi.fn(async (input: Record<string, unknown>) => ({
        type: "json",
        value: { entities: [{ name: input.entity_type ?? "vendor" }] },
      })),
    };

    expect(() => DeepAgentsToolAdapter.validatePhase1Tools({
      tools: {
        bash: tool(() => "exit=0\nok"),
        "mcp__open-atlas__list_entities": listEntities,
      },
    })).not.toThrow();

    const supplemental = DeepAgentsToolAdapter.createSupplementalTools({
      tools: { "mcp__open-atlas__list_entities": listEntities },
    });

    expect(supplemental).toHaveLength(1);
    expect(supplemental[0]?.name).toBe("mcp__open-atlas__list_entities");
    expect((supplemental[0] as unknown as { schema?: unknown }).schema).toEqual(inputSchema);
    await expect(supplemental[0]?.invoke({ entity_type: "vendor" })).resolves.toContain("vendor");
    expect(listEntities.execute).toHaveBeenCalledWith(
      { entity_type: "vendor" },
      expect.objectContaining({ messages: [] }),
    );
  });

  it("adapts executable OMA tools and callable agents as supplemental tools", async () => {
    const webFetch = tool(() => "Fetched page");
    const callAgent = tool((input) => `Child response to ${input.message}`);

    expect(() => DeepAgentsToolAdapter.validatePhase1Tools({
      tools: { web_fetch: webFetch, call_agent_researcher: callAgent },
    })).not.toThrow();

    const supplemental = DeepAgentsToolAdapter.createSupplementalTools({
      tools: { web_fetch: webFetch, call_agent_researcher: callAgent },
    });

    expect(supplemental.map((entry) => entry.name)).toEqual([
      "web_fetch",
      "call_agent_researcher",
    ]);
    await expect(supplemental[1]?.invoke({ message: "research this" }))
      .resolves.toContain("research this");
  });

  it("adapts deepagents backend calls to OMA tools", async () => {
    const bash = tool(() => "exit=0\nran");
    const read = tool((input) => `offset=${input.offset};limit=${input.limit}`);
    const glob = tool(() => "Found 2 files\n/workspace/b.ts\n/workspace/a.ts");
    const grep = tool(() => "/workspace/a.ts:7:needle");

    const backend = DeepAgentsToolAdapter.createBackend({
      tools: {
        bash,
        read,
        glob,
        grep,
      },
    });

    await expect(backend.execute("pwd")).resolves.toEqual({
      output: "ran",
      exitCode: 0,
      truncated: false,
    });
    expect(bash.execute).toHaveBeenCalledWith(
      { command: "pwd" },
      expect.objectContaining({ messages: [] }),
    );

    await expect(backend.read("/workspace/a.ts", 0, 10)).resolves.toEqual({
      content: "offset=1;limit=10",
      mimeType: "text/plain",
    });
    expect(read.execute).toHaveBeenCalledWith(
      { file_path: "/workspace/a.ts", offset: 1, limit: 10 },
      expect.objectContaining({ messages: [] }),
    );

    await expect(backend.glob("**/*.ts", "/workspace")).resolves.toEqual({
      files: [{ path: "/workspace/b.ts" }, { path: "/workspace/a.ts" }],
    });
    await expect(backend.grep("needle", "/workspace", "*.ts")).resolves.toEqual({
      matches: [{ path: "/workspace/a.ts", line: 7, text: "needle" }],
    });
  });
});
