import { randomUUID } from "node:crypto";

export interface SandboxWorkerConfig {
  baseUrl: string;
  environmentId: string;
  environmentKey: string;
  workerName: string;
  workerId: string;
}

export function resolveWorkerConfig(
  env: NodeJS.ProcessEnv,
  options?: { randomId?: () => string },
): SandboxWorkerConfig {
  const explicitWorkerName = firstNonEmpty(env.OMA_WORKER_NAME);
  const explicitWorkerId = firstNonEmpty(env.OMA_WORKER_ID);
  if (!explicitWorkerName) {
    throw new Error(
      "OMA_WORKER_NAME is required for sandbox-worker (OMA_WORKER_ID remains optional and is generated automatically)",
    );
  }
  const workerName = explicitWorkerName ?? workerNameFromId(explicitWorkerId!);
  return {
    baseUrl: required(env, "OMA_BASE_URL"),
    environmentId: required(env, "OMA_ENVIRONMENT_ID"),
    environmentKey: resolveEnvironmentKey(env),
    workerName,
    workerId: firstNonEmpty(
      env.OMA_WORKER_ID,
      `${workerName}:${(options?.randomId ?? randomUUID)()}`,
    )!,
  };
}

function workerNameFromId(workerId: string): string {
  const index = workerId.indexOf(":");
  return index > 0 ? workerId.slice(0, index) : workerId;
}

function resolveEnvironmentKey(env: NodeJS.ProcessEnv): string {
  const value = firstNonEmpty(
    env.OMA_ENVIRONMENT_KEY,
    env.OPENMA_ENVIRONMENT_KEY,
  );
  if (!value) {
    throw new Error(
      "OMA_ENVIRONMENT_KEY is required (OPENMA_ENVIRONMENT_KEY is accepted as a compatibility alias)",
    );
  }
  return value;
}

function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = firstNonEmpty(env[name]);
  if (!value) throw new Error(`${name} is required`);
  return value;
}

function firstNonEmpty(...values: Array<string | undefined>): string | undefined {
  for (const value of values) {
    const trimmed = value?.trim();
    if (trimmed) return trimmed;
  }
  return undefined;
}
