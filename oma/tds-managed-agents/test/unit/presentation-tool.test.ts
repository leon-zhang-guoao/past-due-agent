import { describe, expect, it, vi } from "vitest";
import { buildTools } from "../../apps/agent/src/harness/tools";
import { TestSandbox } from "../../apps/agent/src/runtime/sandbox";
import type { AgentConfig, SessionEvent } from "@open-managed-agents/shared";

const configuredRenderers = [
  { renderer: "io.vega-lite.chart", version: "1.0.0" },
  { renderer: "dev.tanstack.table", version: "1.0.0" },
];

const config = (presentation: AgentConfig["presentation"] = { mode: "auto", renderers: configuredRenderers }): AgentConfig => ({
  id: "agent_presentation",
  name: "Presentation agent",
  model: "claude-sonnet-4-6",
  system: "Be helpful.",
  tools: [{ type: "agent_toolset_20260401" }],
  version: 1,
  created_at: new Date().toISOString(),
  presentation,
});

const executeOptions = { toolCallId: "toolu_presentation", messages: [], abortSignal: undefined };

describe("present_response_blocks", () => {
  it("emits an ordered, durable UI-neutral presentation event", async () => {
    const broadcastEvent = vi.fn<(event: SessionEvent) => void>();
    const tools = await buildTools(config(), new TestSandbox(), { broadcastEvent });

    const result = await tools.present_response_blocks.execute({
      blocks: [
        { type: "markdown", markdown: "## Summary" },
        {
          type: "extension",
          renderer: "io.vega-lite.chart",
          renderer_version: "1.0.0",
          payload: {
            spec: {
              data: { values: [{ month: "August", revenue: 2400000 }] },
              mark: "bar",
              encoding: {
                x: { field: "month", type: "nominal" },
                y: { field: "revenue", type: "quantitative" },
              },
            },
          },
          fallback_markdown: "- Revenue in August: **$2.4M**",
        },
      ],
    }, executeOptions);

    expect(result).toContain("Presentation delivered");
    expect(broadcastEvent).toHaveBeenCalledWith(expect.objectContaining({
      type: "agent.presentation",
      blocks: expect.arrayContaining([expect.objectContaining({ renderer: "io.vega-lite.chart" })]),
    }));
  });

  it("does not expose the capability when the agent disables it", async () => {
    const tools = await buildTools(config({ mode: "off" }), new TestSandbox(), { broadcastEvent: vi.fn() });
    expect(tools.present_response_blocks).toBeUndefined();
  });

  it("rejects a rich block without a Markdown fallback", async () => {
    const broadcastEvent = vi.fn<(event: SessionEvent) => void>();
    const tools = await buildTools(config(), new TestSandbox(), { broadcastEvent });
    const result = await tools.present_response_blocks.execute({
      blocks: [{ type: "extension", renderer: "io.vega-lite.chart", renderer_version: "1.0.0", payload: {
        spec: {
          data: { values: [{ month: "August", revenue: 2400000 }] },
          mark: "bar",
          encoding: { x: { field: "month", type: "nominal" }, y: { field: "revenue", type: "quantitative" } },
        },
      } }],
    }, executeOptions);
    expect(result).toContain("fallback_markdown");
    expect(broadcastEvent).not.toHaveBeenCalled();
  });

  it("repairs a Vega fallback incorrectly nested inside payload.spec before validation", async () => {
    const broadcastEvent = vi.fn<(event: SessionEvent) => void>();
    const tools = await buildTools(config(), new TestSandbox(), { broadcastEvent });
    const input = {
      blocks: [
        { type: "markdown", markdown: "## Summary" },
        {
          type: "extension",
          title: "Daily trend",
          renderer: "io.vega-lite.chart",
          renderer_version: "1.0.0",
          payload: {
            spec: {
              data: { values: [{ date: "2026-08-27", country: "US", ratio: 0.1388 }] },
              mark: "line",
              encoding: {
                x: { field: "date", type: "temporal" },
                y: { field: "ratio", type: "quantitative" },
                color: { field: "country", type: "nominal" },
              },
              fallback_markdown: "US past-due ratio was **13.88%** on 2026-08-27.",
            },
          },
        },
        {
          type: "extension",
          renderer: "dev.tanstack.table",
          renderer_version: "1.0.0",
          payload: {
            columns: [{ key: "country", label: "Country" }],
            rows: [{ country: "US" }],
          },
          fallback_markdown: "| Country |\n|---|\n| US |",
        },
      ],
    };
    const presentationTool = tools.present_response_blocks as unknown as {
      inputSchema: { parse: (value: unknown) => unknown };
      execute: (value: unknown, options: typeof executeOptions) => Promise<string>;
    };
    // Exercise the real AI SDK tool boundary: execute may receive the raw
    // model object rather than the value returned by inputSchema.parse().
    const result = await presentationTool.execute(input, executeOptions);

    expect(result).toContain("Presentation delivered");
    expect(broadcastEvent).toHaveBeenCalledWith(expect.objectContaining({
      type: "agent.presentation",
      blocks: [
        expect.objectContaining({ type: "markdown" }),
        expect.objectContaining({
          renderer: "io.vega-lite.chart",
          fallback_markdown: "US past-due ratio was **13.88%** on 2026-08-27.",
          payload: expect.not.objectContaining({ fallback_markdown: expect.anything() }),
        }),
        expect.objectContaining({ renderer: "dev.tanstack.table" }),
      ],
    }));
  });

  it("rejects Markdown-only presentation blocks", async () => {
    const broadcastEvent = vi.fn<(event: SessionEvent) => void>();
    const tools = await buildTools(config(), new TestSandbox(), { broadcastEvent });

    const result = await tools.present_response_blocks.execute({
      blocks: [{ type: "markdown", markdown: "## A prose response" }],
    }, executeOptions);

    expect(result).toContain("requires at least one enabled renderer extension");
    expect(broadcastEvent).not.toHaveBeenCalled();
  });

  it("delivers valid blocks after discarding a stray text block", async () => {
    const broadcastEvent = vi.fn<(event: SessionEvent) => void>();
    const tools = await buildTools(config(), new TestSandbox(), { broadcastEvent });

    const result = await tools.present_response_blocks.execute({
      blocks: [
        { type: "markdown", markdown: "## Summary" },
        {
          type: "extension",
          renderer: "dev.tanstack.table",
          renderer_version: "1.0.0",
          payload: {
            columns: [{ key: "country", label: "Country" }],
            rows: [{ country: "US" }],
          },
          fallback_markdown: "| Country |\n|---|\n| US |",
        },
        'provenance={"]}',
      ],
      provenance: { summary: "A valid presentation with accidental trailing text." },
    }, executeOptions);

    expect(result).toContain("Presentation delivered");
    expect(broadcastEvent).toHaveBeenCalledTimes(1);
    expect(broadcastEvent).toHaveBeenCalledWith(expect.objectContaining({
      type: "agent.presentation",
      blocks: [
        expect.objectContaining({ type: "markdown" }),
        expect.objectContaining({ renderer: "dev.tanstack.table" }),
      ],
    }));
  });

  it("publishes at most one presentation per tool instance", async () => {
    const broadcastEvent = vi.fn<(event: SessionEvent) => void>();
    const tools = await buildTools(config(), new TestSandbox(), { broadcastEvent });
    const input = {
      blocks: [
        { type: "markdown", markdown: "## Summary" },
        {
          type: "extension",
          renderer: "dev.tanstack.table",
          renderer_version: "1.0.0",
          payload: { columns: [{ key: "country", label: "Country" }], rows: [{ country: "US" }] },
          fallback_markdown: "| Country |\n|---|\n| US |",
        },
      ],
    };

    const first = await tools.present_response_blocks.execute(input, executeOptions);
    const second = await tools.present_response_blocks.execute(input, executeOptions);

    expect(first).toBe("Presentation delivered.");
    expect(second).toContain("has already been delivered");
    expect(broadcastEvent).toHaveBeenCalledTimes(1);
  });
});
