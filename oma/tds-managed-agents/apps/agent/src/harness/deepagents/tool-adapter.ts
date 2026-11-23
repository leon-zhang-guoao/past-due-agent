import type { SandboxExecutor } from "@open-managed-agents/sandbox";
import { isBase64Image } from "../shared/read-images";
import { tool as createLangChainTool } from "langchain";

// DeepAgents owns these tools through its filesystem backend. Every other
// executable OMA tool is registered as a LangChain supplemental tool, which
// keeps MCP, browser/web, scheduling, skill materialization, and platform
// delegation available without adding a harness-specific whitelist.
const BACKEND_TOOLS = new Set(["bash", "read", "write", "edit", "glob", "grep"]);

const DEEPAGENTS_TO_OMA_TOOL_NAMES: Record<string, string> = {
  execute: "bash",
  read_file: "read",
  write_file: "write",
  edit_file: "edit",
  glob: "glob",
  grep: "grep",
  ls: "bash",
};

const OMA_TO_DEEPAGENTS_TOOL_NAMES: Record<string, string> = {
  bash: "execute",
  read: "read_file",
  write: "write_file",
  edit: "edit_file",
  glob: "glob",
  grep: "grep",
};

type OmaTool = {
  description?: string;
  inputSchema?: unknown;
  execute?: (input: Record<string, unknown>, opts: Record<string, unknown>) => Promise<unknown>;
};

type FileInfo = {
  path: string;
  is_dir?: boolean;
  size?: number;
  modified_at?: string;
};

type OmaDeepAgentsBackendOptions = {
  tools: Record<string, unknown>;
  abortSignal?: AbortSignal;
  contextSandbox?: SandboxExecutor;
};

type DeepAgentsToolAdapterOptions = OmaDeepAgentsBackendOptions;

function isSupplementalTool(toolName: string): boolean {
  return !BACKEND_TOOLS.has(toolName);
}

function getTool(tools: Record<string, unknown>, toolName: string): OmaTool | undefined {
  const tool = tools[toolName] as OmaTool | undefined;
  return typeof tool?.execute === "function" ? tool : undefined;
}

function missingToolError(toolName: string): string {
  return `OMA tool "${toolName}" is not enabled for this agent.`;
}

function normalizeToolReturnValue(output: unknown): string {
  if (typeof output === "string") return output;
  if (output == null) return "";
  if (typeof output === "object" && "type" in output) {
    const typed = output as { type?: string; text?: string; value?: unknown };
    if (typed.type === "text") return typed.text ?? String(typed.value ?? "");
    if (typed.type === "json") return JSON.stringify(typed.value);
  }
  if (Array.isArray(output) && output.every((item) => item && typeof item === "object" && "type" in item)) {
    return output
      .map((item) => {
        const typed = item as { type?: string; text?: string };
        return typed.type === "text" ? typed.text ?? "" : JSON.stringify(item);
      })
      .join("\n");
  }
  return JSON.stringify(output);
}

function toLangChainToolSchema(inputSchema: unknown): unknown {
  if (
    inputSchema
    && typeof inputSchema === "object"
    && "jsonSchema" in inputSchema
  ) {
    return (inputSchema as { jsonSchema: unknown }).jsonSchema;
  }
  return inputSchema;
}

async function callOmaTool(
  options: OmaDeepAgentsBackendOptions,
  toolName: string,
  input: Record<string, unknown>,
): Promise<string> {
  const tool = getTool(options.tools, toolName);
  if (!tool) return missingToolError(toolName);
  const output = await tool.execute!(input, {
    messages: [],
    abortSignal: options.abortSignal,
  });
  return normalizeToolReturnValue(output);
}

export function isDeepAgentsContextPath(path: unknown): path is string {
  return typeof path === "string" && /^\/conversation_history\/[a-zA-Z0-9_-]+(?:\.md)?$/.test(path);
}

export function deepAgentsContextSandboxPath(sandbox: SandboxExecutor, path: unknown): string | undefined {
  if (!isDeepAgentsContextPath(path)) return;
  const root = (sandbox.getHomeDir?.() ?? "/workspace").replace(/\/$/, "");
  return `${root}/.deepagents${path}`;
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

function parseExecResult(raw: string): { output: string; exitCode: number | null } {
  const match = raw.match(/^exit=(-?\d+)\n([\s\S]*)$/);
  if (!match) return { output: raw, exitCode: null };
  return { exitCode: Number.parseInt(match[1]!, 10), output: match[2] ?? "" };
}

function parseFileList(raw: string): FileInfo[] {
  return raw
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("Found ") && !line.startsWith("No files "))
    .map((path) => ({ path }));
}

function parseGrepMatches(raw: string): Array<{ path: string; line: number; text: string }> {
  return raw
    .split("\n")
    .map((line) => {
      const match = line.match(/^(.+?):(\d+):(.*)$/);
      if (!match) return undefined;
      return {
        path: match[1]!,
        line: Number.parseInt(match[2]!, 10),
        text: match[3] ?? "",
      };
    })
    .filter((match): match is { path: string; line: number; text: string } => Boolean(match));
}

export function toOmaToolName(toolName: string): string {
  return DEEPAGENTS_TO_OMA_TOOL_NAMES[toolName] ?? toolName;
}

export function toDeepAgentsToolName(toolName: string): string {
  return OMA_TO_DEEPAGENTS_TOOL_NAMES[toolName] ?? toolName;
}

export class OmaDeepAgentsBackend {
  readonly id = "oma-deepagents-backend";

  constructor(private readonly options: OmaDeepAgentsBackendOptions) {}

  async execute(command: string): Promise<{ output: string; exitCode: number | null; truncated: boolean }> {
    const raw = await callOmaTool(this.options, "bash", { command });
    const parsed = parseExecResult(raw);
    return { ...parsed, truncated: false };
  }

  async ls(path = "/"): Promise<{ error?: string; files?: FileInfo[] }> {
    const tool = getTool(this.options.tools, "bash");
    if (!tool) return { error: missingToolError("bash") };

    const command =
      `find ${shellQuote(path)} -maxdepth 1 -mindepth 1 ` +
      `-printf '%p\\t%y\\t%s\\n' 2>/dev/null | sort`;
    const raw = await callOmaTool(this.options, "bash", { command });
    const parsed = parseExecResult(raw);
    if (parsed.exitCode !== 0 && parsed.exitCode !== null) return { error: parsed.output.trim() || `exit=${parsed.exitCode}` };

    return {
      files: parsed.output
        .split("\n")
        .filter(Boolean)
        .map((line) => {
          const [filePath, kind, size] = line.split("\t");
          return {
            path: filePath ?? "",
            is_dir: kind === "d",
            size: size ? Number.parseInt(size, 10) : undefined,
          };
        })
        .filter((info) => info.path),
    };
  }

  async downloadFiles(paths: string[]) {
    return Promise.all(paths.map(async (path) => {
      const stored = this.options.contextSandbox && deepAgentsContextSandboxPath(this.options.contextSandbox, path);
      if (!stored || !this.options.contextSandbox) return { path, error: "file_not_found" };
      try {
        const content = await this.options.contextSandbox.readFile(stored);
        return { path, content: new TextEncoder().encode(content) };
      } catch {
        return { path, error: "file_not_found" };
      }
    }));
  }

  async uploadFiles(files: Array<[string, Uint8Array]>) {
    return Promise.all(files.map(async ([path, content]) => {
      const result = await this.write(path, new TextDecoder().decode(content));
      return { path, error: result.error };
    }));
  }

  async read(filePath: string, offset?: number, limit?: number): Promise<{ error?: string; content?: string; mimeType?: string }> {
    const stored = this.options.contextSandbox && deepAgentsContextSandboxPath(this.options.contextSandbox, filePath);
    if (stored) {
      try {
        const text = await this.options.contextSandbox!.readFile(stored);
        // Virtual lines are addressable pages, including for wide lines.
        const pages = text.match(/[\s\S]{1,512}/gu) ?? [];
        const start = offset ?? 0;
        const count = Math.min(limit ?? 2, 2);
        return { content: pages.slice(start, start + count).join("\n"), mimeType: "text/plain" };
      } catch {
        return { error: "The DeepAgents history is unavailable in this Session workspace." };
      }
    }
    const tool = getTool(this.options.tools, "read");
    if (!tool) return { error: missingToolError("read") };
    const output = await tool.execute!({
      file_path: filePath,
      offset: offset === undefined ? undefined : offset + 1,
      limit,
    }, { messages: [], abortSignal: this.options.abortSignal });
    if (isBase64Image(output)) return { content: output.source.data, mimeType: output.source.media_type };
    const text = normalizeToolReturnValue(output);
    if (text.startsWith("Error")) return { error: text };
    return { content: text, mimeType: "text/plain" };
  }

  async readRaw(filePath: string): Promise<{ error?: string; data?: { content: string; mimeType: string; created_at: string; modified_at: string } }> {
    const result = await this.read(filePath);
    if (result.error) return { error: result.error };
    const now = new Date().toISOString();
    return {
      data: {
        content: result.content ?? "",
        mimeType: result.mimeType ?? "text/plain",
        created_at: now,
        modified_at: now,
      },
    };
  }

  async write(filePath: string, content: string): Promise<{ error?: string; path?: string; filesUpdate?: null }> {
    const stored = this.options.contextSandbox && deepAgentsContextSandboxPath(this.options.contextSandbox, filePath);
    if (stored) {
      try {
        await this.options.contextSandbox!.writeFile(stored, content);
        return { path: filePath, filesUpdate: null };
      } catch {
        return { error: "Could not write the DeepAgents history to the Session workspace." };
      }
    }
    const raw = await callOmaTool(this.options, "write", { file_path: filePath, content });
    if (raw.startsWith("Error")) return { error: raw };
    return { path: filePath, filesUpdate: null };
  }

  async edit(
    filePath: string,
    oldString: string,
    newString: string,
    replaceAll?: boolean,
  ): Promise<{ error?: string; path?: string; occurrences?: number; filesUpdate?: null }> {
    const raw = await callOmaTool(this.options, "edit", {
      file_path: filePath,
      old_string: oldString,
      new_string: newString,
      replace_all: replaceAll,
    });
    if (raw.startsWith("Error")) return { error: raw };
    return { path: filePath, occurrences: replaceAll ? undefined : 1, filesUpdate: null };
  }

  async glob(pattern: string, path?: string): Promise<{ error?: string; files?: FileInfo[] }> {
    const raw = await callOmaTool(this.options, "glob", { pattern, path });
    if (raw.startsWith("Error")) return { error: raw };
    return { files: parseFileList(raw) };
  }

  async grep(pattern: string, path?: string | null, glob?: string | null): Promise<{ error?: string; matches?: Array<{ path: string; line: number; text: string }> }> {
    const raw = await callOmaTool(this.options, "grep", {
      pattern,
      path: path ?? undefined,
      glob: glob ?? undefined,
      output_mode: "content",
      "-n": true,
    });
    if (raw.startsWith("Error")) return { error: raw };
    return { matches: parseGrepMatches(raw) };
  }
}

export class DeepAgentsToolAdapter {
  static validatePhase1Tools(options: { tools: Record<string, unknown> }): void {
    for (const [toolName, rawTool] of Object.entries(options.tools)) {
      if (typeof (rawTool as OmaTool).execute !== "function") {
        const role = isSupplementalTool(toolName) ? "supplemental tool" : "backend tool";
        throw new Error(`DeepAgents harness requires execute() for ${role} "${toolName}".`);
      }
    }
  }

  static createBackend(options: OmaDeepAgentsBackendOptions): OmaDeepAgentsBackend {
    this.validatePhase1Tools({ tools: options.tools });
    return new OmaDeepAgentsBackend(options);
  }

  static createSupplementalTools(options: DeepAgentsToolAdapterOptions) {
    return Object.entries(options.tools)
      .filter(([toolName]) => isSupplementalTool(toolName))
      .map(([toolName, rawTool]) => {
        const omaTool = rawTool as OmaTool;
        return createLangChainTool(
          async (input: Record<string, unknown>) =>
            normalizeToolReturnValue(await omaTool.execute!(input, {
              messages: [],
              abortSignal: options.abortSignal,
            })),
          {
            name: toolName,
            description: omaTool.description ?? toolName,
            schema: toLangChainToolSchema(omaTool.inputSchema) as never,
          },
        );
      });
  }
}
