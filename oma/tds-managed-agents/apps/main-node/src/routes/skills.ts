import { Hono } from "hono";
import type { SkillReferencesPage } from "@open-managed-agents/api-types";
import type { KvStore } from "@open-managed-agents/kv-store";
import { listAll } from "@open-managed-agents/kv-store";
import type { BlobStore } from "@open-managed-agents/blob-store";
import { generateId, skillFileR2Key, skillRetirementKey } from "@open-managed-agents/shared";
import { unzipSync, zipSync } from "fflate";
import { assessSkillUpload, type SkillGovernance, type SkillSecretScanner } from "../skills/governance.js";
import { parseGithubSource, resolveGithubSkills, loadGithubSkill } from "../skills/github-import.js";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface SkillFileInput {
  filename: string;
  content: string;
  encoding?: "utf8" | "base64";
}

interface SkillFileEntry {
  filename: string;
  size_bytes: number;
  encoding: "utf8" | "base64";
}

interface SkillMeta {
  retired?: boolean;
  deleted_at?: string;
  type?: "skill";
  id: string;
  display_title: string;
  name: string;
  description: string;
  source: "custom" | "anthropic" | "builtin";
  latest_version: string;
  /** Immutable owner for Member own-resource authorization. */
  created_by_type?: "user" | "api_key" | "service" | "system";
  created_by_id?: string;
  created_at: string;
  updated_at?: string;
  governance?: SkillGovernance;
}

interface SkillCreator {
  type: "user" | "api_key" | "service" | "system";
  id: string;
  name?: string | null;
  email?: string | null;
}

type ApiSkill = Omit<SkillMeta, "source"> & {
  source: "custom" | "anthropic";
  tags: string[];
  created_by?: SkillCreator;
};

interface SkillVersion {
  deleted_at?: string;
  version: string;
  metadata?: { name: string; display_title: string; description: string };
  files: SkillFileEntry[];
  created_at: string;
  governance?: SkillGovernance;
  provenance?: { repository: string; path: string; commit: string; license: string | null };
}

// ---------------------------------------------------------------------------
// Built-in skills catalog
// ---------------------------------------------------------------------------

const BUILTIN_SKILLS: Array<SkillMeta & { tags: string[] }> = [
  {
    id: "builtin_xlsx",
    display_title: "Excel (.xlsx) Processing",
    name: "xlsx",
    tags: ["Analysis"],
    description:
      "Read, analyze, and transform Excel spreadsheets. Extracts sheets, rows, and cell data from .xlsx files.",
    source: "builtin",
    latest_version: "1",
    created_at: "2025-01-01T00:00:00Z",
  },
  {
    id: "builtin_pdf",
    display_title: "PDF Processing",
    name: "pdf",
    tags: ["Productivity"],
    description:
      "Read and extract text, tables, and metadata from PDF documents.",
    source: "builtin",
    latest_version: "1",
    created_at: "2025-01-01T00:00:00Z",
  },
  {
    id: "builtin_pptx",
    display_title: "PowerPoint (.pptx) Processing",
    name: "pptx",
    tags: ["Productivity"],
    description:
      "Read and extract text, slides, and metadata from PowerPoint presentations.",
    source: "builtin",
    latest_version: "1",
    created_at: "2025-01-01T00:00:00Z",
  },
  {
    id: "builtin_docx",
    display_title: "Word (.docx) Processing",
    name: "docx",
    tags: ["Writing"],
    description:
      "Read and extract text, tables, and metadata from Word documents.",
    source: "builtin",
    latest_version: "1",
    created_at: "2025-01-01T00:00:00Z",
  },
];

/**
 * The public catalog uses stable `builtin_*` IDs. Older Agent configuration
 * and the console's built-in skill picker use the short Anthropic skill names
 * (`pdf`, `xlsx`, ...), so keep those names as explicit aliases. Do not infer
 * public access from an arbitrary `builtin_` prefix.
 */
const BUILTIN_SKILL_ALIASES = new Map(
  BUILTIN_SKILLS.map((skill) => [skill.name, skill.id] as const),
);

export function canonicalBuiltinSkillId(id: string): string | null {
  if (BUILTIN_SKILLS.some((skill) => skill.id === id)) return id;
  return BUILTIN_SKILL_ALIASES.get(id) ?? null;
}

export function isBuiltinSkillId(id: string): boolean {
  return canonicalBuiltinSkillId(id) !== null;
}

// ---------------------------------------------------------------------------
// KV helpers
// ---------------------------------------------------------------------------

function kvKey(tenantId: string, ...parts: string[]): string {
  return `t:${tenantId}:${parts.join(":")}`;
}

function kvPrefix(tenantId: string, ...parts: string[]): string {
  return `t:${tenantId}:${parts.join(":")}:`;
}

// ---------------------------------------------------------------------------
// Normalization
// ---------------------------------------------------------------------------

async function toApiSkill(
  s: SkillMeta,
  resolveUser?: (userId: string) => Promise<{ name: string; email: string } | null>,
  tags: string[] = [],
): Promise<ApiSkill> {
  const source = s.source === "builtin" ? "anthropic" : s.source;
  let created_by: SkillCreator | undefined;

  if (s.source === "builtin") {
    created_by = { type: "system", id: "anthropic", name: "Anthropic" };
  } else if (s.created_by_type && s.created_by_id) {
    created_by = { type: s.created_by_type, id: s.created_by_id };
    if (s.created_by_type === "user" && resolveUser) {
      const user = await resolveUser(s.created_by_id).catch(() => null);
      if (user) {
        created_by.name = user.name;
        created_by.email = user.email;
      }
    }
  }

  return {
    type: "skill",
    ...s,
    source,
    tags,
    updated_at: s.updated_at ?? s.created_at,
    ...(created_by ? { created_by } : {}),
  };
}

// ---------------------------------------------------------------------------
// File helpers
// ---------------------------------------------------------------------------

const NAME_RE = /^[a-z0-9-]{1,64}$/;

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  const CHUNK = 8192;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode.apply(
      null,
      bytes.subarray(i, i + CHUNK) as unknown as number[],
    );
  }
  return btoa(bin);
}

function inputToBytes(file: SkillFileInput): Uint8Array {
  if (file.encoding === "base64") return base64ToBytes(file.content);
  return new TextEncoder().encode(file.content);
}

async function writeFilesToBlob(
  bucket: BlobStore,
  tenantId: string,
  skillId: string,
  version: string,
  files: SkillFileInput[],
): Promise<SkillFileEntry[]> {
  const manifest: SkillFileEntry[] = [];
  for (const f of files) {
    const bytes = inputToBytes(f);
    await bucket.put(skillFileR2Key(tenantId, skillId, version, f.filename), bytes);
    manifest.push({
      filename: f.filename,
      size_bytes: bytes.byteLength,
      encoding: f.encoding === "base64" ? "base64" : "utf8",
    });
  }
  return manifest;
}

async function readFilesFromBlob(
  bucket: BlobStore,
  tenantId: string,
  skillId: string,
  version: string,
  manifest: SkillFileEntry[],
): Promise<Array<{ filename: string; content: string; encoding: "utf8" | "base64" }>> {
  const out: Array<{ filename: string; content: string; encoding: "utf8" | "base64" }> = [];
  for (const entry of manifest) {
    const obj = await bucket.get(skillFileR2Key(tenantId, skillId, version, entry.filename));
    if (!obj) continue;
    const bytes = await obj.bytes();
    const content =
      entry.encoding === "base64"
        ? bytesToBase64(bytes)
        : new TextDecoder("utf-8").decode(bytes);
    out.push({ filename: entry.filename, content, encoding: entry.encoding });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Frontmatter extraction
// ---------------------------------------------------------------------------

function parseFrontmatter(
  content: string,
): { name?: string; description?: string } {
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!match) return {};
  const block = match[1];
  const result: Record<string, string> = {};
  for (const line of block.split(/\r?\n/)) {
    const kv = line.match(/^\s*([\w-]+)\s*:\s*(.+?)\s*$/);
    if (kv) {
      result[kv[1]] = kv[2].replace(/^["']|["']$/g, "");
    }
  }
  return { name: result.name, description: result.description };
}

function extractFromFiles(
  files: SkillFileInput[],
): { name?: string; description?: string } {
  const skillMd = files.find(
    (f) => f.filename.toLowerCase() === "skill.md" && (f.encoding ?? "utf8") === "utf8",
  );
  if (!skillMd) return {};
  return parseFrontmatter(skillMd.content);
}

function validateFiles(files: SkillFileInput[]): string | null {
  for (const f of files) {
    if (!f.filename || typeof f.content !== "string") {
      return "each file must have a filename and content string";
    }
    if (f.encoding && f.encoding !== "utf8" && f.encoding !== "base64") {
      return `unsupported encoding: ${f.encoding}`;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Zip handling — accept a packaged skill folder and convert to the same
// SkillFileInput[] shape the JSON endpoint already consumes. Strips the
// common top-level directory (Anthropic-style `my-skill/SKILL.md`),
// filters platform junk, and classifies each file as utf8 vs base64 by
// strict TextDecoder.
// ---------------------------------------------------------------------------

const IGNORED_BASENAMES = new Set([".DS_Store", "Thumbs.db"]);
const IGNORED_PREFIXES = ["__MACOSX/", ".git/", ".idea/", ".vscode/"];

function zipEntryIgnored(path: string): boolean {
  if (IGNORED_PREFIXES.some((p) => path.startsWith(p) || path.includes(`/${p}`))) return true;
  const base = path.split("/").pop() || "";
  if (IGNORED_BASENAMES.has(base)) return true;
  if (base.startsWith("._")) return true;
  return false;
}

function commonRootPrefix(paths: string[]): string {
  if (paths.length === 0) return "";
  const firstSlash = paths[0].indexOf("/");
  if (firstSlash < 0) return "";
  const candidate = paths[0].slice(0, firstSlash + 1);
  return paths.every((p) => p.startsWith(candidate)) ? candidate : "";
}

function formatBytesHuman(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function tryDecodeUtf8(bytes: Uint8Array): string | null {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes);
  } catch {
    return null;
  }
}

interface ParsedSkillZip {
  files: SkillFileInput[];
  name?: string;
  description?: string;
}

/** Caps applied during unzip to defend against zip-bombs. */
const ZIP_MAX_TOTAL_UNCOMPRESSED = 100 * 1024 * 1024;
const ZIP_MAX_FILE_UNCOMPRESSED = 25 * 1024 * 1024;
const ZIP_MAX_FILE_COUNT = 500;

class ZipLimitError extends Error {}

function parseSkillZipBytes(bytes: Uint8Array): ParsedSkillZip {
  let entries: Record<string, Uint8Array>;
  try {
    let totalUncompressed = 0;
    let count = 0;
    entries = unzipSync(bytes, {
      filter: (file) => {
        if (file.name.endsWith("/") || zipEntryIgnored(file.name)) return false;
        count++;
        if (count > ZIP_MAX_FILE_COUNT) {
          throw new ZipLimitError(
            `Zip has too many files (>${ZIP_MAX_FILE_COUNT}); refusing to process`,
          );
        }
        if (file.originalSize > ZIP_MAX_FILE_UNCOMPRESSED) {
          throw new ZipLimitError(
            `File "${file.name}" is ${formatBytesHuman(file.originalSize)} uncompressed; per-file limit is ${formatBytesHuman(ZIP_MAX_FILE_UNCOMPRESSED)}`,
          );
        }
        totalUncompressed += file.originalSize;
        if (totalUncompressed > ZIP_MAX_TOTAL_UNCOMPRESSED) {
          throw new ZipLimitError(
            `Zip uncompressed size exceeds ${formatBytesHuman(ZIP_MAX_TOTAL_UNCOMPRESSED)} (zip-bomb defense)`,
          );
        }
        return true;
      },
    });
  } catch (err) {
    if (err instanceof ZipLimitError) throw err;
    throw new Error(
      `Could not read zip: ${err instanceof Error ? err.message : "unknown error"}`,
    );
  }

  const usable = Object.entries(entries);
  if (usable.length === 0) {
    throw new Error("Zip is empty (after filtering metadata files)");
  }

  const prefix = commonRootPrefix(usable.map(([p]) => p));
  const stripped = usable.map(([path, data]) => ({
    path: prefix ? path.slice(prefix.length) : path,
    bytes: data,
  }));

  const skillMd = stripped.find((e) => e.path.toLowerCase() === "skill.md");
  if (!skillMd) {
    throw new Error(
      "Zip must contain SKILL.md at the root (or a single top-level folder containing it)",
    );
  }
  const skillMdText = tryDecodeUtf8(skillMd.bytes);
  if (skillMdText === null) {
    throw new Error("SKILL.md must be UTF-8 text");
  }

  const files: SkillFileInput[] = [];
  for (const entry of stripped) {
    if (!entry.path) continue;
    const decoded =
      entry.path === skillMd.path
        ? skillMdText
        : tryDecodeUtf8(entry.bytes);
    if (decoded !== null) {
      files.push({ filename: entry.path, content: decoded, encoding: "utf8" });
    } else {
      files.push({
        filename: entry.path,
        content: bytesToBase64(entry.bytes),
        encoding: "base64",
      });
    }
  }

  const { name, description } = parseFrontmatter(skillMdText);
  return { files, name, description };
}

// ---------------------------------------------------------------------------
// Shared persistence
// ---------------------------------------------------------------------------

interface PersistArgs {
  files: SkillFileInput[];
  display_title?: string;
  name?: string;
  description?: string;
  /** Server-supplied creator; never accepted from an API request body. */
  createdBy?: { type: "user" | "api_key" | "service" | "system"; id: string };
  provenance?: { repository: string; path: string; commit: string; license: string | null };
}

async function persistNewSkill(
  kv: KvStore,
  bucket: BlobStore,
  tenantId: string,
  args: PersistArgs,
  secretScanner?: SkillSecretScanner,
): Promise<
  | { ok: true; skill: SkillMeta; files: Array<{ filename: string; content: string; encoding: "utf8" | "base64" }>; status: 201 }
  | { ok: false; status: number; error: string; governance?: SkillGovernance }
> {
  if (!args.files || args.files.length === 0) {
    return { ok: false, status: 400, error: "files array is required and must not be empty" };
  }
  const validateErr = validateFiles(args.files);
  if (validateErr) return { ok: false, status: 400, error: validateErr };

  const governance = await assessSkillUpload(args.files, undefined, secretScanner);
  if (governance.status === "blocked") {
    const mandatoryCount = governance.findings.filter((finding) => finding.severity === "critical").length;
    return {
      ok: false,
      status: 422,
      error: `Skill upload blocked by ${mandatoryCount} BLOCK finding(s). BLOCK findings must be fixed before upload; T1 and T2 findings are advisory only.`,
      governance,
    };
  }

  const extracted = extractFromFiles(args.files);
  const name = args.name || extracted.name;
  const description = args.description || extracted.description || "";
  const displayTitle = args.display_title || name || "";

  if (!name) {
    return {
      ok: false,
      status: 400,
      error: "name is required (provide it explicitly or via SKILL.md frontmatter)",
    };
  }
  if (!NAME_RE.test(name)) {
    return {
      ok: false,
      status: 400,
      error: "name must be lowercase letters, numbers, and hyphens only (max 64 chars)",
    };
  }

  const now = new Date().toISOString();
  const id = `skill_${generateId()}`;
  const versionId = `${Date.now()}-${generateId()}`;

  const manifest = await writeFilesToBlob(bucket, tenantId, id, versionId, args.files);
  const skill: SkillMeta = {
    id,
    display_title: displayTitle,
    name,
    description,
    source: "custom",
    latest_version: versionId,
    created_by_type: args.createdBy?.type ?? "system",
    created_by_id: args.createdBy?.id ?? "legacy",
    created_at: now,
    governance,
  };
  const version: SkillVersion = { version: versionId, files: manifest, metadata: { name: skill.name, display_title: skill.display_title, description: skill.description }, created_at: now, governance, ...(args.provenance ? { provenance: args.provenance } : {}) };

  await Promise.all([
    kv.put(kvKey(tenantId, "skill", id), JSON.stringify(skill)),
    kv.put(kvKey(tenantId, "skillver", id, versionId), JSON.stringify(version)),
  ]);

  const filesOut = await readFilesFromBlob(bucket, tenantId, id, versionId, manifest);
  return { ok: true, status: 201, skill, files: filesOut };
}

async function persistNewVersion(
  kv: KvStore,
  bucket: BlobStore,
  tenantId: string,
  skillId: string,
  args: PersistArgs,
  secretScanner?: SkillSecretScanner,
): Promise<
  | { ok: true; version: SkillVersion; status: 201 }
  | { ok: false; status: number; error: string; governance?: SkillGovernance }
> {
  const raw = await kv.get(kvKey(tenantId, "skill", skillId));
  if (!raw || (JSON.parse(raw) as SkillMeta).deleted_at) return { ok: false, status: 404, error: "Skill not found" };
  const skill: SkillMeta = JSON.parse(raw);
  if (skill.source !== "custom") {
    return { ok: false, status: 403, error: "Cannot create versions for built-in skills" };
  }

  if (!args.files || args.files.length === 0) {
    return { ok: false, status: 400, error: "files array is required and must not be empty" };
  }
  const validateErr = validateFiles(args.files);
  if (validateErr) return { ok: false, status: 400, error: validateErr };

  const governance = await assessSkillUpload(args.files, undefined, secretScanner);
  if (governance.status === "blocked") {
    const mandatoryCount = governance.findings.filter((finding) => finding.severity === "critical").length;
    return {
      ok: false,
      status: 422,
      error: `Skill upload blocked by ${mandatoryCount} BLOCK finding(s). BLOCK findings must be fixed before upload; T1 and T2 findings are advisory only.`,
      governance,
    };
  }

  const now = new Date().toISOString();
  const versionId = `${Date.now()}-${generateId()}`;

  const manifest = await writeFilesToBlob(bucket, tenantId, skillId, versionId, args.files);
  const version: SkillVersion = { version: versionId, files: manifest, metadata: { name: skill.name, display_title: skill.display_title, description: skill.description }, created_at: now, governance, ...(args.provenance ? { provenance: args.provenance } : {}) };

  skill.latest_version = versionId;
  skill.updated_at = now;
  skill.governance = governance;
  if (args.display_title !== undefined) skill.display_title = args.display_title;
  if (args.description !== undefined) skill.description = args.description;

  // Refresh from frontmatter if caller didn't override
  const extracted = extractFromFiles(args.files);
  if (!args.display_title && extracted.name) skill.display_title = extracted.name;
  if (!args.description && extracted.description) skill.description = extracted.description;

  version.metadata = { name: skill.name, display_title: skill.display_title, description: skill.description };

  await Promise.all([
    kv.put(kvKey(tenantId, "skill", skillId), JSON.stringify(skill)),
    kv.put(kvKey(tenantId, "skillver", skillId, versionId), JSON.stringify(version)),
  ]);

  return { ok: true, status: 201, version };
}

// ---------------------------------------------------------------------------
// Route builder
// ---------------------------------------------------------------------------

type Vars = { tenant_id: string; user_id?: string; auth_actor?: { type: "user" | "api_key"; id: string } };

function authorizationError(action: "skill.create" | "skill.update" | "skill.delete") {
  const messages = {
    "skill.create": "You do not have permission to create skills in this workspace.",
    "skill.update": "Only the creator or a workspace Operator, Admin, or Owner can update this skill.",
    "skill.delete": "Only the creator or a workspace Admin or Owner can delete this skill.",
  } as const;
  return {
    error: {
      code: "resource_not_owned",
      message: messages[action],
      resource_type: "skill",
      action: action.slice("skill.".length),
    },
  };
}

export function buildSkillsRoutes(deps: {
  kv: KvStore;
  filesBlob: BlobStore;
  githubToken?: string;
  /** Resolves the current display identity without duplicating it in Skill metadata. */
  resolveUser?: (userId: string) => Promise<{ name: string; email: string } | null>;
  authorizeSkill?: (input: {
    tenantId: string;
    actor?: { type: "user" | "api_key"; id: string };
    action: "skill.create" | "skill.update" | "skill.delete";
    createdBy?: { type: string; id: string };
  }) => Promise<boolean>;
  hasReferences?: (tenantId: string, skillId: string) => Promise<boolean>;
  listReferences?: (input: {
    tenantId: string;
    actor?: { type: "user" | "api_key"; id: string };
    skillId: string;
    offset: number;
  }) => Promise<SkillReferencesPage>;
  secretScanner?: SkillSecretScanner;
}) {
  const app = new Hono<{ Variables: Vars }>();
  const { kv, filesBlob, listReferences } = deps;
  const withRetirement = async (tenantId: string, skill: SkillMeta): Promise<SkillMeta> => ({
    ...skill,
    retired: !!await kv.get(skillRetirementKey(tenantId, skill.id)),
  });
  const githubFetcher: typeof fetch = (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (!deps.githubToken || new URL(url).hostname !== "api.github.com") {
      return fetch(input, init);
    }
    const headers = new Headers(input instanceof Request ? input.headers : undefined);
    new Headers(init?.headers).forEach((value, key) => headers.set(key, value));
    headers.set("authorization", `Bearer ${deps.githubToken}`);
    return fetch(input, { ...init, headers });
  };

  const readTags = async (tenantId: string, id: string): Promise<string[]> => {
    const value = await kv.get(kvKey(tenantId, "skilltags", id));
    return value === null ? [] : JSON.parse(value);
  };

  app.post("/github/preview", async (c) => {
    const tenantId = c.get("tenant_id");
    if (deps.authorizeSkill && !(await deps.authorizeSkill({ tenantId, actor: c.get("auth_actor"), action: "skill.create" }))) return c.json(authorizationError("skill.create"), 403);
    const body = await c.req.json<{ source?: unknown; path?: unknown }>().catch(() => null);
    try {
      const source = parseGithubSource(body?.source);
      const resolved = await resolveGithubSkills(source, githubFetcher);
      const path = body?.path === undefined && resolved.candidates.length === 1 ? resolved.candidates[0] : body?.path;
      if (path === undefined) return c.json({ repository: `${source.owner}/${source.repo}`, commit: resolved.commit, license: resolved.license, candidates: resolved.candidates });
      if (typeof path !== "string") return c.json({ error: "Select a discovered Skill." }, 400);
      const files = await loadGithubSkill(resolved, path, githubFetcher);
      const governance = await assessSkillUpload(files, undefined, deps.secretScanner);
      const metadata = extractFromFiles(files);
      const skillText = files.find((file) => file.filename === "SKILL.md")?.content ?? "";
      const compatibility = [
        ...(files.some((file) => /\.(py|sh|js|ts|mjs|cjs|ps1)$/i.test(file.filename)) ? ["This Skill contains scripts; the Agent needs a compatible execution environment and tools."] : []),
        ...(/\b(?:Task\s+call|subagent_type|subagents?)\b/i.test(skillText) ? ["The Skill refers to subagents; OMA does not automatically configure them."] : []),
        ...(/\$ARGUMENTS|(?:^|\s)\/[\w-]+/m.test(skillText) ? ["Platform-specific commands and arguments may need adaptation."] : []),
        ...(resolved.tree.some((entry) => /(?:^|\/)(?:\.claude-plugin|\.codex-plugin|commands|agents|hooks)\//.test(entry.path)) ? ["Plugin commands, hooks and agents are not automatically installed."] : []),
      ];
      return c.json({ repository: `${source.owner}/${source.repo}`, commit: resolved.commit, license: resolved.license, candidates: resolved.candidates, path, metadata, files: files.map(({ filename, content, encoding }) => ({ filename, content, encoding, size_bytes: encoding === "base64" ? Buffer.from(content, "base64").length : Buffer.byteLength(content) })), governance, compatibility });
    } catch (error) {
      return c.json({ error: error instanceof Error ? error.message : "GitHub preview failed." }, 400);
    }
  });

  app.post("/github/install", async (c) => {
    const tenantId = c.get("tenant_id");
    if (deps.authorizeSkill && !(await deps.authorizeSkill({ tenantId, actor: c.get("auth_actor"), action: "skill.create" }))) return c.json(authorizationError("skill.create"), 403);
    const body = await c.req.json<{ source?: unknown; path?: unknown; commit?: unknown; checksum?: unknown; display_title?: string }>().catch(() => null);
    try {
      const source = parseGithubSource(body?.source);
      if (typeof body?.commit !== "string" || !/^[a-f0-9]{40}$/.test(body.commit) || typeof body.path !== "string" || typeof body.checksum !== "string") return c.json({ error: "A reviewed commit, Skill path and checksum are required." }, 400);
      const current = await resolveGithubSkills(source, githubFetcher);
      if (current.commit !== body.commit) return c.json({ error: "The source changed since review. Review again." }, 409);
      const resolved = await resolveGithubSkills({ ...source, ref: body.commit }, githubFetcher);
      if (resolved.commit !== body.commit) return c.json({ error: "The reviewed commit could not be verified. Review again." }, 409);
      const files = await loadGithubSkill(resolved, body.path, githubFetcher);
      const governance = await assessSkillUpload(files, undefined, deps.secretScanner);
      if (governance.checksum !== body.checksum) return c.json({ error: "The reviewed files changed. Review again." }, 409);
      if (governance.status === "blocked") return c.json({ error: "Skill is blocked by security checks.", governance }, 422);
      const result = await persistNewSkill(kv, filesBlob, tenantId, {
        files,
        display_title: typeof body.display_title === "string" ? body.display_title : undefined,
        createdBy: c.get("auth_actor") ?? (c.get("user_id") ? { type: "user", id: c.get("user_id")! } : { type: "system", id: "legacy" }),
        provenance: { repository: `${source.owner}/${source.repo}`, path: body.path, commit: resolved.commit, license: resolved.license },
      }, deps.secretScanner);
      if (!result.ok) return c.json({ error: result.error, ...(result.governance ? { governance: result.governance } : {}) }, result.status as 400 | 422);
      return c.json({ ...(await toApiSkill(result.skill, deps.resolveUser)), files: result.files }, 201);
    } catch (error) {
      return c.json({ error: error instanceof Error ? error.message : "GitHub installation failed." }, 400);
    }
  });

  // -------------------------------------------------------------------------
  // POST /v1/skills — create a custom skill (JSON body)
  // -------------------------------------------------------------------------
  app.post("/", async (c) => {
    const tenantId = c.get("tenant_id");
    const body = await c.req.json<PersistArgs>();
    if (deps.authorizeSkill && !(await deps.authorizeSkill({ tenantId, actor: c.get("auth_actor"), action: "skill.create" }))) return c.json(authorizationError("skill.create"), 403);
    const result = await persistNewSkill(kv, filesBlob, tenantId, {
      ...body,
      provenance: undefined,
      createdBy: c.get("auth_actor") ?? (c.get("user_id")
        ? { type: "user", id: c.get("user_id")! } : { type: "system", id: "legacy" }),
    }, deps.secretScanner);
    if (!result.ok) return c.json({ error: result.error, ...(result.governance ? { governance: result.governance } : {}) }, result.status as 400 | 422);
    return c.json({ ...(await toApiSkill(result.skill, deps.resolveUser)), files: result.files }, 201);
  });

  // -------------------------------------------------------------------------
  // POST /v1/skills/upload — create from zip (multipart/form-data)
  // -------------------------------------------------------------------------
  app.post("/upload", async (c) => {
    const tenantId = c.get("tenant_id");
    if (deps.authorizeSkill && !(await deps.authorizeSkill({ tenantId, actor: c.get("auth_actor"), action: "skill.create" }))) return c.json(authorizationError("skill.create"), 403);

    const contentType = c.req.header("content-type") || "";
    if (!contentType.includes("multipart/form-data")) {
      return c.json({ error: "expected multipart/form-data" }, 400);
    }

    let formData: FormData;
    try {
      formData = await c.req.formData();
    } catch (err) {
      return c.json(
        { error: `Invalid multipart body: ${err instanceof Error ? err.message : "unknown"}` },
        400,
      );
    }
    const file = formData.get("file") as File | null;
    if (!file || typeof (file as { arrayBuffer?: unknown }).arrayBuffer !== "function") {
      return c.json({ error: "file field is required (the skill .zip)" }, 400);
    }

    const bytes = new Uint8Array(await file.arrayBuffer());
    let parsed: ParsedSkillZip;
    try {
      parsed = parseSkillZipBytes(bytes);
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : "Failed to read zip" },
        400,
      );
    }

    const displayTitle =
      typeof formData.get("display_title") === "string"
        ? (formData.get("display_title") as string)
        : undefined;

    const result = await persistNewSkill(kv, filesBlob, tenantId, {
      files: parsed.files,
      name: parsed.name,
      description: parsed.description,
      display_title: displayTitle,
      createdBy: c.get("auth_actor") ?? (c.get("user_id")
        ? { type: "user", id: c.get("user_id")! } : { type: "system", id: "legacy" }),
    }, deps.secretScanner);
    if (!result.ok) return c.json({ error: result.error, ...(result.governance ? { governance: result.governance } : {}) }, result.status as 400 | 422);
    return c.json({ ...(await toApiSkill(result.skill, deps.resolveUser)), files: result.files }, 201);
  });

  // -------------------------------------------------------------------------
  // GET /v1/skills — list skills (custom + builtin)
  // -------------------------------------------------------------------------
  app.get("/", async (c) => {
    const sourceRaw = c.req.query("source");
    let source: "anthropic" | "custom" | "any" | undefined;
    if (sourceRaw !== undefined) {
      if (sourceRaw === "anthropic" || sourceRaw === "custom" || sourceRaw === "any") {
        source = sourceRaw;
      } else {
        return c.json(
          {
            error: {
              type: "invalid_request_error",
              code: "invalid_source",
              message: `Invalid source '${sourceRaw}'; expected one of anthropic|custom|any.`,
            },
          },
          400,
        );
      }
    }

    const onlyBuiltin = source === "anthropic";
    let customs: SkillMeta[] = [];
    if (!onlyBuiltin) {
      const tenantId = c.get("tenant_id");
      const keys = await listAll(kv, kvPrefix(tenantId, "skill"));
      customs = (
        await Promise.all(
          keys.map(async (k) => {
            const data = await kv.get(k.name);
            if (!data) return null;
            try {
              const skill = JSON.parse(data) as SkillMeta;
            return skill.deleted_at ? null : skill;
            } catch {
              return null;
            }
          }),
        )
      ).filter((s): s is SkillMeta => s !== null);
    }

    const builtins = source === "custom" ? [] : BUILTIN_SKILLS;
    return c.json({
      data: await Promise.all(
        [
          ...builtins.map((skill) => toApiSkill(skill, deps.resolveUser, skill.tags)),
          ...customs.map(async (skill) => toApiSkill(await withRetirement(c.get("tenant_id"), skill), deps.resolveUser, await readTags(c.get("tenant_id"), skill.id))),
        ],
      ),
      has_more: false,
      next_page: null,
    });
  });

  // -------------------------------------------------------------------------
  // GET /v1/skills/:id — get single skill
  // -------------------------------------------------------------------------
  app.get("/:id", async (c) => {
    const id = c.req.param("id");
    const builtinId = canonicalBuiltinSkillId(id);
    const builtin = builtinId ? BUILTIN_SKILLS.find((s) => s.id === builtinId) : undefined;
    if (builtin) return c.json(await toApiSkill(builtin, deps.resolveUser, builtin.tags));

    const tenantId = c.get("tenant_id");
    const data = await kv.get(kvKey(tenantId, "skill", id));
    if (!data || (JSON.parse(data) as SkillMeta).deleted_at) return c.json({ error: "Skill not found" }, 404);
    return c.json(await toApiSkill(await withRetirement(tenantId, JSON.parse(data) as SkillMeta), deps.resolveUser, await readTags(tenantId, id)));
  });

  app.patch("/:id/tags", async (c) => {
    const id = c.req.param("id");
    if (isBuiltinSkillId(id)) return c.json({ error: "Built-in Skill tags are read-only." }, 403);
    const tenantId = c.get("tenant_id");
    const raw = await kv.get(kvKey(tenantId, "skill", id));
    const skill: SkillMeta | null = raw === null ? null : JSON.parse(raw);
    if (!skill || skill.deleted_at) return c.json({ error: "Skill not found" }, 404);
    const canUpdate = !deps.authorizeSkill || await deps.authorizeSkill({
      tenantId,
      actor: c.get("auth_actor"),
      action: "skill.update",
      createdBy: { type: skill.created_by_type ?? "system", id: skill.created_by_id ?? "legacy" },
    });
    if (!canUpdate) return c.json(authorizationError("skill.update"), 403);

    const body = await c.req.json<{ tags?: unknown }>().catch(() => null);
    // Only this field is writable here. The access middleware handles visibility separately.
    if (!body || Object.keys(body).length !== 1 || !Array.isArray(body.tags) || body.tags.length > 10) {
      return c.json({ error: "Provide a tags array with at most 10 entries." }, 400);
    }
    const tags = new Map<string, string>();
    for (const entry of body.tags) {
      const tag = typeof entry === "string" ? entry.trim() : "";
      if (!tag || tag.length > 32 || /[\u0000-\u001f\u007f]/u.test(tag)) {
        return c.json({ error: "Each tag must be a single line of 1 to 32 characters." }, 400);
      }
      const key = tag.toLowerCase();
      if (!tags.has(key)) tags.set(key, tag);
    }
    const normalized = [...tags.values()];
    await kv.put(kvKey(tenantId, "skilltags", id), JSON.stringify(normalized));
    return c.json({ tags: normalized });
  });

  // -------------------------------------------------------------------------
  // GET /v1/skills/:id/versions — list all versions (manifests only)
  // -------------------------------------------------------------------------
  app.get("/:id/versions", async (c) => {
    const id = c.req.param("id");
    const builtinId = canonicalBuiltinSkillId(id);
    const builtin = builtinId ? BUILTIN_SKILLS.find((skill) => skill.id === builtinId) : undefined;
    if (builtin) return c.json({ data: [{ version: "1", created_at: builtin.created_at, file_count: 0 }] });
    const tenantId = c.get("tenant_id");
    const skillData = await kv.get(kvKey(tenantId, "skill", id));
    if (!skillData || (JSON.parse(skillData) as SkillMeta).deleted_at) return c.json({ error: "Skill not found" }, 404);

    const keys = await listAll(kv, kvPrefix(tenantId, "skillver", id));
    const versions = (
      await Promise.all(
        keys.map(async (key) => {
          const data = await kv.get(key.name);
          if (!data) return null;
          try {
            const version = JSON.parse(data) as SkillVersion;
            if (version.deleted_at) return null;
            return {
              version: version.version,
              file_count: version.files.length,
              created_at: version.created_at,
            };
          } catch {
            return null;
          }
        }),
      )
    ).filter((version): version is {
      version: string;
      file_count: number;
      created_at: string;
    } => version !== null);

    versions.sort((a, b) => {
      const aTime = Number.parseInt(a.version, 10);
      const bTime = Number.parseInt(b.version, 10);
      return Number.isFinite(bTime) && Number.isFinite(aTime)
        ? bTime - aTime
        : b.created_at.localeCompare(a.created_at);
    });

    return c.json({ data: versions });
  });

  // -------------------------------------------------------------------------
  // GET /v1/skills/:id/versions/:version — get a version with file contents
  // -------------------------------------------------------------------------
  app.get("/:id/versions/:version", async (c) => {
    const id = c.req.param("id");
    const versionId = c.req.param("version");
    const tenantId = c.get("tenant_id");
    const skillData = await kv.get(kvKey(tenantId, "skill", id));
    if (!skillData || (JSON.parse(skillData) as SkillMeta).deleted_at) return c.json({ error: "Skill not found" }, 404);
    const data = await kv.get(kvKey(tenantId, "skillver", id, versionId));
    if (!data || (JSON.parse(data) as SkillVersion).deleted_at) return c.json({ error: "Version not found" }, 404);

    const version = JSON.parse(data) as SkillVersion;
    const files = await readFilesFromBlob(
      filesBlob,
      tenantId,
      id,
      versionId,
      version.files,
    );
    return c.json({ ...version, files });
  });

  // -------------------------------------------------------------------------
  // GET /v1/skills/:id/versions/:version/download — export one version as ZIP
  // -------------------------------------------------------------------------
  app.get("/:id/versions/:version/download", async (c) => {
    const id = c.req.param("id");
    const versionId = c.req.param("version");
    const tenantId = c.get("tenant_id");
    const [skillData, versionData] = await Promise.all([
      kv.get(kvKey(tenantId, "skill", id)),
      kv.get(kvKey(tenantId, "skillver", id, versionId)),
    ]);
    if (!skillData || (JSON.parse(skillData) as SkillMeta).deleted_at) return c.json({ error: "Skill not found" }, 404);
    if (!versionData || (JSON.parse(versionData) as SkillVersion).deleted_at) return c.json({ error: "Version not found" }, 404);

    const skill = JSON.parse(skillData) as SkillMeta;
    const version = JSON.parse(versionData) as SkillVersion;
    const archiveFiles: Record<string, Uint8Array> = {};
    for (const file of version.files) {
      const blob = await filesBlob.get(
        skillFileR2Key(tenantId, id, versionId, file.filename),
      );
      if (!blob) {
        return c.json({ error: `Version file unavailable: ${file.filename}` }, 409);
      }
      archiveFiles[file.filename] = await blob.bytes();
    }

    const safeName = (skill.name || id).replace(/[^A-Za-z0-9._-]+/g, "-");
    const archive = zipSync(archiveFiles, { level: 6 });
    return new Response(archive, {
      headers: {
        "content-type": "application/zip",
        "content-disposition": `attachment; filename="${safeName}-v${versionId}.zip"`,
      },
    });
  });

  if (listReferences) app.get("/:id/references", async (c) => {
    const skillId = c.req.param("id");
    const tenantId = c.get("tenant_id");
    const data = await kv.get(kvKey(tenantId, "skill", skillId));
    if (!data || (JSON.parse(data) as SkillMeta).deleted_at) return c.json({ error: "Skill not found" }, 404);
    const rawOffset = c.req.query("offset") ?? "0";
    const offset = Number(rawOffset);
    if (!/^\d+$/.test(rawOffset) || !Number.isSafeInteger(offset) || offset > Number.MAX_SAFE_INTEGER - 50) {
      return c.json({ error: "offset must be a non-negative safe integer" }, 400);
    }
    c.header("Cache-Control", "private, no-store");
    return c.json(await listReferences({ tenantId, actor: c.get("auth_actor"), skillId, offset }));
  });

  app.put("/:id/retirement", async (c) => {
    const id = c.req.param("id");
    if (isBuiltinSkillId(id)) return c.json({ error: "Cannot retire built-in skills" }, 403);
    const tenantId = c.get("tenant_id");
    const raw = await kv.get(kvKey(tenantId, "skill", id));
    if (!raw) return c.json({ error: "Skill not found" }, 404);
    const skill = JSON.parse(raw) as SkillMeta;
    if (skill.deleted_at) return c.json({ error: "Skill not found" }, 404);
    if (deps.authorizeSkill && !await deps.authorizeSkill({
      tenantId, actor: c.get("auth_actor"), action: "skill.update",
      createdBy: { type: skill.created_by_type ?? "system", id: skill.created_by_id ?? "legacy" },
    })) return c.json(authorizationError("skill.update"), 403);
    const body = await c.req.json<{ retired?: unknown }>().catch(() => null);
    if (typeof body?.retired !== "boolean") return c.json({ error: "retired must be a boolean" }, 400);

    const key = skillRetirementKey(tenantId, id);
    if (body.retired) await kv.put(key, "retired");
    else await kv.delete(key);
    return c.json({ retired: body.retired });
  });

  // -------------------------------------------------------------------------
  // DELETE /v1/skills/:id — hide an unpinned skill, retaining execution content
  // -------------------------------------------------------------------------
  app.delete("/:id", async (c) => {
    const id = c.req.param("id");
    if (id.startsWith("builtin_")) {
      return c.json({ error: "Cannot delete built-in skills" }, 403);
    }

    const tenantId = c.get("tenant_id");
    const data = await kv.get(kvKey(tenantId, "skill", id));
    if (!data || (JSON.parse(data) as SkillMeta).deleted_at) return c.json({ error: "Skill not found" }, 404);
    const existing = JSON.parse(data) as SkillMeta;
    const canDelete = !deps.authorizeSkill || await deps.authorizeSkill({
      tenantId,
      actor: c.get("auth_actor"),
      action: "skill.delete",
      createdBy: { type: existing.created_by_type ?? "system", id: existing.created_by_id ?? "legacy" },
    });
    if (!canDelete) return c.json(authorizationError("skill.delete"), 403);

    const hasReferences = deps.hasReferences
      ? await deps.hasReferences(tenantId, id)
      : (await listAll(kv, `t:${tenantId}:skillpin:${id}:`)).length > 0;
    if (hasReferences) return c.json({
      error: "Skill is retained for pinned Agent or Session configurations",
      code: "skill_retained",
    }, 409);
    // Retention markers and immutable execution content remain available,
    // including when an overlapping publication already validated a binding.
    await kv.put(kvKey(tenantId, "skill", id), JSON.stringify({ ...existing, deleted_at: new Date().toISOString() }));

    return c.json({ type: "skill_deleted", id });
  });

  // -------------------------------------------------------------------------
  // POST /v1/skills/:id/versions — create new version (JSON body)
  // -------------------------------------------------------------------------
  app.post("/:id/github/version", async (c) => {
    const tenantId = c.get("tenant_id");
    const id = c.req.param("id");
    const rawSkill = await kv.get(kvKey(tenantId, "skill", id));
    if (!rawSkill) return c.json({ error: "Skill not found" }, 404);
    const existing = JSON.parse(rawSkill) as SkillMeta;
    const canUpdate = !deps.authorizeSkill || await deps.authorizeSkill({ tenantId, actor: c.get("auth_actor"), action: "skill.update", createdBy: { type: existing.created_by_type ?? "system", id: existing.created_by_id ?? "legacy" } });
    if (!canUpdate) return c.json(authorizationError("skill.update"), 403);
    const body = await c.req.json<{ source?: unknown; path?: unknown; commit?: unknown; checksum?: unknown }>().catch(() => null);
    try {
      const source = parseGithubSource(body?.source);
      if (typeof body?.commit !== "string" || !/^[a-f0-9]{40}$/.test(body.commit) || typeof body.path !== "string" || typeof body.checksum !== "string") return c.json({ error: "A reviewed commit, Skill path and checksum are required." }, 400);
      const current = await resolveGithubSkills(source, githubFetcher);
      if (current.commit !== body.commit) return c.json({ error: "The source changed since review. Review again." }, 409);
      const resolved = await resolveGithubSkills({ ...source, ref: body.commit }, githubFetcher);
      if (resolved.commit !== body.commit) return c.json({ error: "The reviewed commit could not be verified. Review again." }, 409);
      const files = await loadGithubSkill(resolved, body.path, githubFetcher);
      const governance = await assessSkillUpload(files, undefined, deps.secretScanner);
      if (governance.checksum !== body.checksum) return c.json({ error: "The reviewed files changed. Review again." }, 409);
      if (governance.status === "blocked") return c.json({ error: "Skill is blocked by security checks.", governance }, 422);
      const result = await persistNewVersion(kv, filesBlob, tenantId, id, { files, provenance: { repository: `${source.owner}/${source.repo}`, path: body.path, commit: resolved.commit, license: resolved.license } }, deps.secretScanner);
      if (!result.ok) return c.json({ error: result.error, ...(result.governance ? { governance: result.governance } : {}) }, result.status as 400 | 403 | 404 | 422);
      return c.json(result.version, 201);
    } catch (error) {
      return c.json({ error: error instanceof Error ? error.message : "GitHub version import failed." }, 400);
    }
  });

  app.post("/:id/versions", async (c) => {
    const tenantId = c.get("tenant_id");
    const id = c.req.param("id");
    const rawSkill = await kv.get(kvKey(tenantId, "skill", id));
    if (!rawSkill) return c.json({ error: "Skill not found" }, 404);
    const existing = JSON.parse(rawSkill) as SkillMeta;
    const canUpdate = !deps.authorizeSkill || await deps.authorizeSkill({
      tenantId,
      actor: c.get("auth_actor"),
      action: "skill.update",
      createdBy: { type: existing.created_by_type ?? "system", id: existing.created_by_id ?? "legacy" },
    });
    if (!canUpdate) return c.json(authorizationError("skill.update"), 403);
    const body = await c.req.json<PersistArgs>();
    const result = await persistNewVersion(kv, filesBlob, tenantId, id, { ...body, provenance: undefined }, deps.secretScanner);
    if (!result.ok) return c.json({ error: result.error, ...(result.governance ? { governance: result.governance } : {}) }, result.status as 400 | 422);
    return c.json(result.version, 201);
  });

  // -------------------------------------------------------------------------
  // POST /v1/skills/:id/versions/upload — new version from zip
  // -------------------------------------------------------------------------
  app.post("/:id/versions/upload", async (c) => {
    const tenantId = c.get("tenant_id");
    const id = c.req.param("id");
    const rawSkill = await kv.get(kvKey(tenantId, "skill", id));
    if (!rawSkill) return c.json({ error: "Skill not found" }, 404);
    const existing = JSON.parse(rawSkill) as SkillMeta;
    const canUpdate = !deps.authorizeSkill || await deps.authorizeSkill({
      tenantId,
      actor: c.get("auth_actor"),
      action: "skill.update",
      createdBy: { type: existing.created_by_type ?? "system", id: existing.created_by_id ?? "legacy" },
    });
    if (!canUpdate) return c.json(authorizationError("skill.update"), 403);

    const contentType = c.req.header("content-type") || "";
    if (!contentType.includes("multipart/form-data")) {
      return c.json({ error: "expected multipart/form-data" }, 400);
    }

    let formData: FormData;
    try {
      formData = await c.req.formData();
    } catch (err) {
      return c.json(
        { error: `Invalid multipart body: ${err instanceof Error ? err.message : "unknown"}` },
        400,
      );
    }
    const file = formData.get("file") as File | null;
    if (!file || typeof (file as { arrayBuffer?: unknown }).arrayBuffer !== "function") {
      return c.json({ error: "file field is required (the skill .zip)" }, 400);
    }

    const bytes = new Uint8Array(await file.arrayBuffer());
    let parsed: ParsedSkillZip;
    try {
      parsed = parseSkillZipBytes(bytes);
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : "Failed to read zip" },
        400,
      );
    }

    const displayTitle =
      typeof formData.get("display_title") === "string"
        ? (formData.get("display_title") as string)
        : undefined;

    const result = await persistNewVersion(kv, filesBlob, tenantId, id, {
      files: parsed.files,
      display_title: displayTitle,
      description: parsed.description,
    }, deps.secretScanner);
    if (!result.ok) return c.json({ error: result.error, ...(result.governance ? { governance: result.governance } : {}) }, result.status as 400 | 422);
    return c.json(result.version, 201);
  });

  return app;
}
