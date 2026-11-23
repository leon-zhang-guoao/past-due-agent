/**
 * Explicit, opt-in runtime contract for a custom skill package.
 *
 * `skill-runtime.json` lives next to SKILL.md.  A requirements.txt is never
 * executed merely because it exists: the author must reference it here.
 */
export interface SkillRuntimePlan {
  required: boolean;
  trusted: boolean;
  pip: string[];
  npm: string[];
  requirementsFiles: string[];
  healthchecks: string[];
}

export interface SkillRuntimeManifestResult {
  plan?: SkillRuntimePlan;
  error?: string;
}

const EMPTY_PLAN: SkillRuntimePlan = {
  required: false,
  trusted: false,
  pip: [],
  npm: [],
  requirementsFiles: [],
  healthchecks: [],
};

/** Parse a skill runtime contract. Healthchecks are executable trusted-skill code. */
export function parseSkillRuntimeManifest(raw: string): SkillRuntimeManifestResult {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return { error: "skill-runtime.json must contain valid JSON" };
  }
  if (!isRecord(value)) return { error: "skill-runtime.json must be a JSON object" };

  const dependencies = value.dependencies;
  const healthcheck = value.healthcheck;
  const trusted = value.trusted ?? false;
  if (dependencies !== undefined && !isRecord(dependencies)) {
    return { error: "dependencies must be an object" };
  }
  const dependencyObject = (dependencies ?? {}) as Record<string, unknown>;
  const required = dependencyObject.required === undefined ? true : dependencyObject.required;
  if (typeof required !== "boolean") return { error: "dependencies.required must be a boolean" };
  if (typeof trusted !== "boolean") return { error: "trusted must be a boolean" };

  const pip = stringArray(dependencyObject.pip, "dependencies.pip");
  const npm = stringArray(dependencyObject.npm, "dependencies.npm");
  const requirementsFiles = stringArray(dependencyObject.requirements_file, "dependencies.requirements_file");
  const healthchecks = stringArray(healthcheck, "healthcheck");
  const error = pip.error ?? npm.error ?? requirementsFiles.error ?? healthchecks.error;
  if (error) return { error };
  if (requirementsFiles.value.some((path) => !safeRelativePath(path))) {
    return { error: "dependencies.requirements_file must contain skill-relative paths" };
  }
  const needsAutomaticPreparation =
    pip.value.length > 0 || npm.value.length > 0 || requirementsFiles.value.length > 0 || healthchecks.value.length > 0;
  if (needsAutomaticPreparation && !trusted) {
    return { error: "automatic dependency preflight requires trusted: true" };
  }

  const plan: SkillRuntimePlan = {
    ...EMPTY_PLAN,
    required,
    trusted,
    pip: pip.value,
    npm: npm.value,
    requirementsFiles: requirementsFiles.value,
    healthchecks: healthchecks.value,
  };
  return { plan };
}

function stringArray(value: unknown, field: string): { value: string[]; error?: string } {
  if (value === undefined) return { value: [] };
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string" || !item.trim())) {
    return { value: [], error: `${field} must be an array of non-empty strings` };
  }
  return { value: value.map((item) => item.trim()) as string[] };
}

function safeRelativePath(path: string): boolean {
  return !path.startsWith("/") && !path.includes("\\") && path.split("/").every((part) => part && part !== "." && part !== "..");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
