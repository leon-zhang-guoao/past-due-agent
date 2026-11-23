/**
 * Do not let a third-party harness SDK pin an OMA turn after its caller has
 * interrupted it. SDKs still receive the same AbortSignal; this race is the
 * platform-side backstop for SDKs that never settle their own promise.
 */
export function abortError(signal: AbortSignal): Error {
  const reason = signal.reason;
  const message = reason instanceof Error
    ? reason.message
    : typeof reason === "string" && reason.trim()
      ? reason
      : "harness operation interrupted";
  return Object.assign(new Error(message), { name: "AbortError" });
}

export function waitForAbort(signal: AbortSignal): Promise<never> {
  if (signal.aborted) return Promise.reject(abortError(signal));
  return new Promise<never>((_resolve, reject) => {
    signal.addEventListener("abort", () => reject(abortError(signal)), { once: true });
  });
}

export async function raceWithAbort<T>(operation: PromiseLike<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return await operation;
  return Promise.race([operation, waitForAbort(signal)]);
}
