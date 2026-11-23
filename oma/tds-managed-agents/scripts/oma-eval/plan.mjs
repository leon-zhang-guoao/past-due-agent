/** Select runnable configurations and cases from a declarative plan file. */
export function selectPlan(manifest, plan) {
  return selectConfigurations(manifest.configurations, plan);
}

/** Select configurations before a manifest exists (used by prepare.mjs). */
export function selectConfigurations(configurations, plan) {
  validatePlan(plan);
  const selected = configurations.filter((config) => matches(config, plan.configuration ?? {}));
  if (selected.length === 0) throw new Error(`Plan ${plan.name} matched no configurations.`);
  return selected;
}

export function selectCases(cases, plan) {
  const selected = cases.filter((testCase) =>
    (!plan.case_files || plan.case_files.includes(testCase.source))
    && (!plan.case_suffixes || plan.case_suffixes.includes(testCase.suffix)));
  if (selected.length === 0) throw new Error(`Plan ${plan.name} matched no cases.`);
  return selected;
}

/** Resolve scenarios first, then derive only the configurations required to
 * execute them. Feature requirements belong to the Case; a Plan's execution
 * profile selects only deployment variations such as harness/model/sandbox. */
export function resolveCaseDrivenExecutions(configurations, cases, plan) {
  validatePlan(plan);
  if (!plan.execution_profile) throw new Error(`Plan ${plan.name} requires execution_profile for case-driven planning.`);
  const selectedCases = selectCases(cases, plan);
  const executions = new Map();
  for (const testCase of selectedCases) {
    const requirements = {
      topology: "single",
      skill: false,
      mcp: false,
      ...(testCase.requirements ?? {}),
    };
    const selectors = { ...plan.execution_profile, ...requirements };
    const matchesForCase = configurations.filter((config) => matches(config, selectors));
    if (matchesForCase.length === 0) throw new Error(`Case ${testCase.suffix} matched no compatible configuration.`);
    for (const config of matchesForCase) {
      const current = executions.get(config.key) ?? { config, caseSuffixes: [] };
      current.caseSuffixes.push(testCase.suffix);
      executions.set(config.key, current);
    }
  }
  return [...executions.values()];
}

function validatePlan(plan) {
  if (!plan || typeof plan !== "object" || typeof plan.name !== "string" || !plan.name) throw new Error("Plan requires a non-empty name.");
  if (plan.configuration !== undefined && (typeof plan.configuration !== "object" || Array.isArray(plan.configuration))) throw new Error("Plan configuration must be an object.");
  if (plan.execution_profile !== undefined && (typeof plan.execution_profile !== "object" || Array.isArray(plan.execution_profile))) throw new Error("Plan execution_profile must be an object.");
  for (const field of ["case_files", "case_suffixes"]) {
    if (plan[field] !== undefined && (!Array.isArray(plan[field]) || plan[field].some((value) => typeof value !== "string"))) throw new Error(`Plan ${field} must be an array of strings.`);
  }
}

function matches(config, selectors) {
  return Object.entries(selectors).every(([field, expected]) => (Array.isArray(expected) ? expected : [expected]).includes(config[field]));
}
