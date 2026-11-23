#!/usr/bin/env node

import {
  HttpEnvironmentWorkClient,
  SessionExecutionWorker,
} from "@open-managed-agents/execution-plane";
import {
  OnWorkCommandRunner,
  parseOnWorkCommand,
} from "./on-work-command-runner.js";
import { resolveWorkerConfig } from "./config.js";
import { buildWorkerCapabilityReport } from "./capabilities.js";
import { workerDnsDeclaration } from "./sandbox-dns.js";
import {
  createSandboxRuntimeRunner,
  requiredProvider,
} from "./runtime-adapter.js";
import { resolveWorkConcurrency, runWorkerSlot } from "./worker-slots.js";
import { resolveWorkerWorkTypes } from "./work-types.js";
import {
  WorkerLeaseWatchdog,
  resolveWorkWatchdogStallMs,
} from "./worker-lease-watchdog.js";

const config = resolveWorkerConfig(process.env);
const capabilityReport = buildWorkerCapabilityReport(process.env);
const dnsDeclaration = workerDnsDeclaration(process.env);
const provider = requiredProvider(process.env);
const workTypes = resolveWorkerWorkTypes({
  provider,
  runner: (process.env.OMA_WORKER_RUNNER ?? provider).trim(),
  configured: process.env.OMA_WORK_TYPES,
});
const workerConcurrency = resolveWorkConcurrency(process.env.OMA_WORK_CONCURRENCY);
const workWatchdogStallMs = resolveWorkWatchdogStallMs(
  process.env.OMA_WORK_WATCHDOG_STALL_MS,
);
const shutdown = new AbortController();
const watchdog = new WorkerLeaseWatchdog({
  stallMs: workWatchdogStallMs,
  onStalled: ({ workerId, workId, stalledForMs }) => {
    console.error(JSON.stringify({
      level: "error",
      message: "sandbox worker lease watchdog stalled",
      worker_id: workerId,
      work_id: workId,
      stalled_for_ms: stalledForMs,
    }));
    shutdown.abort("lease watchdog stalled");
    // A stopped event loop cannot reliably unwind a hung SDK operation. Let
    // systemd/container supervision replace this process; leases are then
    // recovered by their normal expiry path.
    setTimeout(() => process.exit(1), 1_000).unref();
  },
});

function createWorker(workerId: string): SessionExecutionWorker {
  return new SessionExecutionWorker({
    client: new HttpEnvironmentWorkClient({
      baseUrl: config.baseUrl,
      environmentId: config.environmentId,
      environmentKey: config.environmentKey,
      workerName: config.workerName,
      pollBlockMs: Number(process.env.OMA_WORK_POLL_BLOCK_MS ?? 1),
      reclaimOlderThanMs: Number(process.env.OMA_WORK_RECLAIM_MS ?? 5_000),
      workerCapabilityFingerprint: capabilityReport.fingerprint,
      workerCapabilitiesHeader: capabilityReport.header,
      workerDnsHeader: dnsDeclaration ? Buffer.from(JSON.stringify(dnsDeclaration)).toString("base64url") : undefined,
    }),
    runner: buildRunner(),
    workerId,
    maxIdleMs: 0,
    openTimeoutMs: Number(process.env.OMA_WORK_OPEN_TIMEOUT_MS ?? 180_000),
    heartbeatIntervalMs: Number(
      process.env.OMA_WORK_HEARTBEAT_INTERVAL_MS ?? 2_000,
    ),
    leaseTtlSeconds: Number(process.env.OMA_WORK_LEASE_TTL_SECONDS ?? 60),
    workTypes,
    onProgress: (progress) => {
      watchdog.observe(workerId, progress);
      console.log(JSON.stringify({
        level: "debug",
        message: "session assignment progress",
        worker_name: config.workerName,
        worker_id: workerId,
        ...progress,
      }));
    },
  });
}

process.once("SIGINT", () => shutdown.abort("SIGINT"));
process.once("SIGTERM", () => shutdown.abort("SIGTERM"));
const stopWatchdog = watchdog.start();

console.log(
  JSON.stringify({
    level: "info",
    message: "sandbox worker started",
    worker_name: config.workerName,
    worker_id: config.workerId,
    work_concurrency: workerConcurrency,
    environment_id: config.environmentId,
    control_plane: config.baseUrl,
    work_poll_url: `${config.baseUrl.replace(/\/+$/, "")}/v1/environments/${encodeURIComponent(config.environmentId)}/work/poll`,
    work_types: workTypes,
    capability_fingerprint: capabilityReport.fingerprint,
    capabilities: capabilityReport.capabilities,
  }),
);

await Promise.all(
  Array.from({ length: workerConcurrency }, (_, index) => {
    const workerId = workerConcurrency === 1
      ? config.workerId
      : `${config.workerId}:${index + 1}`;
    return runWorkerSlot({
      worker: createWorker(workerId),
      workerId,
      shutdown: shutdown.signal,
      onFailure: ({ workerId: failedWorkerId, error }) => {
        console.error(
          JSON.stringify({
            level: "error",
            message: "session assignment failed",
            worker_id: failedWorkerId,
            error: describeError(error),
          }),
        );
      },
    });
  }),
);
stopWatchdog();

function buildRunner() {
  const provider = requiredProvider(process.env);
  const mode = (process.env.OMA_WORKER_RUNNER ?? provider).trim();
  if (mode === "host-command") {
    return new OnWorkCommandRunner(
      parseOnWorkCommand(process.env.OMA_ON_WORK_JSON),
    );
  }
  if (mode !== "openshell" && mode !== "opensandbox") {
    throw new Error(
      `OMA_WORKER_RUNNER=${mode} is invalid; expected openshell|opensandbox|host-command`,
    );
  }
  if (process.env.OMA_ON_WORK_JSON?.trim()) {
    throw new Error(
      "OMA_ON_WORK_JSON requires OMA_WORKER_RUNNER=host-command",
    );
  }
  if (provider !== mode) {
    throw new Error(
      `OMA_WORKER_RUNNER=${mode} requires SANDBOX_PROVIDER=${mode}; got ${provider}`,
    );
  }
  return createSandboxRuntimeRunner({ env: process.env, worker: config }).runner;
}

function describeError(error: unknown): Record<string, unknown> {
  if (!(error instanceof Error)) return { message: String(error) };
  const cause = (error as Error & { cause?: unknown }).cause;
  const out: Record<string, unknown> = {
    name: error.name,
    message: error.message,
    stack: error.stack,
  };
  if (cause instanceof Error) {
    out.cause = {
      name: cause.name,
      message: cause.message,
      stack: cause.stack,
      code: (cause as Error & { code?: unknown }).code,
      errno: (cause as Error & { errno?: unknown }).errno,
      syscall: (cause as Error & { syscall?: unknown }).syscall,
      address: (cause as Error & { address?: unknown }).address,
      port: (cause as Error & { port?: unknown }).port,
    };
  } else if (cause !== undefined) {
    out.cause = cause;
  }
  return out;
}
