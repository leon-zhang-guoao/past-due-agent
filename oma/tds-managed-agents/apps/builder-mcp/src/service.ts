import {
  createPackageDraft,
  revisePackageDraft,
  validatePackage,
  type AgentPackageDraft,
  type AgentPackagePublication,
  type AgentPackageInput,
  type CreatePackageDraftOptions,
  type PackageValidationResult,
} from "@open-managed-agents/agent-packages";

export interface BuilderSkillFileInput {
  filename: string;
  content: string;
  encoding?: "utf8" | "base64";
}

export interface CreateBuilderSkillInput {
  files: BuilderSkillFileInput[];
  visibility?: "workspace" | "private";
  display_title?: string;
  name?: string;
  description?: string;
}

export type CreateBuilderSkillResult =
  | { ok: true; skill: unknown }
  | { ok: false; status: number; error: string; governance?: unknown };

export interface ListBuilderSkillsInput {
  source?: "all" | "builtin" | "custom";
}

export interface BuilderPackageStore {
  create(input: AgentPackageInput): Promise<AgentPackageDraft>;
  update(packageId: string, input: AgentPackageInput): Promise<AgentPackageDraft | undefined>;
  get(packageId: string): Promise<AgentPackageDraft | undefined>;
  validate(packageId: string): Promise<PackageValidationResult | undefined>;
  publish(packageId: string): Promise<AgentPackagePublication | undefined>;
  createSkill(input: CreateBuilderSkillInput): Promise<CreateBuilderSkillResult>;
  listModels(limit: number, offset: number): Promise<unknown>;
  listHarnesses(): Promise<unknown>;
  listSkills(input?: ListBuilderSkillsInput): Promise<unknown>;
}

/** Process-local MVP store. A production adapter will call OMA's public API. */
export class InMemoryBuilderPackageStore implements BuilderPackageStore {
  readonly #byId = new Map<string, AgentPackageDraft>();

  constructor(private readonly options: CreatePackageDraftOptions = {}) {}

  async create(input: AgentPackageInput): Promise<AgentPackageDraft> {
    const draft = createPackageDraft(input, this.options);
    this.#byId.set(draft.id, draft);
    return draft;
  }

  async get(packageId: string): Promise<AgentPackageDraft | undefined> {
    return this.#byId.get(packageId);
  }

  async update(packageId: string, input: AgentPackageInput): Promise<AgentPackageDraft | undefined> {
    const current = await this.get(packageId);
    if (!current) return undefined;
    const draft = revisePackageDraft(current, input);
    this.#byId.set(packageId, draft);
    return draft;
  }

  async validate(packageId: string): Promise<PackageValidationResult | undefined> {
    const draft = await this.get(packageId);
    return draft ? validatePackage(draft) : undefined;
  }

  async publish(_packageId: string): Promise<AgentPackagePublication | undefined> {
    return undefined;
  }

  async createSkill(_input: CreateBuilderSkillInput): Promise<CreateBuilderSkillResult> {
    return {
      ok: false,
      status: 501,
      error: "Skill creation requires OMA's public Skills API.",
    };
  }

  async listModels(): Promise<unknown> {
    return { data: [], has_more: false };
  }

  async listHarnesses(): Promise<unknown> {
    return { data: [] };
  }

  async listSkills(_input: ListBuilderSkillsInput = {}): Promise<unknown> {
    return { data: [], has_more: false, next_page: null };
  }
}

/** Production adapter: Builder MCP only crosses OMA's authenticated HTTP API. */
export class OmaApiBuilderPackageStore implements BuilderPackageStore {
  constructor(private readonly baseUrl: URL, private readonly apiKey: string, private readonly fetcher: typeof fetch = fetch) {}

  async create(input: AgentPackageInput): Promise<AgentPackageDraft> {
    return this.request("POST", "/v1/agent-packages", input);
  }

  async get(packageId: string): Promise<AgentPackageDraft | undefined> {
    try { return await this.request("GET", `/v1/agent-packages/${encodeURIComponent(packageId)}`); }
    catch (error) { if (error instanceof OmaApiError && error.status === 404) return undefined; throw error; }
  }

  async update(packageId: string, input: AgentPackageInput): Promise<AgentPackageDraft | undefined> {
    try { return await this.request("PUT", `/v1/agent-packages/${encodeURIComponent(packageId)}`, input); }
    catch (error) { if (error instanceof OmaApiError && error.status === 404) return undefined; throw error; }
  }

  async validate(packageId: string): Promise<PackageValidationResult | undefined> {
    try {
      // OMA's JSON route requires a valid JSON body even though validation has
      // no request fields.
      return await this.request<PackageValidationResult>("POST", `/v1/agent-packages/${encodeURIComponent(packageId)}/validate`, {});
    }
    catch (error) { if (error instanceof OmaApiError && error.status === 404) return undefined; throw error; }
  }

  async publish(packageId: string): Promise<AgentPackagePublication | undefined> {
    try {
      return await this.request<AgentPackagePublication>("POST", `/v1/agent-packages/${encodeURIComponent(packageId)}/publish`, {});
    } catch (error) {
      if (error instanceof OmaApiError && error.status === 404) return undefined;
      throw error;
    }
  }

  async createSkill(input: CreateBuilderSkillInput): Promise<CreateBuilderSkillResult> {
    if (input.visibility === "private") {
      return {
        ok: false,
        status: 422,
        error: "private visibility requires an MCP client identity.",
      };
    }
    const request = { ...input, visibility: input.visibility ?? "workspace" as const };
    const response = await this.fetcher(new URL("/v1/skills", this.baseUrl), {
      method: "POST",
      headers: { "x-api-key": this.apiKey, "content-type": "application/json" },
      body: JSON.stringify(request),
    });
    const rawBody = await response.text();
    const body = parseOmaResponse(rawBody);

    if (response.ok) return { ok: true, skill: body };

    const record = asRecord(body);
    return {
      ok: false,
      status: response.status,
      error: typeof record?.error === "string" ? record.error : `OMA Skills API returned HTTP ${response.status}.`,
      ...(record?.governance === undefined ? {} : { governance: record.governance }),
    };
  }

  async listModels(limit: number, offset: number): Promise<unknown> {
    const page = await this.request<{
      data: Array<{ id: string; model_id: string; provider: string; is_default: boolean }>;
      has_more: boolean;
    }>("GET", `/v1/model_cards?limit=${limit}&offset=${offset}`);
    return {
      data: page.data.map(({ id, model_id, provider, is_default }) => ({
        model_card_id: id, model_id, provider, is_default,
      })),
      has_more: page.has_more,
    };
  }

  async listHarnesses(): Promise<unknown> {
    return this.request("GET", "/v1/harnesses");
  }

  async listSkills(input: ListBuilderSkillsInput = {}): Promise<unknown> {
    const source = input.source === "builtin" ? "anthropic" : input.source === "custom" ? "custom" : "any";
    return filterSharedMcpSkills(await this.request("GET", `/v1/skills?source=${source}`));
  }

  private async request<T = AgentPackageDraft>(method: string, path: string, body?: unknown): Promise<T> {
    const response = await this.fetcher(new URL(path, this.baseUrl), {
      method,
      headers: { "x-api-key": this.apiKey, ...(body ? { "content-type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (!response.ok) throw new OmaApiError(response.status, await response.text());
    return await response.json() as T;
  }
}

function parseOmaResponse(rawBody: string): unknown {
  if (!rawBody) return {};
  try {
    return JSON.parse(rawBody);
  } catch {
    return { error: rawBody };
  }
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

/** A shared Builder MCP deployment has no MCP Host identity for private Skills. */
function filterSharedMcpSkills(value: unknown): unknown {
  const response = asRecord(value);
  if (!response || !Array.isArray(response.data)) return value;
  return {
    ...response,
    data: response.data.filter((skill) => {
      const record = asRecord(skill);
      return record?.source === "anthropic" || (record?.visibility === "workspace" && record.retired !== true);
    }),
  };
}

export class OmaApiError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

export function validatePackageForStorage(input: AgentPackageInput): PackageValidationResult {
  return validatePackage(input);
}
