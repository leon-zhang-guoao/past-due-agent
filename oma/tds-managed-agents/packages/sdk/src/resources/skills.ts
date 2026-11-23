import type { SkillReferencesPage } from "../generated/skill-references.js";
import type { Client } from "../client.js";
import type { ResourceVisibility } from "../types.js";
import type { ResourceAccessMetadata } from "./access.js";

export interface CreateSkillInput {
  /** ZIP archive containing SKILL.md and supporting files. */
  file: Blob;
  filename?: string;
  display_title?: string;
  visibility?: ResourceVisibility;
}

export interface SkillFileInput {
  filename: string;
  content: string;
  encoding?: "utf8" | "base64";
}

export interface CreateSkillFromFilesInput {
  visibility?: ResourceVisibility;
  files: SkillFileInput[];
  display_title?: string;
  name?: string;
  description?: string;
}

export interface SkillFileEntry {
  filename: string;
  size_bytes: number;
  encoding: "utf8" | "base64";
}

export interface SkillVersion {
  version: string;
  files: SkillFileEntry[] | SkillFileInput[];
  created_at: string;
  governance?: SkillGovernance;
  metadata?: { name: string; display_title: string; description: string };
  provenance?: { repository: string; path: string; commit: string; license: string | null };
}

export interface GithubSkillPreview {
  repository: string;
  commit: string;
  license: string | null;
  candidates: string[];
  path?: string;
  metadata?: { name?: string; description?: string };
  files?: Array<{ filename: string; content: string; encoding: "utf8" | "base64"; size_bytes: number }>;
  governance?: SkillGovernance;
  compatibility?: string[];
}

export interface GithubSkillInstallInput {
  source: string;
  path: string;
  commit: string;
  checksum: string;
  visibility?: ResourceVisibility;
  display_title?: string;
}

export interface SkillGovernanceFinding {
  rule_id: string;
  severity: "critical" | "high" | "medium";
  file: string;
  line?: number;
  message: string;
  suggestion: string;
}

export interface SkillGovernance {
  status: "available" | "blocked";
  risk_tier: "BLOCK" | "T1" | "T2" | "T3";
  checksum: string;
  scanned_at: string;
  findings: SkillGovernanceFinding[];
  eval_suite?: {
    status: "generated";
    generated_at: string;
    test_cases: Array<{
      id: string;
      language: "zh-CN" | "en-US";
      query: string;
      expected: "trigger" | "no_trigger" | "ambiguous";
    }>;
  };
}

export interface SkillVersionSummary {
  version: string;
  file_count: number;
  created_at: string;
}

export interface SkillMetadata extends ResourceAccessMetadata {
  type?: "skill";
  id: string;
  display_title: string;
  name: string;
  description: string;
  source: "custom" | "anthropic";
  /** Catalog labels. Older deployments may omit this field. */
  tags?: string[];
  latest_version: string;
  /** Retired Skills remain available to existing pinned configurations. */
  retired?: boolean;
  created_at: string;
  updated_at?: string;
  governance?: SkillGovernance;
  created_by_type?: "user" | "api_key" | "service" | "system";
  created_by_id?: string;
  created_by?: { type: "user" | "api_key" | "service" | "system"; id: string; name?: string | null; email?: string | null };
}

export class SkillsResource {
  constructor(private readonly client: Client) {}

  async previewGithub(input: { source: string; path?: string }): Promise<GithubSkillPreview> {
    return this.client.request("POST", "/v1/skills/github/preview", { body: input });
  }

  async installGithub(input: GithubSkillInstallInput): Promise<SkillMetadata & { files: SkillFileInput[] }> {
    return this.client.request("POST", "/v1/skills/github/install", { body: input });
  }

  async createVersionFromGithub(skillId: string, input: Omit<GithubSkillInstallInput, "visibility" | "display_title">): Promise<SkillVersion> {
    return this.client.request("POST", `/v1/skills/${encodeURIComponent(skillId)}/github/version`, { body: input });
  }

  async create(input: CreateSkillInput): Promise<SkillMetadata> {
    const body = new FormData();
    if (input.filename === undefined) body.append("file", input.file);
    else body.append("file", input.file, input.filename);
    if (input.display_title !== undefined) body.append("display_title", input.display_title);
    if (input.visibility !== undefined) body.append("visibility", input.visibility);
    const response = await this.client.raw("POST", "/v1/skills/upload", { body });
    return response.json() as Promise<SkillMetadata>;
  }

  async createFromFiles(input: CreateSkillFromFilesInput): Promise<SkillMetadata & { files: SkillFileInput[] }> {
    return this.client.request("POST", "/v1/skills", { body: input });
  }

  async list(opts: { source?: "anthropic" | "custom" | "any" } = {}): Promise<{
    data: SkillMetadata[];
    has_more: boolean;
    next_page: string | null;
  }> {
    return this.client.request("GET", "/v1/skills", { query: opts });
  }

  async retrieve(skillId: string): Promise<SkillMetadata> {
    return this.client.request("GET", `/v1/skills/${skillId}`);
  }

  /** Replace a custom Skill's catalog labels. Pass an empty array to clear them. */
  async updateTags(skillId: string, tags: string[]): Promise<{ tags: string[] }> {
    return this.client.request("PATCH", `/v1/skills/${encodeURIComponent(skillId)}/tags`, { body: { tags } });
  }

  async listReferences(skillId: string, opts: { offset?: number } = {}): Promise<SkillReferencesPage> {
    return this.client.request("GET", `/v1/skills/${encodeURIComponent(skillId)}/references`, { query: opts });
  }

  async setRetired(skillId: string, retired: boolean): Promise<{ retired: boolean }> {
    return this.client.request("PUT", `/v1/skills/${encodeURIComponent(skillId)}/retirement`, { body: { retired } });
  }

  async delete(skillId: string): Promise<void> {
    await this.client.request("DELETE", `/v1/skills/${skillId}`);
  }

  async listVersions(skillId: string): Promise<{ data: SkillVersionSummary[] }> {
    return this.client.request("GET", `/v1/skills/${skillId}/versions`);
  }

  async retrieveVersion(skillId: string, version: string): Promise<SkillVersion> {
    return this.client.request("GET", `/v1/skills/${skillId}/versions/${version}`);
  }

  async createVersion(skillId: string, input: CreateSkillFromFilesInput): Promise<SkillVersion> {
    return this.client.request("POST", `/v1/skills/${skillId}/versions`, { body: input });
  }

  async createVersionFromZip(skillId: string, input: CreateSkillInput): Promise<SkillVersion> {
    const body = new FormData();
    if (input.filename === undefined) body.append("file", input.file);
    else body.append("file", input.file, input.filename);
    if (input.display_title !== undefined) body.append("display_title", input.display_title);
    const response = await this.client.raw("POST", `/v1/skills/${skillId}/versions/upload`, { body });
    return response.json() as Promise<SkillVersion>;
  }

  async downloadVersion(skillId: string, version: string): Promise<Response> {
    return this.client.raw("GET", `/v1/skills/${skillId}/versions/${version}/download`);
  }
}
