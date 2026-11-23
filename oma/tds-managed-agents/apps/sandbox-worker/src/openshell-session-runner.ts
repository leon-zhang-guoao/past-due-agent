import type {
  EnvironmentWorkData,
  PolledEnvironmentWork,
  SessionExecutionHandle,
  SessionExecutionRunner,
} from "@open-managed-agents/execution-plane";
import type {
  ManagedSandboxConnection,
  ManagedSandboxProvider,
} from "@open-managed-agents/sandbox";
import { collectSandboxOutput } from "./collect-output.js";

export interface OpenShellSessionRunnerOptions {
  provider: ManagedSandboxProvider;
  controlPlaneUrl: string;
  environmentKey: string;
  workerName: string;
  image: string;
  outputRoot?: string;
  maxOutputBytes?: number;
  command?: readonly [string, ...string[]];
}

/**
 * Provider-side session assignment runner.
 *
 * This code intentionally lives in sandbox-worker: the process that has the
 * OpenShell CLI and gateway access owns sandbox creation and attachment.
 * main-node only owns the Environment Work lease.
 */
export class OpenShellSessionRunner implements SessionExecutionRunner {
  constructor(private readonly options: OpenShellSessionRunnerOptions) {}

  async open(input: {
    work: PolledEnvironmentWork;
    workerId: string;
    signal: AbortSignal;
  }): Promise<SessionExecutionHandle> {
    if (input.work.data.type === "sandbox.create") {
      return this.openCreate({
        ...input,
        work: input.work as PolledEnvironmentWork & {
          data: Extract<EnvironmentWorkData, { type: "sandbox.create" }>;
        },
      });
    }
    if (
      input.work.data.type === "sandbox.exec" ||
      input.work.data.type === "sandbox.read_file" ||
      input.work.data.type === "sandbox.write_file" ||
      input.work.data.type === "sandbox.collect_output"
    ) {
      return this.openOperation({
        ...input,
        work: input.work as PolledEnvironmentWork & {
          data: Extract<
            EnvironmentWorkData,
            { type: "sandbox.exec" | "sandbox.read_file" | "sandbox.write_file" | "sandbox.collect_output" }
          >;
        },
      });
    }
    if (input.work.data.type === "sandbox.destroy") {
      return this.openDestroy({
        ...input,
        work: input.work as PolledEnvironmentWork & {
          data: Extract<EnvironmentWorkData, { type: "sandbox.destroy" }>;
        },
      });
    }
    const scope = {
      // Worker HTTP assignments deliberately do not disclose tenant ids.
      // OpenShell uses environment/session for its physical namespace; the
      // opaque tenant scope prevents accidental cross-environment reuse by a
      // future provider that includes the full scope in its handle.
      tenantId: `worker:${input.work.environment_id}`,
      environmentId: input.work.environment_id,
      sessionId: input.work.data.id,
    };
    const connection = await this.options.provider.create({
      ...scope,
      // A stable generation makes create idempotently reconnect to the same
      // OpenShell sandbox after worker/process replacement.
      generation: 1,
    });
    await reportSandbox(this.options, input.workerId, input.work.environment_id, {
      sandbox_id: connection.handle.sandbox_id,
      session_id: input.work.data.id,
      provider: connection.handle.provider,
      image: this.options.image,
      generation: connection.handle.generation,
      status: "running",
    });
    let pending = true;

    let closed = false;
    let executionFailed = false;
    const report = (status: "running" | "exited" | "failed") =>
      reportSandbox(this.options, input.workerId, input.work.environment_id, {
        sandbox_id: connection.handle.sandbox_id,
        session_id: input.work.data.id,
        provider: connection.handle.provider,
        image: this.options.image,
        generation: connection.handle.generation,
        status,
      });

    return {
      nextInput: async () => {
        if (!pending) return null;
        pending = false;
        return {
          id: input.work.id,
          type: "session.assignment",
          payload: input.work,
        };
      },
      runInput: async (_assignment, signal) => {
        try {
          if (!this.options.command) {
            throw new Error(
              "OMA_SANDBOX_COMMAND_JSON is required for OMA_WORKER_RUNNER=openshell to execute session assignments",
            );
          }
          await injectAssignment(connection, {
            work: input.work,
            workerId: input.workerId,
            controlPlaneUrl: this.options.controlPlaneUrl,
          });
          if (!connection.executor.execChecked) {
            throw new Error("OpenShell executor does not support checked execution");
          }
          await connection.executor.execChecked(
            renderCommand(this.options.command),
            { signal },
          );
        } catch (error) {
          executionFailed = true;
          const message = error instanceof Error ? error.message : String(error);
          await report("failed").catch(() => {});
          await reportWorkFailure(this.options, input.workerId, input.work.environment_id, input.work.id, input.work.data.id, {
            error: "sandbox_worker_execution_failed",
            message,
          }).catch(() => {});
          throw error;
        }
      },
      checkpoint: async () => {
        await this.options.provider.checkpoint({
          ...scope,
          handle: connection.handle,
          executor: connection.executor,
        });
      },
      close: async () => {
        if (closed) return;
        closed = true;
        try {
          await this.options.provider.destroy({
            ...scope,
            handle: connection.handle,
            executor: connection.executor,
          });
          await report(executionFailed ? "failed" : "exited");
        } catch (error) {
          await report("failed").catch(() => {});
          console.error(JSON.stringify({
            level: "error",
            message: "failed to destroy idle sandbox",
            sandbox_id: connection.handle.sandbox_id,
            error: error instanceof Error ? error.message : String(error),
          }));
        }
      },
    };
  }

  private async openCreate(input: {
    work: PolledEnvironmentWork & { data: Extract<EnvironmentWorkData, { type: "sandbox.create" }> };
    workerId: string;
    signal: AbortSignal;
  }): Promise<SessionExecutionHandle> {
    if (input.work.data.provider !== this.options.provider.name) {
      throw new Error(
        `Cannot create ${input.work.data.provider} sandbox with ${this.options.provider.name} worker`,
      );
    }
    const scope = {
      tenantId: `worker:${input.work.environment_id}`,
      environmentId: input.work.environment_id,
      sessionId: input.work.data.id,
    };
    let pending = true;
    return {
      nextInput: async () => {
        if (!pending) return null;
        pending = false;
        return { id: input.work.id, type: "sandbox.create", payload: input.work.data };
      },
      runInput: async () => {
        try {
          const connection = await this.options.provider.create({
            ...scope,
            generation: input.work.data.generation,
          });
          await reportSandbox(this.options, input.workerId, input.work.environment_id, {
            sandbox_id: connection.handle.sandbox_id,
            session_id: input.work.data.id,
            provider: connection.handle.provider,
            image: this.options.image,
            generation: connection.handle.generation,
            status: "running",
          });
          await reportSandboxOperationResult(this.options, input.workerId, input.work.environment_id, input.work.id, {
            session_id: input.work.data.id,
            ok: true,
            result: JSON.stringify({
              sandbox_id: connection.handle.sandbox_id,
              provider: connection.handle.provider,
              generation: connection.handle.generation,
            }),
          });
        } catch (error) {
          await reportSandboxOperationResult(this.options, input.workerId, input.work.environment_id, input.work.id, {
            session_id: input.work.data.id,
            ok: false,
            error: error instanceof Error ? error.message : String(error),
          }).catch(() => {});
          throw error;
        }
      },
      checkpoint: async () => {},
      close: async () => {},
    };
  }

  private async openOperation(input: {
    work: PolledEnvironmentWork & {
      data: Extract<
        EnvironmentWorkData,
        { type: "sandbox.exec" | "sandbox.read_file" | "sandbox.write_file" | "sandbox.collect_output" }
      >;
    };
    workerId: string;
    signal: AbortSignal;
  }): Promise<SessionExecutionHandle> {
    if (input.work.data.provider !== this.options.provider.name) {
      throw new Error(
        `Cannot operate ${input.work.data.provider} sandbox with ${this.options.provider.name} worker`,
      );
    }
    const scope = {
      tenantId: `worker:${input.work.environment_id}`,
      environmentId: input.work.environment_id,
      sessionId: input.work.data.id,
    };
    const handle = {
      provider: input.work.data.provider,
      sandbox_id: input.work.data.sandbox_id,
      generation: input.work.data.generation,
    };
    let pending = true;
    return {
      nextInput: async () => {
        if (!pending) return null;
        pending = false;
        return { id: input.work.id, type: input.work.data.type, payload: input.work.data };
      },
      runInput: async (_assignment, signal) => {
        try {
          const connection = await this.options.provider.attach({ ...scope, handle });
          const result = input.work.data.type === "sandbox.collect_output"
            ? await collectSandboxOutput({
                executor: connection.executor,
                root: this.options.outputRoot ?? "/sandbox/outputs",
                maxBytes: this.options.maxOutputBytes ?? 32 * 1024 * 1024,
                work: input.work as PolledEnvironmentWork & { data: Extract<EnvironmentWorkData, { type: "sandbox.collect_output" }> },
                workerId: input.workerId,
                workerName: this.options.workerName,
                environmentKey: this.options.environmentKey,
                controlPlaneUrl: this.options.controlPlaneUrl,
                signal,
              })
            : await runSandboxOperation(connection, input.work.data, signal);
          await reportSandboxOperationResult(this.options, input.workerId, input.work.environment_id, input.work.id, {
            session_id: input.work.data.id,
            ok: true,
            result,
          });
        } catch (error) {
          await reportSandboxOperationResult(this.options, input.workerId, input.work.environment_id, input.work.id, {
            session_id: input.work.data.id,
            ok: false,
            error: error instanceof Error ? error.message : String(error),
          }).catch(() => {});
          throw error;
        }
      },
      checkpoint: async () => {},
      close: async () => {},
    };
  }

  private async openDestroy(input: {
    work: PolledEnvironmentWork & { data: Extract<EnvironmentWorkData, { type: "sandbox.destroy" }> };
    workerId: string;
    signal: AbortSignal;
  }): Promise<SessionExecutionHandle> {
    if (input.work.data.provider !== this.options.provider.name) {
      throw new Error(
        `Cannot destroy ${input.work.data.provider} sandbox with ${this.options.provider.name} worker`,
      );
    }
    const scope = {
      tenantId: `worker:${input.work.environment_id}`,
      environmentId: input.work.environment_id,
      sessionId: input.work.data.id,
    };
    const handle = {
      provider: input.work.data.provider,
      sandbox_id: input.work.data.sandbox_id,
      generation: input.work.data.generation,
    };
    let pending = true;
    return {
      nextInput: async () => {
        if (!pending) return null;
        pending = false;
        return {
          id: input.work.id,
          type: "sandbox.destroy",
          payload: input.work.data,
        };
      },
      runInput: async () => {
        try {
          await this.options.provider.destroy({ ...scope, handle });
          await reportSandbox(this.options, input.workerId, input.work.environment_id, {
            sandbox_id: handle.sandbox_id,
            session_id: input.work.data.id,
            provider: handle.provider,
            image: this.options.image,
            generation: handle.generation,
            status: "exited",
          });
          if (input.work.data.operation_id) {
            await reportSandboxOperationResult(this.options, input.workerId, input.work.environment_id, input.work.id, {
              session_id: input.work.data.id,
              ok: true,
              result: "destroyed",
            });
          }
        } catch (error) {
          if (input.work.data.operation_id) {
            await reportSandboxOperationResult(this.options, input.workerId, input.work.environment_id, input.work.id, {
              session_id: input.work.data.id,
              ok: false,
              error: error instanceof Error ? error.message : String(error),
            }).catch(() => {});
          }
          throw error;
        }
      },
      checkpoint: async () => {},
      close: async () => {},
    };
  }
}

async function reportWorkFailure(
  options: Pick<OpenShellSessionRunnerOptions, "controlPlaneUrl" | "environmentKey" | "workerName">,
  workerId: string,
  environmentId: string,
  workId: string,
  sessionId: string,
  report: {
    error: string;
    message: string;
  },
): Promise<void> {
  const response = await fetchWorkerReport(
    `${options.controlPlaneUrl.replace(/\/+$/, "")}/v1/environments/${encodeURIComponent(environmentId)}/work/${encodeURIComponent(workId)}/failure`,
    {
      method: "POST",
      headers: workerRequestHeaders(options, workerId, {
        "content-type": "application/json",
      }),
      body: JSON.stringify({
        session_id: sessionId,
        error: report.error,
        message: report.message,
      }),
    },
  );
  if (!response.ok) {
    throw new Error(`Work failure report failed (${response.status}): ${await response.text()}`);
  }
}

async function reportSandboxOperationResult(
  options: Pick<OpenShellSessionRunnerOptions, "controlPlaneUrl" | "environmentKey" | "workerName">,
  workerId: string,
  environmentId: string,
  workId: string,
  report: {
    session_id: string;
    ok: boolean;
    result?: string;
    error?: string;
  },
): Promise<void> {
  const response = await fetchWorkerReport(
    `${options.controlPlaneUrl.replace(/\/+$/, "")}/v1/environments/${encodeURIComponent(environmentId)}/work/${encodeURIComponent(workId)}/result`,
    {
      method: "POST",
      headers: workerRequestHeaders(options, workerId, {
        "content-type": "application/json",
      }),
      body: JSON.stringify(report),
    },
  );
  if (!response.ok) {
    throw new Error(`Sandbox operation result report failed (${response.status}): ${await response.text()}`);
  }
}

async function reportSandbox(
  options: Pick<OpenShellSessionRunnerOptions, "controlPlaneUrl" | "environmentKey" | "workerName">,
  workerId: string,
  environmentId: string,
  report: {
    sandbox_id: string;
    session_id: string;
    provider: string;
    image: string;
    generation: number;
    status: "running" | "exited" | "failed";
  },
): Promise<void> {
  const response = await fetchWorkerReport(
    `${options.controlPlaneUrl.replace(/\/+$/, "")}/v1/environments/${encodeURIComponent(environmentId)}/sandboxes/report`,
    {
      method: "POST",
      headers: workerRequestHeaders(options, workerId, {
        "content-type": "application/json",
      }),
      body: JSON.stringify(report),
    },
  );
  if (!response.ok) {
    throw new Error(`Sandbox report failed (${response.status}): ${await response.text()}`);
  }
}

function workerRequestHeaders(
  options: Pick<OpenShellSessionRunnerOptions, "environmentKey" | "workerName">,
  workerId: string,
  extra?: Record<string, string>,
): Headers {
  const headers = new Headers(extra);
  headers.set("x-api-key", options.environmentKey);
  headers.set("anthropic-worker-id", workerId);
  headers.set("oma-worker-name", options.workerName);
  headers.set("anthropic-version", "2023-06-01");
  headers.set("anthropic-beta", "managed-agents-2026-04-01");
  headers.set("connection", "close");
  return headers;
}

async function fetchWorkerReport(
  url: string,
  init: RequestInit,
): Promise<Response> {
  try {
    return await fetch(url, init);
  } catch (error) {
    if (!isTransientSocketError(error)) throw error;
    return fetch(url, init);
  }
}

function isTransientSocketError(error: unknown): boolean {
  if (!(error instanceof Error) || error.message !== "fetch failed") return false;
  const cause = (error as Error & { cause?: unknown }).cause;
  if (!(cause instanceof Error)) return false;
  const code = (cause as Error & { code?: unknown }).code;
  return code === "UND_ERR_SOCKET" ||
    code === "ECONNRESET" ||
    code === "EPIPE" ||
    code === "ETIMEDOUT";
}

export function parseSandboxCommand(
  value: string | undefined,
): [string, ...string[]] | undefined {
  if (!value?.trim()) return undefined;
  const parsed = JSON.parse(value) as unknown;
  if (
    !Array.isArray(parsed) ||
    parsed.length === 0 ||
    parsed.some((entry) => typeof entry !== "string" || entry.length === 0)
  ) {
    throw new Error(
      "OMA_SANDBOX_COMMAND_JSON must be a non-empty JSON string array",
    );
  }
  return parsed as [string, ...string[]];
}

async function injectAssignment(
  connection: ManagedSandboxConnection,
  input: {
    work: PolledEnvironmentWork;
    workerId: string;
    controlPlaneUrl: string;
  },
): Promise<void> {
  if (!connection.executor.setEnvVars) {
    throw new Error(
      "OpenShell executor does not support assignment environment injection",
    );
  }
  await connection.executor.setEnvVars({
    OMA_BASE_URL: input.controlPlaneUrl,
    OMA_WORK_ID: input.work.id,
    OMA_WORK_SECRET: input.work.secret,
    OMA_SESSION_ID: input.work.data.id,
    OMA_ENVIRONMENT_ID: input.work.environment_id,
    OMA_WORKER_ID: input.workerId,
    OMA_WORK_JSON_BASE64: Buffer.from(
      JSON.stringify(input.work),
      "utf8",
    ).toString("base64"),
  });
}

function renderCommand(command: readonly [string, ...string[]]): string {
  return command.map(shellEscape).join(" ");
}

async function runSandboxOperation(
  connection: ManagedSandboxConnection,
  data: Extract<
    EnvironmentWorkData,
    { type: "sandbox.exec" | "sandbox.read_file" | "sandbox.write_file" }
  >,
  signal: AbortSignal,
): Promise<string> {
  if (data.type === "sandbox.exec") {
    if (connection.executor.execChecked) {
      return connection.executor.execChecked(data.command, {
        timeoutMs: data.timeout_ms,
        signal,
      });
    }
    return connection.executor.exec(data.command, data.timeout_ms);
  }
  if (data.type === "sandbox.read_file") {
    return connection.executor.readFile(data.path);
  }
  const bytes = new Uint8Array(Buffer.from(data.content_base64, "base64"));
  if (connection.executor.writeFileBytes) {
    return connection.executor.writeFileBytes(data.path, bytes);
  }
  return connection.executor.writeFile(data.path, new TextDecoder("utf-8").decode(bytes));
}

function shellEscape(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}
