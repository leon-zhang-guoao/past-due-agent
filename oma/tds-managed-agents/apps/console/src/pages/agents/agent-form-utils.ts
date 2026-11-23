export interface AgentSubmissionForm {
  harness: string;
  runtimeId: string;
  callableAgents: Array<{ type: "agent"; id: string; version: number }>;
}

export function validateAgentSubmission(form: AgentSubmissionForm): string | null {
  if (form.harness === "acp-proxy" && !form.runtimeId) {
    return "ACP Proxy agents need a local runtime.";
  }
  if (form.harness === "deepagents" && form.callableAgents.length > 0) {
    return "DeepAgents advanced beta uses its native task subagent and does not support OMA callable agents yet.";
  }
  return null;
}
