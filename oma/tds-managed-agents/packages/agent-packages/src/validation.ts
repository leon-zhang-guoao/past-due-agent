import type {
  AgentPackageInput,
  PackageValidationIssue,
  PackageValidationResult,
} from "./types.js";

/**
 * Validates portable package structure without looking up OMA resources.
 * Deployment-specific resolution is intentionally deferred to publication.
 */
export function validatePackage(input: AgentPackageInput): PackageValidationResult {
  const agentKeys = new Set(input.agents.map((agent) => agent.key));
  const issues: PackageValidationIssue[] = findForbiddenFields(input);
  const packageRecord = input as unknown as Record<string, unknown>;
  for (const field of ["assets", "files"]) {
    if (field in packageRecord) {
      issues.push({
        code: "unsupported_field",
        path: field,
        message: "Agent packages cannot contain file assets; bind Files to a Session at runtime.",
      });
    }
  }

  input.agents.forEach((agent, agentIndex) => {
    if (agent.update_target && (
      typeof agent.update_target.agent_id !== "string" || !agent.update_target.agent_id.trim()
      || !Number.isInteger(agent.update_target.base_version) || agent.update_target.base_version < 1
    )) {
      issues.push({
        code: "unsupported_field",
        path: `agents[${agentIndex}].update_target`,
        message: "An Agent update target requires a non-empty agent_id and positive base_version.",
      });
    }
    agent.callable_agents?.forEach((targetKey, targetIndex) => {
      if (!agentKeys.has(targetKey)) {
        issues.push({
          code: "unknown_agent_key",
          path: `agents[${agentIndex}].callable_agents[${targetIndex}]`,
          message: `Callable agent "${targetKey}" is not declared in this package.`,
        });
      }
    });
    const handoffs: unknown = agent.callable_agent_versions;
    const handoffPath = `agents[${agentIndex}].callable_agent_versions`;
    if (handoffs !== undefined && (!Array.isArray(handoffs) || input.agents.length !== 1 || agent.callable_agents?.length)) {
      issues.push({
        code: "unsupported_field",
        path: handoffPath,
        message: "Existing Agent versions require one coordinator and an array of handoffs without package-local references.",
      });
    } else if (Array.isArray(handoffs)) {
      const targets = new Set<string>();
      handoffs.forEach((handoff, index) => {
        const path = `${handoffPath}[${index}]`;
        if (!handoff || typeof handoff !== "object" || typeof handoff.agent_id !== "string" || !handoff.agent_id.trim()
          || !Number.isSafeInteger(handoff.version) || handoff.version < 1
          || !["role", "trigger", "input", "expected_output", "on_failure"].every((field) =>
            typeof handoff[field] === "string" && handoff[field].trim() && handoff[field].length <= 2000)) {
          issues.push({
            code: "unsupported_field", path,
            message: "A callable Agent requires a concrete positive version and a role, trigger, input, expected output and failure procedure (up to 2000 characters each).",
          });
        } else if (targets.has(handoff.agent_id)) {
          issues.push({ code: "unsupported_field", path, message: "Select one version per callable Agent." });
        } else {
          targets.add(handoff.agent_id);
        }
      });
    }
    const skills: unknown = agent.skills;
    if (skills !== undefined && !Array.isArray(skills)) {
      issues.push({
        code: "invalid_skill_reference",
        path: `agents[${agentIndex}].skills`,
        message: "Skill references must be an array.",
      });
      return;
    }
    skills?.forEach((skill, skillIndex) => {
      if (!skill || typeof skill !== "object" || typeof (skill as { skill_id?: unknown }).skill_id !== "string" || !(skill as { skill_id: string }).skill_id.trim()) {
        issues.push({
          code: "invalid_skill_reference",
          path: `agents[${agentIndex}].skills[${skillIndex}]`,
          message: "Skill references require a non-empty skill_id.",
        });
      }
    });
  });

  const updateTargets = input.agents.filter((agent) => agent.update_target);
  if (updateTargets.length > 0 && (input.agents.length !== 1 || updateTargets.length !== 1)) {
    issues.push({
      code: "unsupported_field",
      path: "agents",
      message: "A Package that updates an existing Agent must contain exactly one Agent definition.",
    });
  }

  return issues.length === 0 ? { valid: true, issues: [] } : { valid: false, issues };
}

const forbiddenFieldNames = new Set([
  "authorization_token",
  "access_token",
  "refresh_token",
  "client_secret",
  "api_key",
  "password",
  "private_key",
  "vault_id",
  "credential_id",
  "environment_id",
]);

function findForbiddenFields(value: unknown, path = ""): PackageValidationIssue[] {
  if (Array.isArray(value)) {
    return value.flatMap((item, index) => findForbiddenFields(item, `${path}[${index}]`));
  }
  if (!value || typeof value !== "object") return [];

  const issues: PackageValidationIssue[] = [];
  for (const [fieldName, fieldValue] of Object.entries(value)) {
    const fieldPath = path ? `${path}.${fieldName}` : fieldName;
    if (forbiddenFieldNames.has(fieldName.toLowerCase())) {
      issues.push({
        code: "secret_field",
        path: fieldPath,
        message: `Agent packages cannot contain secret field "${fieldName}".`,
      });
      continue;
    }
    issues.push(...findForbiddenFields(fieldValue, fieldPath));
  }
  return issues;
}
