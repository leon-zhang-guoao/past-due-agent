// @ts-nocheck
import { describe, expect, it, vi } from "vitest";
import { InMemoryEventLog } from "@open-managed-agents/event-log/memory";
import { SessionRegistry } from "../../apps/main-node/src/registry";

class FakeStatement {
  private args: unknown[] = [];

  constructor(
    private readonly sql: string,
    private readonly db: FakeSqlClient,
  ) {}

  bind(...args: unknown[]): FakeStatement {
    this.args = args;
    return this;
  }

  async all<T>(): Promise<{ results: T[] }> {
    if (this.sql.includes("FROM sessions WHERE status='running'")) {
      return {
        results: [
          {
            id: "sess-orphan",
            tenant_id: "tn-test",
          } as T,
        ],
      };
    }
    if (
      this.sql.includes("FROM sessions") &&
      this.sql.includes("WHERE id=? AND status='running'")
    ) {
      return {
        results: [
          {
            session_id: "sess-orphan",
            turn_id: "turn-orphan",
            turn_started_at: Date.now() - 1000,
          } as T,
        ],
      };
    }
    if (this.sql.includes("FROM session_streams")) {
      return { results: [] };
    }
    return { results: [] };
  }

  async first<T>(): Promise<T | null> {
    return null;
  }

  async run(): Promise<{ changes: number }> {
    this.db.runs.push({ sql: this.sql, args: this.args });
    return { changes: 1 };
  }
}

class FakeSqlClient {
  runs: Array<{ sql: string; args: unknown[] }> = [];

  prepare(sql: string): FakeStatement {
    return new FakeStatement(sql, this);
  }

  async batch<T>(statements: Array<Promise<T>>): Promise<T[]> {
    return Promise.all(statements);
  }
}

describe("SessionRegistry.bootstrap", () => {
  it("recovers orphan running sessions without acquiring a managed sandbox", async () => {
    const sql = new FakeSqlClient();
    const acquire = vi.fn(async () => {
      throw new Error("managed sandbox must not be acquired during bootstrap");
    });
    const buildSandbox = vi.fn(async () => {
      throw new Error("local sandbox must not be built during bootstrap");
    });
    const provision = vi.fn(async () => {});

    const registry = new SessionRegistry({
      sql,
      sqlDialect: "sqlite",
      hub: { publish: vi.fn() },
      agentsService: { get: vi.fn() },
      memoryService: { getStore: vi.fn() },
      sessionsService: {},
      filesService: {},
      filesBlob: {},
      sandboxOrchestrator: {
        capabilities: vi.fn(),
        provision,
        snapshotWorkspaceNow: vi.fn(),
        renewActivityTimeout: vi.fn(),
      },
      newEventLog: () => {
        const log = new InMemoryEventLog((event) => event);
        return Object.assign(log, {
          getEventsAsync: async () => log.getEvents(),
        });
      },
      buildSandbox,
      prepareSandbox: vi.fn(),
      managedSandboxes: {
        acquire,
        checkpoint: vi.fn(),
        release: vi.fn(),
        destroyForControlPlane: vi.fn(),
      },
      buildModel: vi.fn(),
      buildTools: vi.fn(),
      buildHarness: vi.fn(),
      buildHarnessContext: vi.fn(),
      sandboxWorkdirRoot: "/tmp/oma-test-sandboxes",
    });

    await expect(registry.bootstrap()).resolves.toBeUndefined();

    expect(acquire).not.toHaveBeenCalled();
    expect(buildSandbox).not.toHaveBeenCalled();
    expect(provision).not.toHaveBeenCalled();
    const idleRun = sql.runs.find((run) => run.args.includes("turn-orphan"));
    expect(idleRun?.sql).toContain("turn_id=NULL");
    expect(idleRun?.args).toEqual(
      expect.arrayContaining(["idle", "sess-orphan", "turn-orphan"]),
    );
  });
});
