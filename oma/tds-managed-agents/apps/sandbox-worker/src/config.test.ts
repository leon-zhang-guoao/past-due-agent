import { describe, expect, it } from "vitest";
import { resolveWorkerConfig } from "./config.js";

describe("resolveWorkerConfig", () => {
  it("prefers the canonical environment worker key and keeps explicit worker ids", () => {
    const config = resolveWorkerConfig({
      OMA_BASE_URL: "http://127.0.0.1:8787",
      OMA_ENVIRONMENT_ID: "env_123",
      OMA_ENVIRONMENT_KEY: "oma_env_primary",
      OPENMA_ENVIRONMENT_KEY: "oma_env_alias",
      OMA_WORKER_ID: "worker-fixed",
    });

    expect(config).toMatchObject({
      baseUrl: "http://127.0.0.1:8787",
      environmentId: "env_123",
      environmentKey: "oma_env_primary",
      workerName: "worker-fixed",
      workerId: "worker-fixed",
    });
  });

  it("accepts OPENMA_ENVIRONMENT_KEY as a compatibility alias", () => {
    const config = resolveWorkerConfig(
      {
        OMA_BASE_URL: "http://127.0.0.1:8787",
        OMA_ENVIRONMENT_ID: "env_123",
        OPENMA_ENVIRONMENT_KEY: "oma_env_alias",
        OMA_WORKER_NAME: "sandbox-worker",
      },
      { randomId: () => "uuid-1" },
    );

    expect(config.environmentKey).toBe("oma_env_alias");
    expect(config.workerId).toBe("sandbox-worker:uuid-1");
  });

  it("builds a dynamic worker id from a stable worker name", () => {
    const config = resolveWorkerConfig(
      {
        OMA_BASE_URL: "http://127.0.0.1:8787",
        OMA_ENVIRONMENT_ID: "env_123",
        OMA_ENVIRONMENT_KEY: "oma_env_primary",
        OMA_WORKER_NAME: "sandbox-linux-01",
      },
      { randomId: () => "uuid-2" },
    );

    expect(config.workerName).toBe("sandbox-linux-01");
    expect(config.workerId).toBe("sandbox-linux-01:uuid-2");
  });

  it("fails closed when the environment worker key is missing", () => {
    expect(() =>
      resolveWorkerConfig({
        OMA_BASE_URL: "http://127.0.0.1:8787",
        OMA_ENVIRONMENT_ID: "env_123",
        OMA_WORKER_NAME: "sandbox-worker",
      })
    ).toThrow("OMA_ENVIRONMENT_KEY is required");
  });

  it("requires a stable worker name and generates the dynamic worker id", () => {
    const config = resolveWorkerConfig(
      {
        OMA_BASE_URL: "http://127.0.0.1:8787",
        OMA_ENVIRONMENT_ID: "env_123",
        OMA_ENVIRONMENT_KEY: "oma_env_primary",
        OMA_WORKER_NAME: "sandbox-linux-01",
      },
      { randomId: () => "uuid-3" },
    );

    expect(config.workerName).toBe("sandbox-linux-01");
    expect(config.workerId).toBe("sandbox-linux-01:uuid-3");
  });

  it("fails closed when the worker name is missing", () => {
    expect(() =>
      resolveWorkerConfig({
        OMA_BASE_URL: "http://127.0.0.1:8787",
        OMA_ENVIRONMENT_ID: "env_123",
        OMA_ENVIRONMENT_KEY: "oma_env_primary",
      }),
    ).toThrow("OMA_WORKER_NAME is required");
  });
});
