// Package manifest types share the canonical portable Package contract.
export type {
  AgentModel, AgentPackageInput, AgentDefinition, CallableAgentHandoff, SkillReference, McpServerBinding,
  CredentialRequirement, AgentPackagePublication, PackageValidationIssue,
  PackageValidationResult,
} from "./generated/agent-packages.js";
import type { AgentPackageDraft as PortableDraft } from "./generated/agent-packages.js";

/** The public REST draft adds its authenticated creator to the portable value. */
export interface AgentPackageDraft extends PortableDraft {
  created_by: { type: "user" | "api_key" | "app" | "system"; id: string };
}
