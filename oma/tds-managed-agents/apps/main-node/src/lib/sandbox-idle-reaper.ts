export interface SandboxIdleReaperOptions {
  graceMs: number;
  release(input: {
    sessionId: string;
    tenantId: string;
    environmentId: string;
    ownerToken: string;
  }): Promise<void>;
  destroy(input: {
    sessionId: string;
    tenantId: string;
    environmentId: string;
  }): Promise<void>;
  setTimer?: (callback: () => void, ms: number) => unknown;
  clearTimer?: (timer: unknown) => void;
  logger?: {
    warn(context: unknown, message: string): void;
    info?(context: unknown, message: string): void;
  };
}

interface PendingDestroy {
  timer: unknown;
  input: {
    sessionId: string;
    tenantId: string;
    environmentId: string;
  };
}

export class SandboxIdleReaper {
  private readonly pending = new Map<string, PendingDestroy>();
  private readonly setTimer: (callback: () => void, ms: number) => unknown;
  private readonly clearTimer: (timer: unknown) => void;

  constructor(private readonly options: SandboxIdleReaperOptions) {
    this.setTimer = options.setTimer ?? ((callback, ms) => setTimeout(callback, ms));
    this.clearTimer = options.clearTimer ?? ((timer) => clearTimeout(timer as NodeJS.Timeout));
  }

  cancel(sessionId: string): void {
    const pending = this.pending.get(sessionId);
    if (!pending) return;
    this.clearTimer(pending.timer);
    this.pending.delete(sessionId);
  }

  async releaseAfterTurn(input: {
    sessionId: string;
    tenantId: string;
    environmentId: string;
    ownerToken: string;
  }, destroy = this.options.destroy): Promise<void> {
    this.cancel(input.sessionId);
    await this.options.release(input);
    if (this.options.graceMs <= 0) {
      await destroy(input);
      return;
    }
    const destroyInput = {
      sessionId: input.sessionId,
      tenantId: input.tenantId,
      environmentId: input.environmentId,
    };
    const timer = this.setTimer(() => {
      this.pending.delete(input.sessionId);
      void destroy(destroyInput).catch((err) => {
        this.options.logger?.warn(
          { err, op: "sandbox_idle_destroy.failed", session_id: input.sessionId },
          "idle sandbox destroy failed",
        );
      });
    }, this.options.graceMs);
    this.pending.set(input.sessionId, { timer, input: destroyInput });
    this.options.logger?.info?.(
      { op: "sandbox_idle_destroy.scheduled", session_id: input.sessionId, grace_ms: this.options.graceMs },
      "scheduled idle sandbox destroy",
    );
  }

  async destroyNow(input: {
    sessionId: string;
    tenantId: string;
    environmentId: string;
  }): Promise<void> {
    this.cancel(input.sessionId);
    await this.options.destroy(input);
  }
}
