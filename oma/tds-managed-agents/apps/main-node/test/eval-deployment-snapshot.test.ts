import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

interface ProcessHandle {
  child: ChildProcess;
  port: number;
  logBuf: string[];
}

const REPO_ROOT = resolve(__dirname, "../../..");
const MAIN_NODE_ENTRY = join(REPO_ROOT, "apps/main-node/src/index.ts");
const TSX_LOADER = pathToFileURL(
  join(REPO_ROOT, "apps/main-node/node_modules/tsx/dist/loader.mjs"),
).href;

describe("main-node Eval Runs deployment snapshots", () => {
  let dataDir: string;
  let handle: ProcessHandle | null = null;

  beforeEach(() => {
    dataDir = join(tmpdir(), `oma-test-eval-snapshot-${randomBytes(6).toString("hex")}`);
    mkdirSync(dataDir, { recursive: true });
  });

  afterEach(async () => {
    if (handle) await killHard(handle).catch(() => {});
    handle = null;
    rmSync(dataDir, { recursive: true, force: true });
  });

  it.each(["/v1/evals", "/v1/oma/evals"])(
    "%s records the selected Environment in its deployment snapshot",
    async (evalsBase) => {
      handle ??= await startMainNode(dataDir);
      const base = `http://localhost:${handle.port}/v1`;
      const agent = await createAgent(base);
      const environment = await createEnvironment(base);

      const created = await fetch(`http://localhost:${handle.port}${evalsBase}/runs`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          agent_id: agent.id,
          environment_id: environment.id,
          tasks: [{ id: "snapshot", messages: ["hello"] }],
        }),
      });
      expect(created.status).toBe(200);
      const { run_id } = (await created.json()) as { run_id: string };

      const response = await fetch(`http://localhost:${handle.port}${evalsBase}/runs/${run_id}`);
      expect(response.status).toBe(200);
      const run = (await response.json()) as {
        target_snapshot: {
          environment: { id: string; sandbox: { provider: string; image: string; policy: string } | null };
          provenance: { missing: string[] };
        };
      };
      expect(run.target_snapshot.environment).toEqual({
        id: environment.id,
        sandbox: { provider: "test", image: "oma/test:1", policy: "isolated" },
      });
      expect(run.target_snapshot.provenance.missing).not.toContain("environment_configuration");
    },
    60_000,
  );
});

async function createAgent(base: string): Promise<{ id: string }> {
  const response = await fetch(`${base}/agents`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      name: "Eval Snapshot Agent",
      model: "claude-sonnet-4-6",
      system: "You are helpful.",
      tools: [{ type: "agent_toolset_20260401" }],
    }),
  });
  expect(response.status).toBe(201);
  return response.json() as Promise<{ id: string }>;
}

async function createEnvironment(base: string): Promise<{ id: string }> {
  const response = await fetch(`${base}/environments`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      name: "Eval Snapshot Environment",
      config: {
        type: "cloud",
        sandbox: { provider: "test", image: "oma/test:1", policy: "isolated" },
      },
    }),
  });
  expect(response.status).toBe(201);
  return response.json() as Promise<{ id: string }>;
}

async function startMainNode(dataDir: string): Promise<ProcessHandle> {
  const port = await pickPort();
  const child = spawn(process.execPath, ["--import", TSX_LOADER, MAIN_NODE_ENTRY], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      DATABASE_PATH: join(dataDir, "oma.db"),
      AUTH_DATABASE_PATH: join(dataDir, "auth.db"),
      SANDBOX_WORKDIR: join(dataDir, "sandboxes"),
      MEMORY_BLOB_DIR: join(dataDir, "memory-blobs"),
      FILES_BLOB_DIR: join(dataDir, "files-blobs"),
      SESSION_OUTPUTS_DIR: join(dataDir, "outputs"),
      AUTH_DISABLED: "1",
      BETTER_AUTH_SECRET: "test-secret-only-for-vitest",
      NODE_ENV: "test",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const logBuf: string[] = [];
  child.stdout?.on("data", (chunk: Buffer) => logBuf.push(chunk.toString()));
  child.stderr?.on("data", (chunk: Buffer) => logBuf.push(chunk.toString()));
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    try {
      if ((await fetch(`http://localhost:${port}/health`)).ok) return { child, port, logBuf };
    } catch {
      // Server is still starting.
    }
    await sleep(200);
  }
  child.kill("SIGKILL");
  throw new Error(`main-node did not start. Logs:\n${logBuf.join("")}`);
}

function killHard(handle: ProcessHandle): Promise<void> {
  return new Promise((resolve) => {
    if (handle.child.exitCode !== null) return resolve();
    handle.child.once("exit", () => resolve());
    handle.child.kill("SIGKILL");
  });
}

function pickPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") return reject(new Error("could not pick port"));
      server.close(() => resolve(address.port));
    });
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
