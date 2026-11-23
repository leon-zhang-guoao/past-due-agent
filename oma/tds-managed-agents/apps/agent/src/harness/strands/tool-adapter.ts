import { isBase64Image } from "../shared/read-images";
import { FunctionTool, ImageBlock, type ImageFormat, type Tool } from "@strands-agents/sdk";
import { asSchema } from "ai";

type OmaTool = {
  description?: string;
  inputSchema?: unknown;
  execute?: (input: Record<string, unknown>, opts: Record<string, unknown>) => Promise<unknown>;
};

function normalizeToolReturnValue(output: unknown): string {
  if (typeof output === "string") return output;
  if (output == null) return "";
  if (typeof output === "object" && "type" in output) {
    const typed = output as { type?: string };
    if (typed.type === "text") return (output as { text?: string }).text ?? "";
  }
  if (Array.isArray(output) && output.every((item) => item && typeof item === "object" && "type" in item)) {
    return output
      .map((item) => {
        const typed = item as { type?: string; text?: string };
        return typed.type === "text" ? typed.text ?? "" : JSON.stringify(item);
      })
      .join("\n");
  }
  return typeof output === "string" ? output : JSON.stringify(output);
}

function toStrandsInputSchema(inputSchema: unknown): Record<string, unknown> | undefined {
  if (inputSchema === undefined) return undefined;
  return asSchema(inputSchema as never).jsonSchema as Record<string, unknown>;
}

export class OmaToolBackedStrandsTool extends FunctionTool {
  constructor(
    readonly toolName: string,
    private readonly omaTool: OmaTool,
    private readonly customTool = false,
  ) {
    if (!customTool && typeof omaTool.execute !== "function") {
      throw new Error(`Phase 1 Strands tool adaptation requires execute() for tool "${toolName}"`);
    }

    super({
      name: toolName,
      description: omaTool.description ?? `OMA tool ${toolName}`,
      inputSchema: toStrandsInputSchema(omaTool.inputSchema),
      callback: async (input, context) => {
        // Custom tools are declarations for a client/external system. The
        // Strands HITL intervention pauses them before this callback runs;
        // this defensive result only protects the adapter if a future
        // Strands version bypasses the intervention.
        if (this.customTool && typeof this.omaTool.execute !== "function") {
          return `Custom tool ${this.toolName} is awaiting an external result for call ${context.toolUse.toolUseId}.`;
        }
        const output = await this.omaTool.execute!(
          (input ?? {}) as Record<string, unknown>,
          {
            toolCallId: context.toolUse.toolUseId,
            messages: [],
            abortSignal: context.invocationState?.abortSignal,
          },
        );
        if (toolName === "read" && isBase64Image(output)) {
          // FunctionTool recognizes media instances at runtime, although its
          // callback type is currently declared as JSON-only.
          return new ImageBlock({
            format: output.source.media_type.slice("image/".length) as ImageFormat,
            source: { bytes: Uint8Array.from(atob(output.source.data), (byte) => byte.charCodeAt(0)) },
          }) as never;
        }
        return normalizeToolReturnValue(output);
      },
    });
  }
}

export class StrandsToolAdapter {
  static adaptAll(options: { tools: Record<string, unknown>; customToolNames?: ReadonlySet<string> }): Tool[] {
    const adapted: Tool[] = [];

    for (const [toolName, rawTool] of Object.entries(options.tools)) {
      const customTool = options.customToolNames?.has(toolName) === true;
      if (!customTool && typeof (rawTool as OmaTool).execute !== "function") {
        throw new Error(
          `Strands harness requires execute() for enabled tool "${toolName}".`,
        );
      }
      adapted.push(new OmaToolBackedStrandsTool(toolName, rawTool as OmaTool, customTool));
    }

    return adapted;
  }
}
