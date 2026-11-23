import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";

const script = fileURLToPath(new URL("./run.mjs", import.meta.url));
const mockApi = `
import assert from "node:assert/strict";
globalThis.fetch = async (input, init) => {
  const url = new URL(input);
  assert.equal(url.origin, "https://oma-smoke.invalid");
  assert.equal(init.headers["x-api-key"], "test-key");
  if (url.pathname === "/v1/evals/runs" && init.method === "POST") {
    const payload = JSON.parse(init.body);
    assert.equal(payload.agent_id, "test-agent");
    assert.equal(payload.environment_id, "test-environment");
    assert.equal(payload.tasks.length, 1);
    assert.equal(payload.tasks[0].id, "lifecycle-response");
    return Response.json({ run_id: "test-run" });
  }
  assert.equal(url.pathname, "/v1/evals/runs/test-run");
  assert.equal(init.method, undefined);
  return Response.json({
    status: "completed", completed_count: 1, task_count: 1,
    tasks: [{ status: "completed", trials: [{
      reward: Number(process.env.MOCK_REWARD),
      session_id: "test-session", trajectory_id: "test-trajectory",
    }] }],
  });
};
`;

function runSmoke(t, { outputPath, reward = 1, missingApiKey = false } = {}) {
  const cwd = mkdtempSync(join(tmpdir(), "oma-eval-smoke-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const env = {
    OMA_API_URL: "https://oma-smoke.invalid",
    OMA_API_KEY: missingApiKey ? "" : "test-key",
    OMA_AGENT_ID: "test-agent",
    OMA_ENV_ID: "test-environment",
    MOCK_REWARD: String(reward),
  };
  if (outputPath) env.OUT_PATH = typeof outputPath === "function" ? outputPath(cwd) : outputPath;
  const result = spawnSync(process.execPath, [
    "--import", `data:text/javascript,${encodeURIComponent(mockApi)}`,
    script, "lifecycle-response",
  ], { cwd, env, encoding: "utf8", timeout: 10_000 });
  assert.ifError(result.error);
  return { cwd, result };
}

test("the default CLI output is contained in artifacts/eval-smoke", (t) => {
  const { cwd, result } = runSmoke(t);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(readdirSync(cwd), ["artifacts"]);
  const outputDirectory = join(cwd, "artifacts", "eval-smoke");
  const outputs = readdirSync(outputDirectory);
  assert.equal(outputs.length, 1);
  assert.match(outputs[0], /^eval-smoke-.*\.json$/);
  const report = JSON.parse(readFileSync(join(outputDirectory, outputs[0]), "utf8"));
  assert.equal(report.passed, 1);
  assert.equal(report.failed, 0);
  assert.equal(report.results[0].trajectory_id, "test-trajectory");
});

test("OUT_PATH preserves relative destinations and creates their parents", (t) => {
  const { cwd, result } = runSmoke(t, { outputPath: "reports/nested/result.json" });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(readdirSync(cwd), ["reports"]);
  const report = JSON.parse(readFileSync(join(cwd, "reports/nested/result.json"), "utf8"));
  assert.equal(report.results[0].run_id, "test-run");
});

test("OUT_PATH preserves absolute destinations", (t) => {
  const { cwd, result } = runSmoke(t, {
    outputPath: (directory) => join(directory, "absolute", "result.json"),
  });
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(readFileSync(join(cwd, "absolute/result.json"), "utf8"));
  assert.equal(report.passed, 1);
});

test("a failed case still writes evidence and exits with status 1", (t) => {
  const { cwd, result } = runSmoke(t, { outputPath: "failure/result.json", reward: 0 });
  assert.equal(result.status, 1, result.stderr);
  const report = JSON.parse(readFileSync(join(cwd, "failure/result.json"), "utf8"));
  assert.equal(report.passed, 0);
  assert.equal(report.failed, 1);
  assert.equal(report.results[0].passed, false);
});

test("missing credentials are rejected before creating output", (t) => {
  const { cwd, result } = runSmoke(t, { missingApiKey: true });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /OMA_API_KEY is required/);
  assert.deepEqual(readdirSync(cwd), []);
});
