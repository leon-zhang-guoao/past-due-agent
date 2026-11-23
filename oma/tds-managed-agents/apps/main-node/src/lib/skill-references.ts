import type { SkillConfigurationReference, SkillReferencesPage } from "@open-managed-agents/api-types";
import { listAll, type KvStore } from "@open-managed-agents/kv-store";
import type { NodeResourceAccess } from "./resource-access.js";
import type { SqlClient } from "@open-managed-agents/sql-client";

interface ReferenceRow {
  kind: "agent" | "session";
  id: string;
  name: string | null;
  agent_version: string | number | null;
  skill_version: string | null;
  is_current: number;
  archived: number;
  status: string | null;
}

export function createSkillReferenceLookup(
  sql: SqlClient,
  dialect: "sqlite" | "postgres",
  kv: KvStore,
  access: NodeResourceAccess,
  authDisabled = false,
) {
  return async ({ tenantId, actor, skillId, offset }: {
    tenantId: string;
    actor?: { type: "user" | "api_key"; id: string };
    skillId: string;
    offset: number;
  }): Promise<SkillReferencesPage> => {
    const prefix = `t:${tenantId}:skillpin:${skillId}:`;
    const context = await access.context(tenantId, actor);
    const canInspectPins = authDisabled || context?.role === "admin" || context?.role === "owner";
    const retainedVersions = canInspectPins
      ? (await listAll(kv, prefix)).map((entry) => entry.name.slice(prefix.length))
      : undefined;
    return listSkillReferences(sql, dialect, {
      tenantId, skillId, offset, retainedVersions,
      canRead: await access.skillReferenceReader(tenantId, actor),
    });
  };
}

/** Read references from persisted configurations before applying caller visibility. */
async function readSkillReferenceRows(
  sql: SqlClient, dialect: "sqlite" | "postgres", tenantId: string, skillId: string,
): Promise<ReferenceRow[]> {
  const postgres = dialect === "postgres";
  const json = postgres ? "configuration::jsonb" : "CASE WHEN json_valid(configuration) THEN configuration ELSE '{}' END";
  const property = (key: string) => postgres ? `document ->> '${key}'` : `json_extract(document, '$.${key}')`;
  const skills = postgres
    ? "jsonb_array_elements(CASE WHEN jsonb_typeof(document -> 'skills') = 'array' THEN document -> 'skills' ELSE '[]'::jsonb END) AS binding(value)"
    : "json_each(CASE WHEN json_type(document, '$.skills') = 'array' THEN json_extract(document, '$.skills') ELSE '[]' END) AS binding";
  const skillProperty = (key: string) => postgres
    ? `binding.value ->> '${key}'`
    : `json_extract(CASE WHEN binding.type = 'object' THEN binding.value ELSE '{}' END, '$.${key}')`;
  const query = `
    WITH configurations AS (
      SELECT 'agent' AS kind, id, config AS configuration, CAST(version AS TEXT) AS agent_version,
             1 AS is_current, archived_at, NULL AS title, NULL AS status
      FROM agents WHERE tenant_id = ?
      UNION ALL
      SELECT 'agent', a.id, v.snapshot, CAST(v.version AS TEXT), 0, a.archived_at, NULL, NULL
      FROM agent_versions v JOIN agents a ON a.id = v.agent_id AND a.tenant_id = v.tenant_id
      WHERE v.tenant_id = ? AND v.version <> a.version
      UNION ALL
      SELECT 'session', id, agent_snapshot, NULL, 0, archived_at, title, status
      FROM sessions WHERE tenant_id = ? AND agent_snapshot IS NOT NULL
    ), documents AS (
      SELECT *, ${json} AS document FROM configurations
    )
    SELECT DISTINCT kind, documents.id AS id,
           CASE WHEN kind = 'agent' THEN ${property("name")} ELSE title END AS name,
           COALESCE(agent_version, CAST(${property("version")} AS TEXT)) AS agent_version,
           CAST(NULLIF(${skillProperty("version")}, 'latest') AS TEXT) AS skill_version,
           is_current, CASE WHEN archived_at IS NULL THEN 0 ELSE 1 END AS archived, status
    FROM documents CROSS JOIN ${skills}
    WHERE ${skillProperty("skill_id")} = ?
    ORDER BY kind, id, agent_version, skill_version
  `;
  const { results = [] } = await sql.prepare(query).bind(tenantId, tenantId, tenantId, skillId).all<ReferenceRow>();
  return results;
}

export function createSkillDeletionCheck(sql: SqlClient, dialect: "sqlite" | "postgres") {
  return async (tenantId: string, skillId: string): Promise<boolean> =>
    (await readSkillReferenceRows(sql, dialect, tenantId, skillId)).length > 0;
}

/** Read references from the persisted configurations, including historical snapshots. */
async function listSkillReferences(
  sql: SqlClient,
  dialect: "sqlite" | "postgres",
  { tenantId, skillId, offset, canRead, retainedVersions }: {
    tenantId: string;
    skillId: string;
    offset: number;
    retainedVersions?: readonly string[];
    canRead: (kind: SkillConfigurationReference["kind"], id: string) => Promise<boolean>;
  },
): Promise<SkillReferencesPage> {
  const results = await readSkillReferenceRows(sql, dialect, tenantId, skillId);
  const data: SkillConfigurationReference[] = [];
  const page: SkillReferencesPage = { data, next_offset: null };
  if (retainedVersions) {
    const attributed = new Set(results.map((row) => row.skill_version));
    page.unattributed_retained_versions = retainedVersions.filter((version) => !attributed.has(version));
  }
  const permission = new Map<string, boolean>();
  const pageSize = 50;
  let visible = 0;
  for (const row of results) {
    const key = `${row.kind}:${row.id}`;
    let allowed = permission.get(key);
    if (allowed === undefined) {
      allowed = await canRead(row.kind, row.id);
      permission.set(key, allowed);
    }
    if (!allowed) continue;
    visible += 1;
    if (visible <= offset) continue;
    if (data.length === pageSize) {
      page.next_offset = offset + pageSize;
      break;
    }

    const base = { id: row.id, name: row.name, skill_version: row.skill_version, archived: !!row.archived };
    if (row.kind === "agent") {
      data.push({ ...base, kind: "agent", agent_version: Number(row.agent_version), current: !!row.is_current });
    } else {
      const version = Number(row.agent_version);
      data.push({
        ...base, kind: "session", status: row.status ?? "unknown",
        agent_version: Number.isSafeInteger(version) && version > 0 ? version : null,
      });
    }
  }
  return page;
}
