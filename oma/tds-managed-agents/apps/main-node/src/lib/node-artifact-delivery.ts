import type { CollectedSessionArtifact, SessionArtifactDelivery } from "@open-managed-agents/http-routes";
import { isWorkspaceArtifactRelativePath } from "@open-managed-agents/http-routes";
import type { SqlClient } from "@open-managed-agents/sql-client";
import type { OutputCollectionScope } from "./node-output-collections.js";

import { ensureBundleColumn, type ArtifactBundleDeclaration } from "./node-artifact-bundles.js";

type SessionScope = Omit<OutputCollectionScope, "sandboxId" | "generation">;
export interface WorkspaceOutputEntry {
  relative_path: string;
  size_bytes: number;
  fingerprint?: string;
  error?: string;
}
export interface BundleDeliveryCandidate {
  responseSeq: number;
  declaration: ArtifactBundleDeclaration;
  artifactId: string | null;
}
interface DeliveryRow {
  response_seq: number;
  path: string;
  size_bytes: number | null;
  fingerprint: string | null;
  artifact_id: string | null;
  error: string | null;
  declared: number;
  bundle_json: string | null;
  generation: number;
  sandbox_id: string;
}

export function workspaceArtifactPath(path: string, root: string): string {
  const prefix = `${root.replace(/\/+$/, "")}/`;
  const relativePath = path.startsWith(prefix) ? path.slice(prefix.length) : path;
  if (!isWorkspaceArtifactRelativePath(relativePath)) throw new Error("Invalid workspace output path");
  return relativePath;
}

export function readArtifactDeliveryPolicy(metadata: Record<string, unknown> | null | undefined) {
  const config = metadata?.output_delivery as { mode?: unknown; expected_paths?: unknown } | undefined;
  const mode: "manual" | "declared" | "directory" = config?.mode === "manual" || config?.mode === "declared" ? config.mode : "directory";
  const expectedPaths = Array.isArray(config?.expected_paths)
    ? config.expected_paths.filter(isWorkspaceArtifactRelativePath).slice(0, 20) : [];
  return { mode, expectedPaths };
}

export class NodeArtifactDelivery {
  constructor(private readonly sql: SqlClient) {}

  async ensureSchema(dialect: "postgres" | "sqlite" = "sqlite") {
    await this.sql.exec(`CREATE TABLE IF NOT EXISTS session_artifact_deliveries (
      tenant_id TEXT NOT NULL, session_id TEXT NOT NULL, response_seq BIGINT NOT NULL,
      path TEXT NOT NULL, size_bytes BIGINT, fingerprint TEXT, artifact_id TEXT,
      error TEXT, declared INTEGER NOT NULL, generation BIGINT NOT NULL, sandbox_id TEXT NOT NULL,
      PRIMARY KEY (tenant_id, session_id, response_seq, path)
    )`);
    await this.sql.exec(`CREATE TABLE IF NOT EXISTS session_artifact_declarations (
      tenant_id TEXT NOT NULL, session_id TEXT NOT NULL, turn_seq BIGINT NOT NULL,
      sandbox_id TEXT NOT NULL, generation BIGINT NOT NULL, path TEXT NOT NULL,
      PRIMARY KEY (tenant_id, session_id, turn_seq, sandbox_id, generation, path)
    )`);
    await ensureBundleColumn(this.sql, dialect, "session_artifact_declarations");
    await ensureBundleColumn(this.sql, dialect, "session_artifact_deliveries");
  }

  async declare(scope: OutputCollectionScope, turnSeq: number, path: string, bundle?: ArtifactBundleDeclaration) {
    const keys = [scope.tenantId, scope.sessionId, turnSeq, scope.sandboxId, scope.generation];
    const bundleJson = bundle ? JSON.stringify(bundle) : null;
    const result = await this.sql.prepare(`INSERT INTO session_artifact_declarations
      (tenant_id, session_id, turn_seq, sandbox_id, generation, path, bundle_json)
      SELECT ?, ?, ?, ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM session_artifact_declarations
        WHERE tenant_id=? AND session_id=? AND turn_seq=? AND sandbox_id=? AND generation=?) < 20
      ON CONFLICT DO NOTHING`).bind(...keys, path, bundleJson, ...keys).run();
    if (result.meta.changes) return;
    const prior = (await this.declarations(scope, turnSeq)).find((row) => row.path === path);
    if (!prior) throw new Error("At most 20 outputs may be declared per turn");
    if ((prior.bundle ? JSON.stringify(prior.bundle) : null) !== bundleJson) throw new Error("Output name already declared for this turn");
  }

  async declaredPaths(scope: OutputCollectionScope, turnSeq: number) {
    return (await this.declarations(scope, turnSeq)).map((row) => row.path);
  }

  async declarations(scope: OutputCollectionScope, turnSeq: number) {
    const rows = await this.sql.prepare(`SELECT path, bundle_json FROM session_artifact_declarations
      WHERE tenant_id=? AND session_id=? AND turn_seq=? AND sandbox_id=? AND generation=? ORDER BY path`)
      .bind(scope.tenantId, scope.sessionId, turnSeq, scope.sandboxId, scope.generation).all<{ path: string; bundle_json: string | null }>();
    return (rows.results ?? []).map((row) => ({
      path: row.path, bundle: row.bundle_json ? JSON.parse(row.bundle_json) as ArtifactBundleDeclaration : undefined,
    }));
  }

  async currentBundles(scope: OutputCollectionScope): Promise<BundleDeliveryCandidate[]> {
    const rows = await this.sql.prepare(`SELECT response_seq, bundle_json, artifact_id FROM (
        SELECT response_seq, bundle_json, artifact_id,
          ROW_NUMBER() OVER (PARTITION BY path ORDER BY response_seq DESC) AS ordinal
        FROM session_artifact_deliveries
        WHERE tenant_id=? AND session_id=? AND sandbox_id=? AND generation=? AND bundle_json IS NOT NULL
          AND response_seq >= (SELECT MAX(seq) FROM session_events
            WHERE session_id=? AND type='user.message' AND processed_at IS NOT NULL AND cancelled_at IS NULL
              AND COALESCE(session_thread_id, 'sthr_primary')='sthr_primary')
      ) current_deliveries WHERE ordinal=1 ORDER BY response_seq DESC, bundle_json`)
      .bind(scope.tenantId, scope.sessionId, scope.sandboxId, scope.generation, scope.sessionId)
      .all<{ response_seq: number; bundle_json: string; artifact_id: string | null }>();
    return (rows.results ?? []).map((row) => ({
      responseSeq: Number(row.response_seq), declaration: JSON.parse(row.bundle_json) as ArtifactBundleDeclaration,
      artifactId: row.artifact_id,
    }));
  }

  async record(scope: OutputCollectionScope, responseSeq: number, path: string, declared: boolean, entry?: WorkspaceOutputEntry, error?: string, bundle?: ArtifactBundleDeclaration) {
    await this.sql.prepare(`INSERT INTO session_artifact_deliveries
      (tenant_id, session_id, response_seq, path, size_bytes, fingerprint, error, declared, generation, sandbox_id, bundle_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (tenant_id, session_id, response_seq, path) DO NOTHING`)
      .bind(scope.tenantId, scope.sessionId, responseSeq, path, entry?.size_bytes ?? null, entry?.fingerprint ?? null,
        error ?? null, declared ? 1 : 0, scope.generation, scope.sandboxId, bundle ? JSON.stringify(bundle) : null).run();
  }

  async find(scope: SessionScope, responseSeq: number, path: string) {
    return this.sql.prepare(`SELECT * FROM session_artifact_deliveries
      WHERE tenant_id=? AND session_id=? AND response_seq=? AND path=?`)
      .bind(scope.tenantId, scope.sessionId, responseSeq, path).first<DeliveryRow>();
  }

  async collect(scope: OutputCollectionScope, input: { path: string; responseSeq?: number; attachToResponseSeq?: number },
    transfer: (fingerprint?: string, bundle?: ArtifactBundleDeclaration) => Promise<CollectedSessionArtifact>) {
    const { path, responseSeq, attachToResponseSeq } = input;
    if (attachToResponseSeq !== undefined) {
      const response = await this.sql.prepare(`SELECT seq FROM session_events WHERE session_id=? AND seq=?
        AND type IN ('agent.message','agent.presentation','user.message')`)
        .bind(scope.sessionId, attachToResponseSeq).first<{ seq: number }>();
      if (!response) throw new Error("Unknown output candidate or response");
    }
    const candidate = responseSeq === undefined ? null : await this.find(scope, responseSeq, path);
    if (responseSeq !== undefined && (!candidate || (!candidate.fingerprint && !candidate.bundle_json) || Number(candidate.generation) !== scope.generation ||
        candidate.sandbox_id !== scope.sandboxId)) {
      throw new Error("Unknown output candidate or its sandbox is no longer live");
    }
    const bundle = candidate?.bundle_json ? JSON.parse(candidate.bundle_json) as ArtifactBundleDeclaration : undefined;
    const artifact = await transfer(candidate?.fingerprint ?? undefined, bundle);
    if (responseSeq !== undefined) await this.setResult(scope, responseSeq, path, artifact);
    if (attachToResponseSeq !== undefined) await this.recordManual(scope, attachToResponseSeq, path, artifact);
    return artifact;
  }

  async carryCandidates(scope: OutputCollectionScope, fromSeq: number, toSeq: number) {
    await this.sql.prepare(`INSERT INTO session_artifact_deliveries
      (tenant_id, session_id, response_seq, path, size_bytes, fingerprint, declared, generation, sandbox_id)
      SELECT tenant_id, session_id, ?, path, size_bytes, fingerprint, 0, generation, sandbox_id
      FROM session_artifact_deliveries WHERE tenant_id=? AND session_id=? AND response_seq=?
        AND generation=? AND sandbox_id=? AND declared=0 AND artifact_id IS NULL AND fingerprint IS NOT NULL
      ON CONFLICT (tenant_id, session_id, response_seq, path) DO NOTHING`)
      .bind(toSeq, scope.tenantId, scope.sessionId, fromSeq, scope.generation, scope.sandboxId).run();
  }

  async recordManual(scope: OutputCollectionScope, responseSeq: number, path: string, artifact: CollectedSessionArtifact) {
    await this.sql.prepare(`INSERT INTO session_artifact_deliveries
      (tenant_id, session_id, response_seq, path, size_bytes, artifact_id, declared, generation, sandbox_id)
      VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?) ON CONFLICT (tenant_id, session_id, response_seq, path) DO UPDATE
      SET artifact_id=excluded.artifact_id, size_bytes=excluded.size_bytes, fingerprint=NULL, error=NULL,
          generation=excluded.generation, sandbox_id=excluded.sandbox_id`)
      .bind(scope.tenantId, scope.sessionId, responseSeq, path, artifact.size_bytes, artifact.id, scope.generation, scope.sandboxId).run();
  }

  async setResult(scope: OutputCollectionScope, responseSeq: number, path: string, artifact?: CollectedSessionArtifact, error?: string) {
    await this.sql.prepare(`UPDATE session_artifact_deliveries SET artifact_id=?, error=?, size_bytes=COALESCE(?, size_bytes)
      WHERE tenant_id=? AND session_id=? AND response_seq=? AND path=? AND generation=? AND sandbox_id=? AND artifact_id IS NULL`)
      .bind(artifact?.id ?? null, error ?? null, artifact?.size_bytes ?? null, scope.tenantId, scope.sessionId,
        responseSeq, path, scope.generation, scope.sandboxId).run();
  }

  async list(scope: SessionScope, live?: Pick<OutputCollectionScope, "generation" | "sandboxId">): Promise<SessionArtifactDelivery[]> {
    const [deliveries, candidates] = await Promise.all([
      this.sql.prepare(`SELECT * FROM session_artifact_deliveries
        WHERE tenant_id=? AND session_id=? AND (declared=1 OR artifact_id IS NOT NULL)`)
        .bind(scope.tenantId, scope.sessionId).all<DeliveryRow>(),
      this.sql.prepare(`SELECT * FROM session_artifact_deliveries
        WHERE tenant_id=? AND session_id=? AND declared=0 AND artifact_id IS NULL
        ORDER BY response_seq DESC, path LIMIT 1000`)
        .bind(scope.tenantId, scope.sessionId).all<DeliveryRow>(),
    ]);
    return [...(deliveries.results ?? []), ...(candidates.results ?? [])]
      .sort((a, b) => Number(b.response_seq) - Number(a.response_seq) || b.declared - a.declared || a.path.localeCompare(b.path))
      .map((row) => ({
      response_seq: Number(row.response_seq), path: row.path, declared: Boolean(row.declared),
      sandbox_available: Boolean(live && live.generation === Number(row.generation) && live.sandboxId === row.sandbox_id),
      ...(row.bundle_json ? { kind: "bundle" as const } : {}),
      ...(row.size_bytes === null ? {} : { size_bytes: Number(row.size_bytes) }),
      ...(row.artifact_id ? { artifact_id: row.artifact_id } : {}),
      ...(row.error ? { error: row.error } : {}),
    }));
  }

  async deleteSession(scope: Pick<SessionScope, "tenantId" | "sessionId">) {
    await this.sql.prepare("DELETE FROM session_artifact_deliveries WHERE tenant_id=? AND session_id=?")
      .bind(scope.tenantId, scope.sessionId).run();
    await this.sql.prepare("DELETE FROM session_artifact_declarations WHERE tenant_id=? AND session_id=?")
      .bind(scope.tenantId, scope.sessionId).run();
  }
}
