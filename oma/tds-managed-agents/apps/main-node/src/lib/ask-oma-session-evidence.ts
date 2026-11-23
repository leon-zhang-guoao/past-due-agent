import type { AgentConfig, SessionEvent } from "@open-managed-agents/shared";

export interface AskOmaSessionEvidence {
  schema_version: "oma.ask-oma-session-evidence.v1";
  session: { id: string; status: string; created_at: string; environment_id: string | null };
  agent_snapshot: AgentConfig | null;
  events: Array<{ ref: string; type: string; content: string }>;
  evidence_refs: string[];
  limitations: string[];
}

/** Deterministic session projection; never reloads the current mutable Agent. */
export function buildAskOmaSessionEvidence(input: {
  session: { id: string; status: string; created_at: string; environment_id: string | null; agent_snapshot: AgentConfig | null };
  events: Array<SessionEvent & { seq?: number }>;
}): AskOmaSessionEvidence {
  const visible = input.events.slice(-250).map((event, index) => {
    const ref = `session:${input.session.id}:event:${event.seq ?? index + 1}`;
    return { ref, type: event.type, content: eventContent(event) };
  });
  return {
    schema_version: "oma.ask-oma-session-evidence.v1",
    session: {
      id: input.session.id,
      status: input.session.status,
      created_at: input.session.created_at,
      environment_id: input.session.environment_id,
    },
    agent_snapshot: input.session.agent_snapshot,
    events: visible,
    evidence_refs: visible.map((event) => event.ref),
    limitations: input.events.length > visible.length ? [`session_events_omitted:${input.events.length - visible.length}`] : [],
  };
}

function eventContent(event: SessionEvent): string {
  const raw = event as SessionEvent & Record<string, unknown>;
  if (Array.isArray(raw.content)) {
    return raw.content
      .map((block) => typeof block === "object" && block && "text" in block ? String((block as { text?: unknown }).text ?? "") : "")
      .filter(Boolean).join("\n").slice(0, 4_000);
  }
  for (const key of ["error", "error_message", "message"]) {
    if (typeof raw[key] === "string") return String(raw[key]).slice(0, 4_000);
  }
  return "";
}
