// @generated — do not edit directly.
// Source: packages/api-types/src/ask-oma-builder.ts

/** A task match to a concrete, currently usable Workspace Agent version. */
export interface AskOmaBuilderAgentRecommendation {
  agent_id: string;
  name: string;
  version: number;
  reason: string;
  gaps: string[];
  prerequisites: string[];
  conditions_to_confirm: string[];
  /** An optional single-layer handoff to review before adding this Agent to a draft. */
  handoff?: {
    role: string;
    trigger: string;
    input: string;
    expected_output: string;
    on_failure: string;
  };
}

export interface AskOmaBuilderSummary {
  agent_name: string;
  business_goal: string;
  audience: string;
  inputs: string[];
  outputs: string[];
  constraints: string[];
  confirmed: string[];
  suggestions: string[];
  open_questions: string[];
  source_notes: string[];
  agent_recommendations: AskOmaBuilderAgentRecommendation[];
  skill_recommendations: Array<{ skill_id: string; reason: string }>;
  connection_recommendations: Array<{ connection_id: string; reason: string }>;
}

export interface AskOmaBuilderConversation {
  session_id: string;
  transcript: Array<{ role: "user" | "assistant"; text: string }>;
  summary: AskOmaBuilderSummary;
}

export interface AskOmaBuilderTurnResult extends AskOmaBuilderConversation {
  reply: string;
}

/** Existing task gaps and capability selections for an independent draft. */
export interface AskOmaBuilderDraftContext {
  task_gaps?: string[];
  selected_skill_ids?: string[];
  selected_connection_ids?: string[];
}

/** References to historical replies selected as context while editing an Agent. */
export interface AskOmaBuilderSessionEvidenceSelection {
  session_id: string;
  response_seq: number;
  include_response?: boolean;
  artifact_ids?: string[];
  include_trajectory?: boolean;
  include_feedback?: boolean;
}

export interface AskOmaBuilderAgentEditContext {
  mode: "edit";
  agent_id: string;
  current_draft: {
    name?: string;
    description?: string;
    business_instructions?: string;
    output_format?: string;
    harness?: string;
    model?: string;
    skills?: Array<{ type: string; skill_id: string }>;
    mcp_servers?: Array<{ name: string; type: string; url: string; allowed_tools?: string[]; denied_tools?: string[] }>;
    response_renderers?: Array<{ renderer: string; renderer_version?: string }>;
  };
}

export interface AskOmaBuilderTurnInput {
  message: string;
  file_ids?: string[];
  draft_context?: AskOmaBuilderDraftContext;
  session_evidence?: AskOmaBuilderSessionEvidenceSelection[];
  /** Present when this conversation is editing an existing Agent. */
  agent_context?: AskOmaBuilderAgentEditContext;
}

export interface StartAskOmaBuilderConversationInput extends AskOmaBuilderTurnInput {
}

export interface AskOmaBuilderAgentDraftPreview {
  source: { agent_id: string; version: number; name: string };
  draft: { name: string; description: string; system: string };
  /** Source capabilities to review and configure for the new Agent. */
  rebind: Array<{
    kind: "model" | "runtime" | "skill" | "mcp_connection" | "callable_agent" | "tool" | "notification" | "renderer" | "prompt";
    count: number;
  }>;
}
