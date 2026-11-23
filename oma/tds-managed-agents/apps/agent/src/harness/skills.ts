export interface Skill {
  id: string;
  name: string;
  source?: "anthropic" | "custom";
  system_prompt_addition: string;
  tools?: Record<string, unknown>;
}

export interface RuntimeSkillSummary {
  skill_id: string;
  name: string;
  description?: string;
  version?: string;
  entrypoint_path?: string;
}

export interface SkillFile {
  filename: string;
  /** Raw bytes ready for writeFileBytes(). */
  bytes: Uint8Array;
}

export interface SkillFilesResult {
  skillId: string;
  skillName: string;
  files: SkillFile[];
}

import { skillFileR2Key, SkillBindingError } from "@open-managed-agents/shared";

/** Version metadata never follows the mutable Skill catalog entry. */
function versionMetadata(id: string, metadata: { name?: string; display_title?: string; description?: string } | undefined, body: string) {
  const frontmatter = body.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)?.[1] ?? "";
  const field = (key: string) => frontmatter.match(new RegExp(`^${key}:\\s*(.+)$`, "m"))?.[1]?.trim().replace(/^['"]|['"]$/g, "");
  const name = metadata?.name || field("name") || id;
  return { name, display_title: metadata?.display_title || name, description: metadata?.description ?? field("description") ?? "" };
}

/**
 * Stable, platform-provided document skills. These are deliberately compact
 * routing instructions rather than copies of Anthropic's private skill
 * assets. They work in every harness that consumes the shared skill registry.
 */
const BUILTIN_DOCUMENT_SKILLS: Skill[] = [
  {
    id: "builtin_pdf",
    name: "PDF Processing",
    source: "anthropic",
    system_prompt_addition: "For PDF work, use local PDF extraction utilities such as pdftotext or an available Python PDF library. Verify page/text coverage and report a precise limitation if the required utility is unavailable.",
  },
  {
    id: "builtin_docx",
    name: "Word Processing",
    source: "anthropic",
    system_prompt_addition: "For Word (.docx) work, use local document utilities or an available Python docx library. Extract headings, paragraphs and tables relevant to the task; report unsupported embedded content explicitly.",
  },
  {
    id: "builtin_xlsx",
    name: "Excel Processing",
    source: "anthropic",
    system_prompt_addition: "For Excel (.xlsx) work, use local spreadsheet utilities or an available Python workbook library. Identify sheets, ranges, formulas and data-quality limitations before drawing conclusions.",
  },
  {
    id: "builtin_pptx",
    name: "PowerPoint Processing",
    source: "anthropic",
    system_prompt_addition: "For PowerPoint (.pptx) work, use local presentation utilities or an available Python presentation library. Extract slide text, tables and speaker notes where available; name any unsupported visual content.",
  },
];

const skillRegistry = new Map<string, Skill>(BUILTIN_DOCUMENT_SKILLS.map((skill) => [skill.id, skill]));

export function safeSkillMountName(name: string): string {
  const safe = name.trim().replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^_+|_+$/g, "");
  return safe || "skill";
}

export function registerSkill(skill: Skill) {
  skillRegistry.set(skill.id, skill);
}

/**
 * Resolve built-in (anthropic pre-registered) skills from the in-memory registry.
 * Custom skills are NOT resolved here — use resolveCustomSkills() for those.
 * This function is intentionally kept synchronous for backward compatibility.
 */
export function resolveSkills(skillConfigs: Array<{ skill_id: string; version?: string }>): Skill[] {
  for (const cfg of skillConfigs) {
    if (skillRegistry.has(cfg.skill_id) && cfg.version && cfg.version !== "latest" && cfg.version !== "1") {
      throw new SkillBindingError(`Built-in Skill ${cfg.skill_id} version ${cfg.version} is unavailable`);
    }
  }
  return skillConfigs.map(s => skillRegistry.get(s.skill_id) ?? (s.version === "1" ? skillRegistry.get(`builtin_${s.skill_id}`) : undefined)).filter(Boolean) as Skill[];
}

function shouldResolveFromKv(skillConfig: { skill_id: string; type?: string; version?: string }): boolean {
  return !skillRegistry.has(skillConfig.skill_id) && !(skillConfig.type === "anthropic" && skillConfig.version === "1" && skillRegistry.has(`builtin_${skillConfig.skill_id}`));
}

/**
 * Resolve custom skills by fetching metadata from KV and producing a routing
 * summary for the system prompt. The full SKILL.md and supporting files are
 * materialized into the sandbox by the caller, where the model can read them
 * progressively through the normal file tools.
 *
 * KV key format: t:{tenant}:skill:{skill_id} -> { id, name, display_title, description, latest_version, ... }
 * Versioned manifest: t:{tenant}:skillver:{skill_id}:{version} -> { files: [{filename, ...}], ... }
 * SKILL.md bytes live in R2 at the skillFileR2Key path.
 */
export async function resolveCustomSkills(
  skillConfigs: Array<{ skill_id: string; type?: string; version?: string }>,
  kv: KVNamespace,
  filesBucket: R2Bucket | undefined,
  tenantId: string,
  opts?: {
    /**
     * Compatibility escape hatch for deployments that still expect full
     * SKILL.md content in the system prompt.
     */
    eagerPrompt?: boolean;
    /** Sandbox-visible root where getSkillFiles() results will be mounted. */
    mountRoot?: string;
  },
): Promise<Skill[]> {
  const customConfigs = skillConfigs.filter(shouldResolveFromKv);

  const skills: Skill[] = [];
  for (const cfg of customConfigs) {
    try {
      if (cfg.version && cfg.version !== "latest" && !filesBucket) throw new SkillBindingError("Skill file storage is unavailable");
      const raw = await kv.get(`t:${tenantId}:skill:${cfg.skill_id}`);
      if (!raw) throw new SkillBindingError(`Skill ${cfg.skill_id} is unavailable`);

      const meta = JSON.parse(raw) as {
        id: string;
        name?: string;
        display_title?: string;
        description?: string;
        latest_version?: string;
      };

      let name = meta.display_title || meta.name || cfg.skill_id;
      let description = meta.description || "";
      let mountName = meta.name || name;

      let body = "";
      const version = (cfg.version && cfg.version !== "latest") ? cfg.version : meta.latest_version;
      let hasSkillMd = false;
      if (filesBucket && version) {
        try {
          const verRaw = await kv.get(`t:${tenantId}:skillver:${cfg.skill_id}:${version}`);
          if (verRaw) {
            const verData = JSON.parse(verRaw) as {
              files?: Array<{ filename: string }>;
              metadata?: { name?: string; display_title?: string; description?: string };
            };
            hasSkillMd = verData.files?.some((f) => f.filename === "SKILL.md") ?? false;
            if (!hasSkillMd && cfg.version && cfg.version !== "latest") throw new SkillBindingError(`Skill ${cfg.skill_id} version ${version} has no SKILL.md`);
            if (hasSkillMd && (opts?.eagerPrompt || (cfg.version && cfg.version !== "latest"))) {
              const obj = await filesBucket.get(
                skillFileR2Key(tenantId, cfg.skill_id, version, "SKILL.md"),
              );
              if (!obj) throw new SkillBindingError(`Skill ${cfg.skill_id} version ${version} has no SKILL.md`);
              const content = await obj.text();
              if (cfg.version && cfg.version !== "latest") {
                const fixed = versionMetadata(cfg.skill_id, verData.metadata, content);
                name = fixed.display_title;
                description = fixed.description;
                mountName = fixed.name;
              }
              if (opts?.eagerPrompt) body = content;
            }
          } else {
            throw new SkillBindingError(`Skill ${cfg.skill_id} version ${version} is unavailable`);
          }
        } catch (err) {
          if (cfg.version && cfg.version !== "latest") throw err;
          // Fall through to metadata-only.
        }
      }

      const skillMountName = safeSkillMountName(mountName);
      const entrypointPath = opts?.mountRoot && hasSkillMd
        ? `${opts.mountRoot}/${skillMountName}/SKILL.md`
        : undefined;
      const addition = body
        ? `<skill name="${name}">\n${body}\n</skill>`
        : formatSkillRoutingSummary({
            skill_id: cfg.skill_id,
            name,
            description,
            version,
            entrypoint_path: entrypointPath,
          });

      skills.push({
        id: cfg.skill_id,
        name,
        source: "custom",
        system_prompt_addition: addition,
      });
    } catch (err) {
      if (cfg.version && cfg.version !== "latest") throw err;
      // Compatibility only for legacy, unpinned sessions.
    }
  }

  return skills;
}

function formatSkillRoutingSummary(summary: RuntimeSkillSummary): string {
  const lines = [
    `## Skill: ${summary.name}`,
    summary.description
      ? `Use when relevant: ${summary.description}`
      : "Use this skill when it is relevant to the user's task.",
  ];
  if (summary.entrypoint_path) {
    lines.push(`Before applying this skill, read its full instructions from ${summary.entrypoint_path} using the standard file tools.`);
  } else {
    lines.push("Before applying this skill, read its full SKILL.md instructions if they are available in the sandbox.");
  }
  if (summary.version) lines.push(`Version: ${summary.version}`);
  lines.push(`Skill id: ${summary.skill_id}`);
  return lines.join("\n");
}

/**
 * Fetch custom skill files from R2 for mounting into the sandbox.
 *
 * KV stores only the manifest (filename + size + encoding). Bytes live in
 * R2 at `t/{tenant}/skills/{id}/{ver}/{filename}` so binary assets (images,
 * fonts, model files) survive round-tripping. Caller writes bytes verbatim
 * via SandboxExecutor.writeFileBytes.
 */
export async function getSkillFiles(
  skillConfigs: Array<{ skill_id: string; type?: string; version?: string }>,
  kv: KVNamespace,
  filesBucket: R2Bucket | undefined,
  tenantId: string,
  opts?: {
    /**
     * When set, only these paths are fetched from the skill version manifest.
     * Omit for legacy all-file materialization.
     */
    includeFilenames?: string[];
  },
): Promise<SkillFilesResult[]> {
  const customConfigs = skillConfigs.filter(shouldResolveFromKv);
  if (!filesBucket) {
    if (customConfigs.some((cfg) => cfg.version && cfg.version !== "latest")) throw new SkillBindingError("Skill file storage is unavailable");
    return [];
  }

  const results: SkillFilesResult[] = [];
  for (const cfg of customConfigs) {
    try {
      const metaRaw = await kv.get(`t:${tenantId}:skill:${cfg.skill_id}`);
      if (!metaRaw) throw new SkillBindingError(`Skill ${cfg.skill_id} is unavailable`);

      const meta = JSON.parse(metaRaw) as {
        name?: string;
        latest_version?: string;
      };

      const version = (cfg.version && cfg.version !== "latest") ? cfg.version : meta.latest_version;
      if (!version) continue;

      const verRaw = await kv.get(`t:${tenantId}:skillver:${cfg.skill_id}:${version}`);
      if (!verRaw) throw new SkillBindingError(`Skill ${cfg.skill_id} version ${version} is unavailable`);

      const verData = JSON.parse(verRaw) as {
        files?: Array<{ filename: string; size_bytes?: number; encoding?: string }>;
        metadata?: { name?: string; display_title?: string; description?: string };
      };

      if (!verData.files?.length) throw new SkillBindingError(`Skill ${cfg.skill_id} version ${version} has no files`);

      const include = opts?.includeFilenames
        ? new Set(opts.includeFilenames.map((name) => name.replace(/\\/g, "/")))
        : null;
      const files: SkillFile[] = [];
      for (const entry of verData.files) {
        if (include && !include.has(entry.filename.replace(/\\/g, "/"))) continue;
        const obj = await filesBucket.get(
          skillFileR2Key(tenantId, cfg.skill_id, version, entry.filename),
        );
        if (!obj) throw new SkillBindingError(`Skill ${cfg.skill_id} version ${version} is missing ${entry.filename}`);
        const buf = await obj.arrayBuffer();
        files.push({ filename: entry.filename, bytes: new Uint8Array(buf) });
      }

      if (files.length > 0) {
        let skillBody = new TextDecoder().decode(files.find((file) => file.filename === "SKILL.md")?.bytes);
        if (!verData.metadata && cfg.version && cfg.version !== "latest" && !skillBody) {
          const entrypoint = await filesBucket.get(skillFileR2Key(tenantId, cfg.skill_id, version, "SKILL.md"));
          if (!entrypoint) throw new SkillBindingError(`Skill ${cfg.skill_id} version ${version} has no SKILL.md`);
          skillBody = await entrypoint.text();
        }
        results.push({
          skillId: cfg.skill_id,
          skillName: cfg.version && cfg.version !== "latest" ? versionMetadata(cfg.skill_id, verData.metadata, skillBody).name : meta.name || cfg.skill_id,
          files,
        });
      }
    } catch (err) {
      if (cfg.version && cfg.version !== "latest") throw err;
      // Compatibility only for legacy, unpinned sessions.
    }
  }

  return results;
}

// Platform document routing skills are defined above as revision 1.
// Imported bundles are managed by /v1/skills and immutable version manifests.
