import { describe, expect, it } from "vitest";
import { parseSkillRuntimeManifest } from "../../apps/agent/src/harness/skill-runtime";

describe("parseSkillRuntimeManifest", () => {
  it("turns an explicit requirements declaration into a required preparation plan", () => {
    expect(parseSkillRuntimeManifest(JSON.stringify({
      trusted: true,
      dependencies: {
        pip: ["pandas==2.2.3"],
        requirements_file: ["scripts/requirements.txt"],
      },
      healthcheck: ["python -c 'import pandas'"],
    }))).toEqual({
      plan: {
        required: true,
        trusted: true,
        pip: ["pandas==2.2.3"],
        npm: [],
        requirementsFiles: ["scripts/requirements.txt"],
        healthchecks: ["python -c 'import pandas'"],
      },
    });
  });

  it("rejects a requirements path outside the skill package", () => {
    expect(parseSkillRuntimeManifest(JSON.stringify({
      dependencies: { requirements_file: ["../requirements.txt"] },
    }))).toEqual({ error: "dependencies.requirements_file must contain skill-relative paths" });
  });

  it("requires an explicit trust declaration before accepting automatic dependency preparation", () => {
    expect(parseSkillRuntimeManifest(JSON.stringify({
      dependencies: { pip: ["pandas"] },
    }))).toEqual({ error: "automatic dependency preflight requires trusted: true" });
  });
});
