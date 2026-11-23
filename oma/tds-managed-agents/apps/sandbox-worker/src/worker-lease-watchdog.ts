export type WatchedProgress = {
  phase: "assignment_acknowledged" | "assignment_released" | string;
  workId: string;
};

export interface WorkerLeaseWatchdogOptions {
  stallMs: number;
  checkIntervalMs?: number;
  now?: () => number;
  onStalled: (input: { workerId: string; workId: string; stalledForMs: number }) => void;
}

/**
 * Detects an external worker that has claimed a work lease but then stops
 * reporting heartbeats or progress. Recovery itself is intentionally left to
 * the host supervisor: terminating this process fences all of its leases and
 * lets the control plane reclaim them after their TTL.
 */
export class WorkerLeaseWatchdog {
  private readonly active = new Map<string, { workId: string; lastProgressAt: number }>();
  private readonly now: () => number;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly options: WorkerLeaseWatchdogOptions) {
    this.now = options.now ?? Date.now;
  }

  observe(workerId: string, progress: WatchedProgress): void {
    if (progress.phase === "assignment_released") {
      this.active.delete(workerId);
      return;
    }
    this.active.set(workerId, { workId: progress.workId, lastProgressAt: this.now() });
  }

  start(): () => void {
    if (this.timer || this.options.stallMs <= 0) return () => this.stop();
    const intervalMs = Math.max(250, Math.min(
      this.options.checkIntervalMs ?? 5_000,
      Math.max(250, Math.floor(this.options.stallMs / 2)),
    ));
    this.timer = setInterval(() => this.check(), intervalMs);
    return () => this.stop();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  check(): void {
    if (this.options.stallMs <= 0) return;
    const now = this.now();
    for (const [workerId, active] of this.active) {
      const stalledForMs = now - active.lastProgressAt;
      if (stalledForMs < this.options.stallMs) continue;
      this.active.delete(workerId);
      this.options.onStalled({ workerId, workId: active.workId, stalledForMs });
    }
  }
}

export function resolveWorkWatchdogStallMs(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === "") return 120_000;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return 120_000;
  return Math.max(0, Math.min(60 * 60_000, Math.floor(parsed)));
}
