import type { LanguageModel } from "ai";
import { createModelRequestObserver } from "./model-request-observer";
import type { HarnessRuntime } from "../interface";

type ModelCallResult = {
  text?: string;
  finishReason?: string;
  usage?: {
    inputTokens?: number;
    outputTokens?: number;
    inputTokenDetails?: { cacheReadTokens?: number; cacheWriteTokens?: number };
  };
  response?: { id?: string };
};

/** Runs one Session helper model call and pairs it with the shared request span. */
export async function runObservedModelCall<T extends ModelCallResult>(input: {
  runtime: Pick<HarnessRuntime, "broadcast">;
  sessionId?: string;
  model: LanguageModel | { modelId?: string; provider?: string };
  operation: string;
  run: () => Promise<T>;
  signal?: AbortSignal;
  now?: () => number;
  log?: (level: "info" | "warn", fields: Record<string, unknown>, message: string) => void;
}): Promise<T> {
  const model = input.model as { modelId?: string; provider?: string };
  const observer = createModelRequestObserver(input.runtime, model.modelId ?? "unknown", {
    sessionId: input.sessionId,
    provider: model.provider,
    operation: input.operation,
    now: input.now,
    log: input.log,
  });
  const abort = () => {
    const reason = input.signal?.reason as { name?: unknown } | undefined;
    if (reason?.name === "TimeoutError") observer.error(input.signal?.reason);
    else observer.abort();
  };
  input.signal?.addEventListener("abort", abort, { once: true });
  observer.start();
  try {
    const result = await input.run();
    observer.end({
      finishReason: result.finishReason,
      inputTokens: result.usage?.inputTokens,
      outputTokens: result.usage?.outputTokens,
      cacheReadInputTokens: result.usage?.inputTokenDetails?.cacheReadTokens,
      cacheCreationInputTokens: result.usage?.inputTokenDetails?.cacheWriteTokens,
      finalTextLength: result.text?.length,
      providerResponseId: result.response?.id,
    });
    return result;
  } catch (error) {
    if (input.signal?.aborted && (input.signal.reason as { name?: unknown } | undefined)?.name === "TimeoutError") {
      observer.error(input.signal.reason);
    } else if (input.signal?.aborted) observer.abort();
    else observer.error(error);
    throw error;
  } finally {
    input.signal?.removeEventListener("abort", abort);
  }
}
