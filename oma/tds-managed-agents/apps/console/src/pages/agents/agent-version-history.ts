import type { AgentRecord } from "../../types/agent";

/** The versions endpoint intentionally contains historical snapshots only.
 * Combine it with the live Agent record before displaying or comparing the
 * complete version chain. */
export function mergeAgentVersionHistory(
  historical: AgentRecord[],
  current: AgentRecord,
): AgentRecord[] {
  const byVersion = new Map(historical.map((version) => [version.version, version]));
  byVersion.set(current.version, current);
  return [...byVersion.values()].sort((a, b) => a.version - b.version);
}
