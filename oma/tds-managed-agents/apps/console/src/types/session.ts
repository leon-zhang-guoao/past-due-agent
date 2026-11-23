/**
 * Console-side Session list/detail row. Differs from
 * `@open-managed-agents/api-types`' `SessionMeta` (wire-format) — the
 * list endpoint returns `agent: {id, version}` rather than `agent_id`
 * + `agent_version`, and `title` may be null.
 *
 * Lifted out of SessionsList.tsx so SessionDetail and other consumers
 * can share the shape instead of redefining their own.
 */
import type { ResourceAccessFields } from "../hooks/useResourcePermissions";
export interface SessionRecord extends ResourceAccessFields {
  read_only?: boolean;
  id: string;
  title?: string | null;
  agent: {
    id: string;
    version: number;
    name?: string;
    harness?: string;
    model?: { id?: string };
  };
  environment_id: string;
  status?: string;
  is_queued?: boolean;
  created_at: string;
  updated_at?: string | null;
  archived_at?: string;
  terminated_at?: string | null;
  metadata?: Record<string, unknown>;
  created_by?: { type: string; id: string; name?: string; email?: string };
}
