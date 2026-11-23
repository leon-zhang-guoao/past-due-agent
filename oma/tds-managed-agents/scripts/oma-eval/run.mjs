#!/usr/bin/env node
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { dirname } from "node:path";
import process from "node:process";
import { casesFor } from "./matrix.mjs";
import { selectCases, selectPlan } from "./plan.mjs";

const manifestPath = process.env.OMA_EVAL_MANIFEST || process.argv.find((x) => x.endsWith(".json"));
if (!manifestPath) fail("Pass OMA_EVAL_MANIFEST=<manifest.json> or the manifest path as an argument");
const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
const apiKey = required("OMA_API_KEY");
const baseUrl = (process.env.OMA_API_URL || manifest.base_url).replace(/\/$/, "");
const pollMs = Number(process.env.POLL_INTERVAL_MS || 5000), maxWaitMs = Number(process.env.MAX_WAIT_MS || 30 * 60 * 1000);
const outputPath = process.env.OUT_PATH || manifestPath.replace(/manifest\.json$/, "results.json");
const selected = process.argv.includes("--only") ? new Set(process.argv.slice(process.argv.indexOf("--only") + 1).filter((x) => !x.startsWith("--"))) : null;
const planPath = flag("--plan");
const selectedPlan = planPath ? JSON.parse(await readFile(planPath, "utf8")) : null;
if (selected && selectedPlan) fail("Use either --only or --plan, not both.");
const plan = selectedPlan ? selectPlan(manifest, selectedPlan) : manifest.configurations.filter((c) => !selected || selected.has(c.key));
if (plan.some((c) => !c.agent_id)) fail("Manifest has no agent IDs; run prepare.mjs without --dry-run first");
const batchId = process.env.OMA_EVAL_BATCH_ID || `batch-${randomUUID()}`;
const plannedRuns = plan.map((config) => ({
  config,
  testCases: resolveCasesForConfiguration(config),
}));
const plannedTaskCount = plannedRuns.reduce((total, run) => total + run.testCases.length, 0);
const results = [];
for (const [runIndex, { config, testCases }] of plannedRuns.entries()) {
  console.log(`\n[${config.key}] ${config.harness}/${config.model}/${config.sandbox} (${testCases.length} cases)`);
  try {
    const created = await api("/v1/evals/runs", { method: "POST", body: JSON.stringify({
      agent_id: config.agent_id,
      environment_id: manifest.environments[config.sandbox],
      tasks: testCases.map(toEvalTask),
      test_set: { name: `OMA Eval: ${manifest.run_label}`, source: planPath || "full matrix" },
      metadata: {
        suite: "oma-eval",
        batch_id: batchId,
        batch_label: manifest.run_label,
        batch_expected_runs: String(plannedRuns.length),
        batch_expected_tasks: String(plannedTaskCount),
        run_label: manifest.run_label,
        plan: selectedPlan?.name || "full-matrix",
        configuration: config.key,
        configuration_label: configurationLabel(config),
        matrix_position: `${runIndex + 1}/${plannedRuns.length}`,
        tasks_per_run: String(testCases.length),
      },
    }) });
    const run = await waitForRun(created.run_id);
    results.push({
      configuration: config.key,
      run_id: created.run_id,
      status: run.status,
      verdict: run.summary?.verdict,
      summary: run.summary,
      passed: run.summary?.verdict === "passed",
      error: run.error,
      cases: (run.tasks ?? []).map((task) => ({
        case_id: task.id,
        status: task.status,
        verdict: task.verdict,
        trials: task.trials?.map((trial) => ({
          session_id: trial.session_id,
          trajectory_id: trial.trajectory_id,
          reward: trial.reward,
          error: trial.error,
        })),
      })),
    });
  } catch (error) {
    results.push({ configuration: config.key, status: "infrastructure_error", passed: false, error: error instanceof Error ? error.message : String(error) });
  }
}
let batch_report = null;
const completedRunIds = results.flatMap((result) => result.run_id ? [result.run_id] : []);
if (completedRunIds.length > 0) {
  try {
    batch_report = await api("/v1/evals/batches/report", {
      method: "POST",
      body: JSON.stringify({ run_ids: completedRunIds }),
    });
  } catch (error) {
    // The per-run result is still useful when a report endpoint is temporarily
    // unavailable. Keep orchestration ownership in this script, but record
    // the failure explicitly instead of silently dropping it.
    batch_report = { error: error instanceof Error ? error.message : String(error) };
  }
}
const summary = { generated_at: new Date().toISOString(), manifest: manifestPath, batch: { id: batchId, label: manifest.run_label, plan: selectedPlan?.name || "full-matrix", expected_runs: plannedRuns.length, expected_tasks: plannedTaskCount }, total: results.length, passed: results.filter((r) => r.passed).length, failed: results.filter((r) => !r.passed).length, skipped_configurations: manifest.skipped_configurations, batch_report, results };
await mkdir(dirname(outputPath), { recursive: true });
await writeFile(outputPath, `${JSON.stringify(summary, null, 2)}\n`);
console.log(`\nBatch ${batchId}: wrote ${outputPath}; ${summary.passed}/${summary.total} runs passed.`);
if (summary.failed) process.exitCode = 1;
async function waitForRun(id) { const started = Date.now(); while (Date.now() - started < maxWaitMs) { const run = await api(`/v1/evals/runs/${encodeURIComponent(id)}`); if (["completed", "failed"].includes(run.status)) return run; await new Promise((r) => setTimeout(r, pollMs)); } throw new Error(`Timed out waiting for ${id}`); }
async function api(path, init = {}) { const res = await fetch(`${baseUrl}${path}`, { ...init, headers: { "content-type": "application/json", "x-api-key": apiKey } }); const text = await res.text(); let body; try { body = text ? JSON.parse(text) : null; } catch { body = text; } if (!res.ok) throw new Error(`${init.method || "GET"} ${path} -> ${res.status}: ${JSON.stringify(body)}`); return body; }
function required(name) { if (!process.env[name]) fail(`${name} is required`); return process.env[name]; }
function flag(name) { const index = process.argv.indexOf(name); return index === -1 ? undefined : process.argv[index + 1]; }
function fail(message) { console.error(`Error: ${message}`); process.exit(2); }
function toEvalTask(testCase) {
  const { id, description, messages, reward, setup_files, setup_script, timeout_ms } = testCase;
  return {
    id, description, messages, reward, trials: 1,
    ...(setup_files ? { setup_files } : {}),
    ...(setup_script ? { setup_script } : {}),
    ...(timeout_ms ? { timeout_ms } : {}),
  };
}
function configurationLabel(config) {
  return [
    config.harness,
    config.model,
    config.topology,
    config.skill ? "Skill" : "no Skill",
    config.mcp ? "MCP" : "no MCP",
    config.sandbox,
  ].join(" · ");
}
function resolveCasesForConfiguration(config) {
  let resolved = casesFor(config, {
    mcp: manifest.mcp ?? undefined,
    includePlanOnly: Array.isArray(config.planned_case_suffixes),
  });
  if (Array.isArray(config.planned_case_suffixes)) {
    const assigned = new Set(config.planned_case_suffixes);
    resolved = resolved.filter((testCase) => assigned.has(testCase.suffix));
  }
  return selectedPlan ? selectCases(resolved, selectedPlan) : resolved;
}
