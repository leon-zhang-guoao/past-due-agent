import { readdirSync } from "node:fs";
import { createRequire } from "node:module";

/**
 * The OMA capability matrix.  Keep this file dependency-free: it is also
 * imported by the Node test below and by the prepare/run CLI scripts.
 */
const require = createRequire(import.meta.url);
const caseTemplates = readdirSync(new URL("./cases/", import.meta.url))
  .filter((filename) => filename.endsWith(".json"))
  .sort()
  .flatMap((filename) => require(`./cases/${filename}`).cases.map((template) => ({ ...template, source: filename })));
validateCaseTemplates(caseTemplates);
export const CASE_TEMPLATES = caseTemplates.map((template) => ({ ...template }));

export const HARNESSES = ["default", "deepagents", "strands"];
export const MODELS = ["azure-gpt-o4-mini", "azure-gpt-5.4-mini"];
export const SANDBOXES = ["opensandbox", "openshell"];
export const TOPOLOGIES = ["single", "multiple"];
export const FEATURES = [false, true];

export function keyOf(config) {
  return [
    config.harness,
    config.model,
    config.topology,
    config.skill ? "skill" : "no-skill",
    config.mcp ? "mcp" : "no-mcp",
    config.sandbox,
  ].join("__");
}

export function agentKeyOf(config) {
  const { sandbox: _sandbox, ...agentConfig } = config;
  return keyOf({ ...agentConfig, sandbox: "any-sandbox" });
}

export function systemPromptMarker(config) {
  return `OMA_EVAL_${agentKeyOf(config).toUpperCase().replaceAll(/[^A-Z0-9]+/g, "_")}_SYSTEM`;
}

export function unsupportedReason(config) {
  // This is the currently enforced API constraint.  DeepAgents accepts the
  // supplied OMA model adapter (including the Azure models under test), but
  // rejects OMA callable_agents because it owns native task delegation.
  if (config.harness === "deepagents" && config.topology === "multiple") {
    return "DeepAgents advanced beta does not support OMA callable_agents; test its native task delegation separately.";
  }
  return null;
}

export function buildMatrix() {
  const configs = [];
  for (const harness of HARNESSES) for (const model of MODELS)
    for (const topology of TOPOLOGIES) for (const skill of FEATURES)
      for (const mcp of FEATURES) for (const sandbox of SANDBOXES) {
        const config = { harness, model, topology, skill, mcp, sandbox };
        configs.push({ ...config, key: keyOf(config), unsupported_reason: unsupportedReason(config) });
      }
  return configs;
}

export function toolsetFor(harness) {
  if (harness !== "deepagents") return [{ type: "agent_toolset_20260401" }];
  return [{
    type: "agent_toolset_20260401",
    default_config: { enabled: false },
    configs: ["bash", "read", "write", "edit", "glob", "grep"].map((name) => ({ name, enabled: true })),
  }];
}

export function casesFor(config, { mcp = { name: "eval_mcp", prompt: "" }, includePlanOnly = false } = {}) {
  const prefix = `OMA_EVAL_${config.key.toUpperCase().replaceAll(/[^A-Z0-9]+/g, "_")}`;
  const variables = {
    CASE_PREFIX: prefix,
    SYSTEM_PROMPT_MARKER: systemPromptMarker(config),
    MCP_NAME: mcp.name,
    MCP_TEST_PROMPT: mcp.prompt || `Use a tool from the configured MCP server. Do not answer until the MCP tool has returned. End with ${prefix}_MCP.`,
  };
  const selected = caseTemplates
    .filter((template) => includePlanOnly || !template.plan_only)
    .filter((template) => appliesTo(template.when, config))
    .map(({ source, label, ...template }) => ({ ...interpolate(template, variables), source, id: label || template.suffix }));
  if (new Set(selected.map((testCase) => testCase.id)).size !== selected.length) {
    throw new Error(`Configuration ${config.key} resolved duplicate Eval task IDs.`);
  }
  if (selected.length < 3) throw new Error(`Configuration ${config.key} resolved only ${selected.length} cases; at least 3 are required.`);
  return selected;
}

function validateCaseTemplates(templates) {
  const suffixes = new Set();
  const allowedConditions = new Set(["skill", "mcp", "topology"]);
  for (const template of templates) {
    if (!template || typeof template.suffix !== "string" || !template.suffix) throw new Error("Every case template requires a non-empty suffix.");
    if (suffixes.has(template.suffix)) throw new Error(`Duplicate case template suffix: ${template.suffix}`);
    suffixes.add(template.suffix);
    if (!Array.isArray(template.messages) || template.messages.length === 0) throw new Error(`Case template ${template.suffix} requires messages.`);
    const directScorer = typeof template.reward?.scorer === "string";
    const compositeScorers = template.reward?.type === "composite"
      && Array.isArray(template.reward.components)
      && template.reward.components.length > 0
      && template.reward.components.every((component) => typeof component?.verifier?.scorer === "string");
    if (!directScorer && !compositeScorers) throw new Error(`Case template ${template.suffix} requires a verifiable reward scorer.`);
    if (template.requirements !== undefined) {
      if (!template.requirements || typeof template.requirements !== "object" || Array.isArray(template.requirements)) throw new Error(`Case template ${template.suffix} requirements must be an object.`);
      for (const key of Object.keys(template.requirements)) {
        if (!allowedConditions.has(key)) throw new Error(`Case template ${template.suffix} has unsupported requirement: ${key}`);
      }
    }
    for (const key of Object.keys(template.when ?? {})) {
      if (!allowedConditions.has(key)) throw new Error(`Case template ${template.suffix} has unsupported when condition: ${key}`);
    }
  }
}

function appliesTo(when = {}, config) {
  return Object.entries(when).every(([key, value]) => config[key] === value);
}

function interpolate(value, variables) {
  if (typeof value === "string") return value.replace(/\$\{([A-Z_]+)\}/g, (_match, name) => variables[name] ?? _match);
  if (Array.isArray(value)) return value.map((item) => interpolate(item, variables));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, interpolate(item, variables)]));
  return value;
}
