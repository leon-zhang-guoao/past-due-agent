import { APICallError } from "ai";
import type { ModelRequestObserver } from "./model-request-observer";

export const MODEL_REQUEST_TIMEOUT_MS = 5 * 60_000;

type StreamPart = { type: string; error?: unknown };

export interface ModelStreamRetryPolicy {
  firstOutputMs: number;
  totalMs: number;
  backoffMs: number;
}

export async function* readModelStream<Part extends StreamPart, Result>(
  open: (signal?: AbortSignal) => { fullStream: AsyncIterable<Part>; steps: PromiseLike<Result> },
  options: {
    signal?: AbortSignal;
    observer?: ModelRequestObserver;
    hasOutput: (part: Part) => boolean;
    canRetryAfterOutput?: (part: Part) => boolean;
    retry?: ModelStreamRetryPolicy;
  },
): AsyncGenerator<Part, Result> {
  const { retry, signal, observer } = options;
  const budget = retry ? new AbortController() : undefined;
  const turnSignal = budget && signal ? AbortSignal.any([budget.signal, signal]) : budget?.signal ?? signal;
  const deadline = retry ? performance.now() + retry.totalMs : Infinity;
  const budgetTimer = retry && setTimeout(() => {
    budget?.abort(new DOMException("Model request exceeded its total timeout", "TimeoutError"));
  }, retry.totalMs);
  try {
    for (let attempt = 0; ; attempt++) {
      turnSignal?.throwIfAborted();
      const controller = retry ? new AbortController() : undefined;
      const attemptSignal = controller && turnSignal ? AbortSignal.any([controller.signal, turnSignal]) : turnSignal;
      const firstOutputTimer = controller && retry && attempt === 0 ? setTimeout(() => {
        controller.abort(new DOMException("Model request timed out before its first output", "TimeoutError"));
      }, retry.firstOutputMs) : undefined;
      let committed = false;
      let completed = false;
      let iterator: AsyncIterator<Part> | undefined;
      let cleanup: Promise<unknown> | undefined;
      observer?.start();
      try {
        const stream = open(attemptSignal);
        iterator = stream.fullStream[Symbol.asyncIterator]();
        // Only the overall deadline and caller cancellation interrupt this
        // wait. After the first-output timeout, require the pending read to
        // settle before considering a replacement request.
        for (let next = await waitForModelOperation(iterator.next(), turnSignal);
          !next.done; next = await waitForModelOperation(iterator.next(), turnSignal)) {
          attemptSignal?.throwIfAborted();
          const part = next.value;
          if (part.type === "error") throw normalizeStreamFailure(part.error);
          if (options.hasOutput(part)) {
            committed ||= !options.canRetryAfterOutput?.(part);
            clearTimeout(firstOutputTimer);
            observer?.firstToken();
          }
          if (part.type === "finish-step" || part.type === "finish") {
            committed = true;
            clearTimeout(firstOutputTimer);
          }
          yield part;
        }
        attemptSignal?.throwIfAborted();
        const steps = await waitForModelOperation(stream.steps, turnSignal);
        attemptSignal?.throwIfAborted();
        completed = true;
        return steps;
      } catch (error) {
        const failure = turnSignal?.aborted ? turnSignal.reason : attemptSignal?.aborted ? attemptSignal.reason : error;
        if (signal?.aborted) observer?.abort();
        else observer?.error(failure);
        if (!retry || attempt !== 0 || committed || turnSignal?.aborted ||
            !isRetryableTimeout(failure) ||
            deadline - performance.now() <= retry.backoffMs) {
          throw failure;
        }
      } finally {
        clearTimeout(firstOutputTimer);
        if (!completed) {
          controller?.abort();
          // An iterator may queue return() behind a stuck next(). Do not let
          // cleanup keep the caller waiting after the overall deadline.
          cleanup = Promise.resolve().then(() => iterator?.return?.());
          void cleanup.catch(() => {});
        }
      }
      if (cleanup) await waitForModelOperation(cleanup, turnSignal);
      await waitForRetry(retry.backoffMs, turnSignal);
    }
  } finally {
    clearTimeout(budgetTimer);
  }
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" ? value as Record<string, unknown> : undefined;
}

function errorIdentifier(value: unknown): string | undefined {
  return typeof value === "string" && /^[a-z][a-z0-9_]{0,63}$/i.test(value) ? value : undefined;
}

function normalizeStreamFailure(value: unknown): Error {
  if (value instanceof Error) return value;

  const envelope = asRecord(value);
  const response = asRecord(envelope?.response);
  const detail = asRecord(envelope?.error) ?? asRecord(response?.error) ?? envelope;
  const code = errorIdentifier(detail?.code) ?? errorIdentifier(detail?.type);
  const description = code === "context_length_exceeded"
    ? "Model provider reported that the request exceeded its context window"
    : code === "server_error" || code === "internal_server_error"
      ? "Model provider reported a server error in the response stream"
      : "Model response stream failed";
  const status = detail?.statusCode ?? envelope?.statusCode;
  const retryable = detail?.retryable ?? detail?.isRetryable ?? envelope?.retryable ?? envelope?.isRetryable;
  // Provider messages can echo request content. Only retain diagnostic fields
  // from plain stream errors before writing them to session events.
  return new Error(`${description}${code ? ` (${code})` : ""}`, {
    cause: {
      statusCode: typeof status === "number" && Number.isInteger(status) && status >= 400 && status <= 599 ? status : undefined,
      retryable: typeof retryable === "boolean" ? retryable : undefined,
    },
  });
}

function isRetryableTimeout(error: unknown): boolean {
  return (error instanceof Error && error.name === "TimeoutError") ||
    (APICallError.isInstance(error) && error.statusCode === 504 && error.isRetryable);
}

async function waitForModelOperation<T>(operation: PromiseLike<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return operation;
  let onAbort: (() => void) | undefined;
  const aborted = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(signal.reason);
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([operation, aborted]);
  } finally {
    if (onAbort) signal.removeEventListener("abort", onAbort);
  }
}

async function waitForRetry(ms: number, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  await new Promise<void>((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", abort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", abort, { once: true });
  });
}
