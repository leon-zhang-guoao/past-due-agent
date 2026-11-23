// @generated — do not edit directly.
// Source: packages/api-types/src/skill-references.ts

export type SkillConfigurationReference = {
  id: string;
  name: string | null;
  skill_version: string | null;
} & (
  | { kind: "agent"; agent_version: number; current: boolean; archived: boolean }
  | { kind: "session"; agent_version: number | null; status: string; archived: boolean }
);

export interface SkillReferencesPage {
  data: SkillConfigurationReference[];
  next_offset: number | null;
  /** Available to workspace admins and owners. */
  unattributed_retained_versions?: string[];
}
