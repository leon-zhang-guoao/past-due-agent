export interface WorkRunner {
  runOne(): Promise<boolean>;
}

export interface RunWorkerSlotOptions {
  worker: WorkRunner;
  workerId: string;
  shutdown: AbortSignal;
  idleDelayMs?: number;
  failureDelayMs?: number;
  onFailure: (input: { workerId: string; error: unknown }) => void;
}

/**
 * Keep each work slot independent: a stuck remote sandbox operation may hold
 * one slot, but it must not prevent the environment from serving other
 * Sessions through the remaining slots.
 */
export async function runWorkerSlot(options: RunWorkerSlotOptions): Promise<void> {
  const idleDelayMs = Math.max(1, options.idleDelayMs ?? 250);
  const failureDelayMs = Math.max(1, options.failureDelayMs ?? 1_000);
  while (!options.shutdown.aborted) {
    try {
      const handled = await options.worker.runOne();
      if (!handled) await delay(idleDelayMs, options.shutdown);
    } catch (error) {
      options.onFailure({ workerId: options.workerId, error });
      await delay(failureDelayMs, options.shutdown);
    }
  }
}

export function resolveWorkConcurrency(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === "") return 2;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return 2;
  return Math.max(1, Math.min(16, Math.floor(parsed)));
}

function delay(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => {
      clearTimeout(timer);
      resolve();
    }, { once: true });
  });
}
