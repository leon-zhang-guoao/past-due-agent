import assert from "node:assert/strict";
import test from "node:test";
import { agentKeyOf, buildMatrix, CASE_TEMPLATES, casesFor, systemPromptMarker, unsupportedReason } from "./matrix.mjs";
import { resolveCaseDrivenExecutions, selectCases, selectConfigurations, selectPlan } from "./plan.mjs";

test("matrix covers every requested dimension before compatibility filtering", () => {
  const matrix = buildMatrix();
  assert.equal(matrix.length, 96);
  assert.equal(new Set(matrix.map((c) => c.key)).size, 96);
});
test("every supported configuration has at least three eval messages", () => {
  for (const config of buildMatrix().filter((c) => !unsupportedReason(c))) {
    assert.ok(casesFor(config).length >= 3, config.key);
  }
});
test("known harness incompatibilities and run totals are explicit", () => {
  const runnable = buildMatrix().filter((c) => !unsupportedReason(c));
  assert.equal(runnable.length, 80);
  assert.equal(new Set(runnable.map(agentKeyOf)).size, 40);
  assert.equal(runnable.reduce((total, c) => total + casesFor(c).length, 0), 520);
});
test("a reused agent has one sandbox-independent system-prompt marker", () => {
  const [sandbox, shell] = buildMatrix().filter((c) => c.harness === "default" && c.model === "azure-gpt-o4-mini" && c.topology === "single" && !c.skill && !c.mcp);
  assert.equal(agentKeyOf(sandbox), agentKeyOf(shell));
  assert.equal(systemPromptMarker(sandbox), systemPromptMarker(shell));
});
test("feature configurations contain a feature-triggering case", () => {
  const mcp = buildMatrix().find((c) => c.mcp && !c.unsupported_reason);
  const skill = buildMatrix().find((c) => c.skill && !c.mcp && !c.unsupported_reason);
  const multi = buildMatrix().find((c) => c.topology === "multiple" && !c.mcp && !c.unsupported_reason);
  assert.ok(casesFor(mcp).some((c) => c.suffix === "mcp"));
  assert.ok(casesFor(skill).some((c) => c.suffix === "skill"));
  assert.ok(casesFor(multi).some((c) => c.suffix === "delegation"));
});

test("JSON case templates are filtered and interpolated before execution", () => {
  const mcp = buildMatrix().find((c) => c.mcp && !c.unsupported_reason);
  const testCase = casesFor(mcp, { mcp: { name: "fixture", prompt: "Call fixture_status with {}." } })
    .find((item) => item.suffix === "mcp");
  assert.deepEqual(testCase.messages, ["Call fixture_status with {}."]);
  assert.equal(testCase.reward.opts.name, "mcp_fixture_call");
});

test("case labels produce concise unique task IDs instead of configuration keys", () => {
  const config = buildMatrix().find((c) => c.skill && !c.mcp && c.topology === "single" && !c.unsupported_reason);
  const testCases = casesFor(config);
  assert.ok(testCases.every((testCase) => !testCase.id.includes(config.key)));
  assert.equal(new Set(testCases.map((testCase) => testCase.id)).size, testCases.length);
  assert.ok(testCases.some((testCase) => testCase.id === "Skill mounted and read"));
});

test("a plan selects semantic configuration dimensions and case files", () => {
  const plan = { name: "base-skill", configuration: { harness: "default", skill: true, mcp: false, topology: "single", sandbox: "opensandbox" }, case_files: ["base.json", "skill.json"] };
  const configurations = selectPlan({ configurations: buildMatrix().filter((c) => !c.unsupported_reason) }, plan);
  assert.equal(configurations.length, 2);
  assert.deepEqual(selectCases(casesFor(configurations[0]), plan).map((c) => c.source), ["base.json", "base.json", "base.json", "base.json", "base.json", "skill.json", "skill.json"]);
});

test("base-skill coverage plan spans every requested harness, model and sandbox", () => {
  const plan = {
    name: "base-skill-coverage",
    configuration: {
      harness: ["default", "deepagents", "strands"],
      model: ["azure-gpt-o4-mini", "azure-gpt-5.4-mini"],
      sandbox: ["opensandbox", "openshell"],
      topology: "single", skill: true, mcp: false,
    },
    case_files: ["base.json", "skill.json"],
  };
  const configurations = selectConfigurations(buildMatrix(), plan);
  assert.equal(configurations.length, 12);
  assert.equal(new Set(configurations.map((config) => config.harness)).size, 3);
  assert.equal(new Set(configurations.map((config) => config.model)).size, 2);
  assert.equal(new Set(configurations.map((config) => config.sandbox)).size, 2);
  assert.ok(configurations.every((config) => selectCases(casesFor(config), plan).length === 7));
});

test("a case-driven plan derives feature configuration from scenario requirements", () => {
  const plan = {
    name: "managed-agent-sandbox-lifecycle",
    execution_profile: {
      harness: "default",
      model: "azure-gpt-5.4-mini",
      sandbox: "opensandbox",
    },
    case_files: ["managed-agent-lifecycle.json"],
  };

  const executions = resolveCaseDrivenExecutions(buildMatrix(), CASE_TEMPLATES, plan);

  assert.equal(executions.length, 1);
  assert.deepEqual(
    {
      harness: executions[0].config.harness,
      model: executions[0].config.model,
      sandbox: executions[0].config.sandbox,
      topology: executions[0].config.topology,
      skill: executions[0].config.skill,
      mcp: executions[0].config.mcp,
    },
    {
      harness: "default",
      model: "azure-gpt-5.4-mini",
      sandbox: "opensandbox",
      topology: "single",
      skill: false,
      mcp: false,
    },
  );
  assert.deepEqual(executions[0].caseSuffixes, ["sandbox-repair-loop"]);
});
