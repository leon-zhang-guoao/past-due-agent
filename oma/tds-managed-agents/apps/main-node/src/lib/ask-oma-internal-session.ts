/** Platform-owned Ask OMA sessions keep their platform model and no-tools
 * behavior, whether or not they use a sandbox. */
export function isInternalAskOmaSession(metadata: unknown): boolean {
  if (!metadata || typeof metadata !== "object") return false;
  const value = metadata as Record<string, unknown>;
  return value.internal === true && (
    value.ask_oma_diagnostic === true ||
    value.ask_oma_read === "explain" ||
    value.ask_oma_read === "inspect"
  );
}

export function isAskOmaTextBuilderAgent(agent: { id: string; metadata?: Record<string, unknown> }): boolean {
  return agent.metadata?.internal === true && agent.metadata.ask_oma_builder === true && (
    agent.id === "agent_internal_ask_oma_builder" ||
    agent.id === "agent_internal_ask_oma_builder_conversation"
  );
}

/** These document Agents use sandbox file tools that need no model credentials. */
export function isAskOmaDocumentAgent(agent: { id: string; metadata?: Record<string, unknown> }): boolean {
  return agent.metadata?.internal === true && (
    (agent.id === "agent_internal_ask_oma_document_builder" && agent.metadata.ask_oma_document_builder === true) ||
    (agent.id === "agent_internal_ask_oma_requirement_extractor" && agent.metadata.ask_oma_requirement_extraction === true)
  );
}
