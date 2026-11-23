import type { FileService } from "@open-managed-agents/files-store";
import type { SessionService } from "@open-managed-agents/sessions-store";
import type { SessionFileQuota } from "@open-managed-agents/api-types";
import type { SqlClient } from "@open-managed-agents/sql-client";
import type { SessionEvent } from "@open-managed-agents/shared";
import { SESSION_FILE_LIMITS } from "@open-managed-agents/api-types";
import { fileIdsReferencedByMessages } from "./node-session-file-mounter.js";
import { sessionFileLimitError, sessionFileSetLimitError, type SessionFileUsage } from "./session-file-limits.js";
import type { SessionFileInputStore } from "./session-file-input-store.js";

/** On-premise input quota. It counts explicit Session uploads, historic user
 * message file references, and live file resource bindings. Session-scoped
 * output files are excluded unless a user later reuses one as an input. */
export class SessionFileQuotaService {
  constructor(private readonly deps: {
    files: FileService;
    sessions: SessionService;
    inputs: SessionFileInputStore;
    sql: SqlClient;
  }) {}

  async usage(tenantId: string, sessionId: string, excludeResourceId?: string): Promise<SessionFileUsage[] | null> {
    if (!await this.deps.sessions.get({ tenantId, sessionId })) return null;
    const [registeredInputs, resources, messageRows] = await Promise.all([
      this.deps.inputs.list({ tenantId, sessionId }),
      this.deps.sessions.listResources({ tenantId, sessionId }),
      this.deps.sql.prepare("SELECT data FROM session_events WHERE session_id = ? AND type = 'user.message'")
        .bind(sessionId).all<{ data: string }>(),
    ]);
    const ids = new Set(registeredInputs.map((file) => file.file_id));
    const messages = (messageRows.results ?? []).flatMap(({ data }) => {
      try { return [JSON.parse(data) as SessionEvent]; } catch { return []; }
    });
    for (const fileId of fileIdsReferencedByMessages(messages)) ids.add(fileId);
    for (const row of resources) {
      if (row.id === excludeResourceId) continue;
      if (row.resource.type === "file" && row.resource.file_id) ids.add(row.resource.file_id);
    }
    const fileIds = [...ids];
    const rows = await Promise.all(fileIds.map((fileId) => this.deps.files.get({ tenantId, fileId })));
    return rows.flatMap((file, index) => file ? [{ file_id: fileIds[index]!, size_bytes: file.size_bytes }] : []);
  }

  async quota(tenantId: string, sessionId: string): Promise<SessionFileQuota | null> {
    const files = await this.usage(tenantId, sessionId);
    if (!files) return null;
    return {
      files_count: files.length,
      total_bytes: files.reduce((sum, file) => sum + file.size_bytes, 0),
      max_files: SESSION_FILE_LIMITS.maxFiles,
      max_file_bytes: SESSION_FILE_LIMITS.maxFileBytes,
      max_total_bytes: SESSION_FILE_LIMITS.maxTotalBytes,
    };
  }

  async validateAddition(input: { tenantId: string; sessionId: string; fileId: string; sizeBytes: number; excludeResourceId?: string }): Promise<string | null> {
    const existing = await this.usage(input.tenantId, input.sessionId, input.excludeResourceId);
    if (!existing) return "Session not found";
    return sessionFileLimitError(existing, { file_id: input.fileId, size_bytes: input.sizeBytes });
  }

  async validateMessage(input: { tenantId: string; sessionId: string; event: SessionEvent }): Promise<string | null> {
    const existing = await this.usage(input.tenantId, input.sessionId);
    if (!existing) return "Session not found";
    const fileIds = fileIdsReferencedByMessages([input.event]);
    if (fileIds.length === 0) return null;
    const files = await Promise.all(fileIds.map((fileId) => this.deps.files.get({ tenantId: input.tenantId, fileId })));
    if (files.some((file) => !file)) return "File not found";
    return sessionFileSetLimitError([
      ...existing,
      ...files.map((file, index) => ({ file_id: fileIds[index]!, size_bytes: file!.size_bytes })),
    ]);
  }

  async validateFileSet(input: { tenantId: string; fileIds: string[] }): Promise<string | null> {
    const files = await Promise.all(input.fileIds.map((fileId) => this.deps.files.get({ tenantId: input.tenantId, fileId })));
    if (files.some((file) => !file)) return "File not found";
    return sessionFileSetLimitError(files.map((file, index) => ({ file_id: input.fileIds[index]!, size_bytes: file!.size_bytes })));
  }
}
