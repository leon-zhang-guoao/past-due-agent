import { Link } from "react-router";
import { useApiQuery } from "../../lib/useApiQuery";

export function SessionAgentVersionStatus({ agentId, boundVersion, placement = "badge" }: {
  agentId: string;
  boundVersion?: number;
  placement?: "badge" | "panel";
}) {
  const { data: current } = useApiQuery<{ version: number }>(`/v1/agents/${encodeURIComponent(agentId)}`, undefined, { quiet: true, enabled: boundVersion !== undefined });
  if (boundVersion === undefined || !current || current.version <= boundVersion) return null;
  const newSessionPath = `/sessions?new=1&agent_id=${encodeURIComponent(agentId)}&agent_version=${current.version}`;
  if (placement === "panel") return <div className="rounded-md border border-info/40 bg-info-subtle px-3 py-2.5">
    <div className="text-xs font-semibold text-info">New version v{current.version} available</div>
    <p className="mt-1 text-xs text-fg-muted">This Session remains bound to v{boundVersion}. A new Session uses the updated Agent and starts without this conversation history.</p>
    <Link className="mt-2 inline-flex text-xs font-medium text-info hover:underline" to={newSessionPath}>Start a Session with v{current.version} →</Link>
  </div>;
  return <span className="rounded bg-info-subtle px-1.5 py-0.5 text-[10px] font-semibold text-info"
    title={`New version v${current.version} available. Open Agent details to review it.`}>New v{current.version}</span>;
}
