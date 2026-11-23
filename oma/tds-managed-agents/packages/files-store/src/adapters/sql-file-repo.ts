import { inArray, and, asc, desc, eq, gt, lt, or, sql } from "drizzle-orm";
import {
  asBuilder,
  getAll,
  getOne,
  type OmaDb,
  type OmaDbBuilder,
  runOnce,
} from "@open-managed-agents/db-schema";
import { files } from "@open-managed-agents/db-schema/cf-auth";
import type {
  FileListOptions,
  FileRepo,
  NewFileInput,
} from "../ports";
import type { FileRow, FileScope } from "../types";


/**
 * Drizzle implementation of {@link FileRepo}. Owns the queries against the
 * `files` table defined in apps/main/migrations/0011_files_table.sql.
 *
 * The schema has no FK by project convention — cascade-by-session lives in
 * the `deleteBySession` method below as a single indexed DELETE. Atomicity
 * is per-statement: there's no multi-row batch like the sessions adapter
 * because file inserts are always single-row.
 *
 * Booleans (`downloadable`) are stored as INTEGER 0/1 — SQLite has no native
 * BOOL. The toRow helper does the 0/1 ↔ false/true conversion.
 */
export class SqlFileRepo implements FileRepo {
  private readonly db: OmaDbBuilder;
  constructor(db: OmaDb) {
    this.db = asBuilder(db);
  }

  async insert(input: NewFileInput): Promise<FileRow> {
    await runOnce(
      this.db.insert(files).values({
        id: input.id,
        tenant_id: input.tenantId,
        created_by_type: input.createdByType,
        created_by_id: input.createdById,
        session_id: input.sessionId,
        scope: input.scope,
        filename: input.filename,
        media_type: input.mediaType,
        size_bytes: input.sizeBytes,
        downloadable: input.downloadable ? 1 : 0,
        r2_key: input.r2Key,
        created_at: input.createdAt,
      }),
    );
    const row = await this.get(input.tenantId, input.id);
    if (!row) throw new Error("file vanished after insert");
    return row;
  }

  async get(tenantId: string, fileId: string): Promise<FileRow | null> {
    const row = await getOne<typeof files.$inferSelect>(
      this.db
        .select()
        .from(files)
        .where(and(eq(files.id, fileId), eq(files.tenant_id, tenantId))),
    );
    return row ? toRow(row) : null;
  }

  async list(tenantId: string, opts: FileListOptions): Promise<FileRow[]> {
    if (opts.permittedIds !== undefined && [opts.beforeId, opts.afterId, opts.before?.id, opts.after?.id].some((id) => id !== undefined && !opts.permittedIds!.includes(id))) return [];
    return this.listScoped(tenantId, opts);
  }

  private async listScoped(
    tenantId: string,
    opts: Parameters<FileRepo["list"]>[1],
  ): ReturnType<FileRepo["list"]> {
    // Bound each query below D1/SQLite parameter limits; deduplicate before merging.
    if (opts.permittedIds !== undefined) {
      const ids = [...new Set(opts.permittedIds)];
      opts = { ...opts, permittedIds: ids };
      if (ids.length === 0) return [];
      if (ids.length > 50) {
        const rows: FileRow[] = [];
        for (let i = 0; i < ids.length; i += 50) {
          const page = await this.listScoped(tenantId, { ...opts, permittedIds: ids.slice(i, i + 50) });
          rows.push(...page);
        }
        const unique = [...new Map(rows.map((r) => [r.id, r])).values()];
        unique.sort((a, b) => {
          const cmp = Date.parse(a.created_at) - Date.parse(b.created_at) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
          return opts.order === "desc" ? -cmp : cmp;
        });
        return unique.slice(0, opts.limit);
      }
    }
    const conds = [eq(files.tenant_id, tenantId)];
    if (opts.permittedIds !== undefined) conds.push(inArray(files.id, [...opts.permittedIds]));
    if (opts.sessionId !== undefined) {
      conds.push(eq(files.session_id, opts.sessionId));
    }
    if (opts.scope !== undefined) {
      conds.push(eq(files.scope, opts.scope));
    }
    if (opts.filenameQuery !== undefined) {
      const query = opts.filenameQuery.toLowerCase().replace(/[\\%_]/g, "\\$&");
      conds.push(sql`lower(${files.filename}) like ${`%${query}%`} escape '\\'`);
    }
    if (opts.before) {
      conds.push(opts.order === "asc"
        ? or(gt(files.created_at, opts.before.createdAt), and(eq(files.created_at, opts.before.createdAt), gt(files.id, opts.before.id)))!
        : or(lt(files.created_at, opts.before.createdAt), and(eq(files.created_at, opts.before.createdAt), lt(files.id, opts.before.id)))!);
    }
    if (opts.after) {
      conds.push(opts.order === "asc"
        ? or(lt(files.created_at, opts.after.createdAt), and(eq(files.created_at, opts.after.createdAt), lt(files.id, opts.after.id)))!
        : or(gt(files.created_at, opts.after.createdAt), and(eq(files.created_at, opts.after.createdAt), gt(files.id, opts.after.id)))!);
    }
    const order = opts.order === "asc"
      ? [asc(files.created_at), asc(files.id)]
      : [desc(files.created_at), desc(files.id)];
    const rows = await getAll<typeof files.$inferSelect>(
      this.db
        .select()
        .from(files)
        .where(and(...conds))
        .orderBy(...order)
        .limit(opts.limit),
    );
    return rows.map(toRow);
  }

  async delete(tenantId: string, fileId: string): Promise<FileRow | null> {
    // Read first so we can return the row (caller needs r2_key for R2 delete).
    // Using a separate SELECT + DELETE is fine — files-store has no contention
    // semantics that would make a RETURNING-style atomicity matter here.
    const existing = await this.get(tenantId, fileId);
    if (!existing) return null;
    await runOnce(
      this.db.delete(files).where(and(eq(files.id, fileId), eq(files.tenant_id, tenantId))),
    );
    return existing;
  }

  async deleteBySession(sessionId: string): Promise<FileRow[]> {
    // Two-step: SELECT then DELETE so we can return the deleted rows for R2
    // cleanup. A single transaction would be ideal but D1.batch can't mix
    // SELECT into a write batch — and per-row delete would amplify roundtrips.
    const rows = await getAll<typeof files.$inferSelect>(
      this.db.select().from(files).where(eq(files.session_id, sessionId)),
    );
    if (!rows.length) return [];
    await runOnce(this.db.delete(files).where(eq(files.session_id, sessionId)));
    return rows.map(toRow);
  }
}

function toRow(r: typeof files.$inferSelect): FileRow {
  return {
    id: r.id,
    tenant_id: r.tenant_id,
    created_by_type: r.created_by_type,
    created_by_id: r.created_by_id,
    session_id: r.session_id,
    scope: r.scope as FileScope,
    filename: r.filename,
    media_type: r.media_type,
    size_bytes: r.size_bytes,
    downloadable: r.downloadable === 1,
    r2_key: r.r2_key,
    created_at: msToIso(r.created_at),
  };
}

function msToIso(ms: number): string {
  return new Date(ms).toISOString();
}
