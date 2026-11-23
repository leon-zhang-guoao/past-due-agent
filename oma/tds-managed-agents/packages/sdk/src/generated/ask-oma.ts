// @generated — do not edit directly.
// Source: packages/api-types/src/ask-oma.ts

export type AskOmaCapability = "workspace_resources" | "oma_knowledge";

export interface AskOmaRouteInput {
  question: string;
}

export type AskOmaRouteResponse =
  | { status: "routed"; destination: AskOmaCapability; confidence: number; model?: { id: string; provider: string; source: string } }
  | { status: "clarification_required"; candidates: AskOmaCapability[]; confidence: number; model?: { id: string; provider: string; source: string } };

export interface AskOmaReadInput {
  question: string;
  intent?: "explain" | "diagnose" | "evaluate" | "compare" | "inspect";
  file_ids?: string[];
}

export type AskOmaReadResponse =
  | { status: "completed"; session_id: string; answer: string; [key: string]: unknown }
  | { status: "accepted"; workflow_run_id: string; [key: string]: unknown }
  | { status: "selection_required" | "intent_not_available"; message?: string; [key: string]: unknown };
