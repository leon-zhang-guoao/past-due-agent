import { skillFileR2Key } from "./file-storage";

/** A storage-independent catalog used when publishing Agent configurations. */
export interface SkillBindingCatalog {
  get(key: string): Promise<string | null>;
  put?(key: string, value: string): Promise<void>;
  hasFile?(key: string): Promise<boolean>;
}

export interface SkillBinding {
  skill_id: string;
  type: string;
  version?: string;
}

export const BUILTIN_DOCUMENT_SKILL_VERSION = "1";
export const BUILTIN_DOCUMENT_SKILL_IDS = new Set([
  "pdf", "docx", "xlsx", "pptx", "builtin_pdf", "builtin_docx", "builtin_xlsx", "builtin_pptx",
]);

export class SkillBindingError extends Error {
  readonly code = "invalid_skill_binding";
  constructor(message: string) {
    super(message);
    this.name = "SkillBindingError";
  }
}

export function hasFloatingSkillBindings(skills: readonly SkillBinding[] = []): boolean {
  return skills.some((skill) => !skill.version || skill.version === "latest");
}

export function skillRetirementKey(tenantId: string, skillId: string): string {
  return `t:${tenantId}:skillretired:${skillId}`;
}

/** Convert legacy input defaults once, at Agent publication, never per turn. */
export async function normalizeSkillBindings(
  skills: readonly SkillBinding[],
  tenantId: string,
  catalog: SkillBindingCatalog,
  // Publication supplies the current bindings (empty for creation).
  // Session snapshot validation continues to allow published bindings.
  existingBindings?: readonly SkillBinding[],
  { allowDeletedPinned = false }: { allowDeletedPinned?: boolean } = {},
): Promise<SkillBinding[]> {
  return Promise.all(skills.map(async (skill) => {
    const raw = await catalog.get(`t:${tenantId}:skill:${skill.skill_id}`);
    if (!raw && skill.type === "anthropic" && BUILTIN_DOCUMENT_SKILL_IDS.has(skill.skill_id)) {
      const version = !skill.version || skill.version === "latest" ? BUILTIN_DOCUMENT_SKILL_VERSION : skill.version;
      if (version !== BUILTIN_DOCUMENT_SKILL_VERSION) throw new SkillBindingError(`Built-in Skill ${skill.skill_id} version ${version} is unavailable`);
      return { ...skill, skill_id: skill.skill_id.startsWith("builtin_") ? skill.skill_id : `builtin_${skill.skill_id}`, version };
    }
    if (!raw) throw new SkillBindingError(`Skill ${skill.skill_id} is unavailable`);
    const meta = JSON.parse(raw) as { latest_version?: string; deleted_at?: string };
    const pinnedVersion = skill.version && skill.version !== "latest" ? skill.version : undefined;
    // Published snapshots remain executable if publication overlapped a catalog deletion.
    if (meta.deleted_at && (!allowDeletedPinned || !pinnedVersion)) {
      throw new SkillBindingError(`Skill ${skill.skill_id} is unavailable`);
    }
    const version = pinnedVersion ?? meta.latest_version;
    if (!version || version === "latest") {
      throw new SkillBindingError(`Skill ${skill.skill_id} has no concrete version`);
    }
    if (existingBindings && await catalog.get(skillRetirementKey(tenantId, skill.skill_id))
      && !existingBindings.some((existing) =>
        existing.skill_id === skill.skill_id && existing.type === skill.type && existing.version === version)) {
      throw new SkillBindingError(`Skill ${skill.skill_id} is retired and cannot be newly bound. Select another Skill or restore it.`);
    }
    const manifest = await catalog.get(`t:${tenantId}:skillver:${skill.skill_id}:${version}`);
    if (!manifest) throw new SkillBindingError(`Skill ${skill.skill_id} version ${version} is unavailable`);
    const data = JSON.parse(manifest) as { deleted_at?: string; files?: Array<{ filename: string }> };
    if (data.deleted_at) {
      throw new SkillBindingError(`Skill ${skill.skill_id} version ${version} is unavailable`);
    }
    if (!data.files?.some((file) => file.filename === "SKILL.md")) {
      throw new SkillBindingError(`Skill ${skill.skill_id} version ${version} has no SKILL.md`);
    }
    if (catalog.hasFile) {
      for (const file of data.files) {
        if (!(await catalog.hasFile(skillFileR2Key(tenantId, skill.skill_id, version, file.filename)))) {
          throw new SkillBindingError(`Skill ${skill.skill_id} version ${version} is missing ${file.filename}`);
        }
      }
    }
    // Conservative, permanent retention. Failed publications may also retain
    // a package; preserving executable snapshots is preferable to deleting it.
    await catalog.put?.(`t:${tenantId}:skillpin:${skill.skill_id}:${version}`, "retained");
    return { ...skill, version };
  }));
}

/** Historical floating references require migration, not an implicit upgrade. */
export function assertFixedSkillBindings(skills: readonly SkillBinding[] = []): void {
  if (hasFloatingSkillBindings(skills)) {
    throw new SkillBindingError("This Agent version has unpinned skills. Publish an Agent version with concrete skill versions before creating a session.");
  }
}
