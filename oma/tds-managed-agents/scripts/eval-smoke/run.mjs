#!/usr/bin/env node

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import process from "node:process";

const baseUrl = (process.env.OMA_API_URL || "http://localhost:8787").replace(/\/$/, "");
const apiKey = process.env.OMA_API_KEY || "";
const agentId = process.env.OMA_AGENT_ID || "";
const environmentId = process.env.OMA_ENV_ID || "";
const pollMs = Number(process.env.POLL_INTERVAL_MS || 5000);
const maxWaitMs = Number(process.env.MAX_WAIT_MS || 30 * 60 * 1000);
const outputPath = process.env.OUT_PATH || join("artifacts", "eval-smoke", `eval-smoke-${new Date().toISOString().replaceAll(":", "-")}.json`);

if (!apiKey) fail("OMA_API_KEY is required");
if (!agentId) fail("OMA_AGENT_ID is required");
if (!environmentId) fail("OMA_ENV_ID is required");

const args = process.argv.slice(2);
const requested = args.filter((arg) => !arg.startsWith("--"));
const casesPath = process.env.CASES_FILE || new URL("./cases.json", import.meta.url);
const caseFile = JSON.parse(await readFile(casesPath, "utf8"));
const allCases = caseFile.cases || [];
const selected = requested.length === 0 || requested.includes("all")
  ? allCases
  : allCases.filter((item) => requested.includes(item.id));

if (selected.length === 0) {
  fail(`No matching cases. Available: ${allCases.map((item) => item.id).join(", ")}`);
}

const headers = {
  "content-type": "application/json",
  "x-api-key": apiKey,
};

async function api(path, init = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    ...init,
    headers: { ...headers, ...(init.headers || {}) },
  });
  const text = await response.text();
  let body;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  if (!response.ok) {
    throw new Error(`${init.method || "GET"} ${path} -> HTTP ${response.status}: ${JSON.stringify(body)}`);
  }
  return body;
}

async function waitForRun(runId) {
  const started = Date.now();
  let last;
  while (Date.now() - started < maxWaitMs) {
    last = await api(`/v1/evals/runs/${encodeURIComponent(runId)}`);
    process.stdout.write(`\r  ${runId}: ${last.status} ${last.completed_count || 0}/${last.task_count || 0}`);
    if (last.status === "completed" || last.status === "failed") {
      process.stdout.write("\n");
      return last;
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
  process.stdout.write("\n");
  throw new Error(`Timed out after ${maxWaitMs}ms waiting for ${runId}`);
}

const results = [];
for (const testCase of selected) {
  process.stdout.write(`\n[${testCase.id}] ${testCase.description}\n`);
  const payload = {
    agent_id: agentId,
    environment_id: environmentId,
    tasks: [{
      id: testCase.id,
      messages: testCase.messages,
      setup_files: testCase.setup_files,
      setup_script: testCase.setup_script,
      timeout_ms: testCase.timeout_ms,
      trials: testCase.trials || 1,
      reward: testCase.reward,
    }],
  };
  const created = await api("/v1/evals/runs", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  process.stdout.write(`  created run ${created.run_id}\n`);
  const run = await waitForRun(created.run_id);
  const task = run.tasks?.[0];
  const trial = task?.trials?.[0];
  const passed = run.status === "completed" && task?.status === "completed" && (trial?.reward ?? 1) > 0;
  results.push({
    case_id: testCase.id,
    run_id: created.run_id,
    status: run.status,
    task_status: task?.status,
    reward: trial?.reward,
    session_id: trial?.session_id,
    trajectory_id: trial?.trajectory_id,
    error: run.error || task?.error || trial?.error,
    passed,
  });
  process.stdout.write(`  ${passed ? "PASS" : "FAIL"} reward=${trial?.reward ?? "n/a"}\n`);
}

const summary = {
  base_url: baseUrl,
  agent_id: agentId,
  environment_id: environmentId,
  generated_at: new Date().toISOString(),
  passed: results.filter((item) => item.passed).length,
  failed: results.filter((item) => !item.passed).length,
  results,
};
await mkdir(dirname(outputPath), { recursive: true });
await writeFile(outputPath, `${JSON.stringify(summary, null, 2)}\n`, "utf8");
console.log(`\nWrote ${outputPath}`);
console.log(`Summary: ${summary.passed} passed, ${summary.failed} failed`);
if (summary.failed > 0) process.exitCode = 1;

function fail(message) {
  console.error(`Error: ${message}`);
  process.exit(2);
}
