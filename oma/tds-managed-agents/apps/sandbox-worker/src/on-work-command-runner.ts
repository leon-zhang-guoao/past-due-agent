import { spawn, type ChildProcess } from "node:child_process";
import type {
  PolledEnvironmentWork,
  SessionExecutionHandle,
  SessionExecutionRunner,
} from "@open-managed-agents/execution-plane";

export class OnWorkCommandRunner implements SessionExecutionRunner {
  constructor(private readonly command: readonly [string, ...string[]]) {}

  async open(input: {
    work: PolledEnvironmentWork;
    workerId: string;
    signal: AbortSignal;
  }): Promise<SessionExecutionHandle> {
    let pending = true;
    let child: ChildProcess | null = null;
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
      runInput: async () => {
        child = spawn(this.command[0], this.command.slice(1), {
          env: {
            ...process.env,
            OMA_WORK_ID: input.work.id,
            OMA_WORK_SECRET: input.work.secret,
            OMA_SESSION_ID: input.work.data.id,
            OMA_ENVIRONMENT_ID: input.work.environment_id,
            OMA_WORKER_ID: input.workerId,
          },
          stdio: ["pipe", "inherit", "inherit"],
          windowsHide: true,
          shell: false,
        });
        const terminate = () => child?.kill("SIGTERM");
        input.signal.addEventListener("abort", terminate, { once: true });
        child.stdin?.end(JSON.stringify(input.work));
        try {
          const result = await waitForExit(child);
          if (result.code !== 0) {
            throw new Error(
              `on-work command exited ${result.code ?? result.signal ?? "unknown"}`,
            );
          }
        } finally {
          input.signal.removeEventListener("abort", terminate);
          child = null;
        }
      },
      // The on-work program owns the provider-specific checkpoint. This
      // outer runner owns only the work lease and process lifetime.
      checkpoint: async () => {},
      close: async () => {
        if (!child) return;
        child.kill("SIGTERM");
        child = null;
      },
    };
  }
}

export function parseOnWorkCommand(value: string | undefined): [string, ...string[]] {
  if (!value) {
    throw new Error(
      "OMA_ON_WORK_JSON is required and must be a JSON argv array, e.g. " +
        `'["openshell","session-run"]'`,
    );
  }
  const parsed = JSON.parse(value) as unknown;
  if (
    !Array.isArray(parsed) ||
    parsed.length === 0 ||
    parsed.some((entry) => typeof entry !== "string" || entry.length === 0)
  ) {
    throw new Error("OMA_ON_WORK_JSON must be a non-empty JSON string array");
  }
  return parsed as [string, ...string[]];
}

function waitForExit(
  child: ChildProcess,
): Promise<{ code: number | null; signal: NodeJS.Signals | null }> {
  return new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code, signal) => resolve({ code, signal }));
  });
}
