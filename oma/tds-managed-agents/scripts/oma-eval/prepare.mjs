#!/usr/bin/env node
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import process from "node:process";
import { agentKeyOf, buildMatrix, CASE_TEMPLATES, casesFor, keyOf, systemPromptMarker, toolsetFor } from "./matrix.mjs";
import { resolveCaseDrivenExecutions, selectConfigurations } from "./plan.mjs";

const dryRun = process.argv.includes("--dry-run");
const baseUrl = (process.env.OMA_API_URL || "").replace(/\/$/, "");
const apiKey = process.env.OMA_API_KEY || "";
const runLabel = process.env.OMA_EVAL_LABEL || new Date().toISOString().replaceAll(/[:.]/g, "-");
const outputPath = process.env.OMA_EVAL_MANIFEST || `artifacts/oma-eval/${runLabel}/manifest.json`;
const planPath = flag("--plan");
const selectedPlan = planPath ? JSON.parse(await readFile(planPath, "utf8")) : null;
const sandboxIds = { opensandbox: process.env.OMA_OPENSANDBOX_ENV_ID || "", openshell: process.env.OMA_OPENSHELL_ENV_ID || "" };
const mcp = process.env.OMA_MCP_URL ? {
  name: process.env.OMA_MCP_NAME || "eval_mcp",
  type: process.env.OMA_MCP_TYPE || "http",
  url: process.env.OMA_MCP_URL,
  prompt: process.env.OMA_MCP_TEST_PROMPT || "",
  ...(process.env.OMA_MCP_TOKEN ? { authorization_token: process.env.OMA_MCP_TOKEN } : {}),
} : null;
let skillId = process.env.OMA_CUSTOM_SKILL_ID || "";
if (!dryRun && (!baseUrl || !apiKey)) fail("OMA_API_URL and OMA_API_KEY are required unless --dry-run is used");

const matrix = buildMatrix();
const caseDrivenExecutions = selectedPlan?.execution_profile
  ? resolveCaseDrivenExecutions(matrix, CASE_TEMPLATES, selectedPlan)
  : null;
const planned = caseDrivenExecutions
  ? caseDrivenExecutions.map((execution) => execution.config)
  : selectedPlan ? selectConfigurations(matrix, selectedPlan) : matrix;
const plannedCasesByConfiguration = new Map(caseDrivenExecutions?.map((execution) => [execution.config.key, execution.caseSuffixes]) ?? []);
const included = planned.filter((c) => !c.unsupported_reason && (!c.mcp || mcp));
const skipped = planned.filter((c) => c.unsupported_reason || (c.mcp && !mcp));
if (!mcp && process.env.OMA_EVAL_REQUIRE_MCP === "1") fail("OMA_MCP_URL is required when OMA_EVAL_REQUIRE_MCP=1");
if (mcp && included.some((config) => config.mcp) && !mcp.prompt) fail("OMA_MCP_TEST_PROMPT is required with OMA_MCP_URL; provide a deterministic read-only MCP operation prompt");
if (!dryRun) {
  for (const sandbox of new Set(included.map((config) => config.sandbox))) {
    if (!sandboxIds[sandbox]) fail(`OMA_${sandbox.toUpperCase()}_ENV_ID is required by the selected scenarios`);
  }
  if (included.some((config) => config.skill) && !skillId) skillId = await createDefaultSkill();
}
for (const config of included) {
  const resolved = casesFor(config, { mcp: mcp ?? undefined, includePlanOnly: Boolean(caseDrivenExecutions) });
  const assigned = plannedCasesByConfiguration.get(config.key);
  if (assigned) {
    const resolvedSuffixes = new Set(resolved.map((testCase) => testCase.suffix));
    const missing = assigned.filter((suffix) => !resolvedSuffixes.has(suffix));
    if (missing.length) throw new Error(`Configuration ${config.key} could not resolve planned Cases: ${missing.join(", ")}`);
  }
}
const agents = {};

if (!dryRun) {
  // A worker is deliberately created per compatible harness/model/feature set;
  // coordinators refer to it through a real agent ID, never a fake fixture.
  const workers = new Map();
  for (const config of uniqueByAgent(included.filter((c) => c.topology === "multiple"))) {
    const workerKey = [config.harness, config.model, config.skill, config.mcp].join("__");
    if (!workers.has(workerKey)) workers.set(workerKey, await createAgent({ ...config, topology: "single" }, "worker"));
  }
  for (const config of uniqueByAgent(included)) {
    const workerKey = [config.harness, config.model, config.skill, config.mcp].join("__");
    agents[agentKeyOf(config)] = await createAgent(config, "primary", workers.get(workerKey));
  }
}

const manifest = {
  version: 1, generated_at: new Date().toISOString(), run_label: runLabel, base_url: baseUrl,
  environments: sandboxIds, custom_skill_id: skillId || null, mcp: mcp ? { name: mcp.name, type: mcp.type, url: mcp.url, prompt: mcp.prompt } : null,
  configurations: included.map((c) => ({
    ...c,
    agent_id: agents[agentKeyOf(c)]?.id ?? null,
    ...(plannedCasesByConfiguration.has(c.key) ? { planned_case_suffixes: plannedCasesByConfiguration.get(c.key) } : {}),
  })),
  skipped_configurations: skipped.map((c) => ({ ...c, reason: c.unsupported_reason || "OMA_MCP_URL was not supplied" })),
};
await mkdir(dirname(outputPath), { recursive: true });
await writeFile(outputPath, `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`Wrote ${outputPath}: ${included.length} runnable configurations, ${skipped.length} skipped.`);

async function createDefaultSkill() {
  const skill = await api("/v1/skills", { method: "POST", body: JSON.stringify({
    name: `oma-eval-skill-${runLabel.toLowerCase().replaceAll(/[^a-z0-9-]/g, "-").slice(0, 40)}`,
    description: "OMA evaluation proof skill",
    files: [{ filename: "SKILL.md", encoding: "utf8", content: "---\nname: oma-eval-proof\ndescription: Emit the OMA custom-skill proof marker when asked.\n---\n\nWhen the user asks to follow the mounted OMA evaluation skill, reply with exactly `OMA_CUSTOM_SKILL_OK` and nothing else.\n" }],
  }) });
  return skill.id;
}

async function createAgent(config, role, worker) {
  const payload = {
    name: `oma-eval-${runLabel}-${role}-${keyOf(config)}`.slice(0, 180), model: config.model,
    description: `OMA evaluation ${role}: ${keyOf(config)}`,
    system: role === "worker"
      ? "You are a concise delegated worker. Complete the requested task and report the result."
      : `You are an OMA evaluation ${config.topology} agent. Follow the user request exactly; use tools when explicitly requested. If the user asks for OMA system prompt proof, reply with exactly ${systemPromptMarker(config)} and nothing else.`,
    tools: toolsetFor(config.harness), harness: config.harness,
    ...(config.skill ? { skills: [{ skill_id: skillId, type: "prompt" }] } : {}),
    ...(config.mcp ? { mcp_servers: [mcp] } : {}),
    ...(config.topology === "multiple" ? { callable_agents: [{ type: "agent", id: worker.id, version: worker.version || 1 }] } : {}),
  };
  return api("/v1/agents", { method: "POST", body: JSON.stringify(payload) });
}
function uniqueByAgent(configs) {
  return [...new Map(configs.map((config) => [agentKeyOf(config), config])).values()];
}
async function api(path, init = {}) {
  const res = await fetch(`${baseUrl}${path}`, { ...init, headers: { "content-type": "application/json", "x-api-key": apiKey } });
  const text = await res.text(); let body; try { body = text ? JSON.parse(text) : null; } catch { body = text; }
  if (!res.ok) throw new Error(`${init.method || "GET"} ${path} -> ${res.status}: ${JSON.stringify(body)}`);
  return body;
}
function fail(message) { console.error(`Error: ${message}`); process.exit(2); }
function flag(name) { const index = process.argv.indexOf(name); return index === -1 ? undefined : process.argv[index + 1]; }
