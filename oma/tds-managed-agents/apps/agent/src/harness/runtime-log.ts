import { getLogger, isRootLoggerConfigured } from "@open-managed-agents/observability";
import { createCfLogger } from "@open-managed-agents/observability/logger/cf";

const logger = getLogger("agent-runtime");
const fallbackLogger = createCfLogger({ bindings: { service: "agent-runtime", module: "agent-runtime" } });

export function logAgentRuntime(
  level: "info" | "warn" | "error",
  op: string,
  msg: string,
  fields: Record<string, unknown> = {},
): void {
  const target = isRootLoggerConfigured() ? logger : fallbackLogger;
  target[level]({ op, ...fields }, msg);
}
