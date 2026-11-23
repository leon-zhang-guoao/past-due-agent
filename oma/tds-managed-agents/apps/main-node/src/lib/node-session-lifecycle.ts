// Node session-lifecycle hooks — Node companion to apps/main/src/lib/cf-session-lifecycle.ts.
//
// Implements the hooks Node needs for session file lifecycle: initial
// workspace-file binding, `promoteSandboxFile`
// (close the 500 from POST /v1/sessions/:id/files), and `cascadeDeleteFiles`
// (delete file rows + blobs on session DELETE).
//
// CF-specific hooks (USAGE_METER gate, GitHub binding fast-path, vault
// credential refresh) stay undefined here — Node has no equivalent today.
// The package degrades gracefully: routes that look up `lifecycle?.foo`
// just skip the hook.

import {
  generateFileId,
  fileR2Key,
  logWarn,
} from "@open-managed-agents/shared";
import {
  toFileRecord,
  type FileService,
} from "@open-managed-agents/files-store";
import type { BlobStore } from "@open-managed-agents/blob-store";
import type { SessionLifecycleHooks } from "@open-managed-agents/http-routes";
import type { SessionFileInputStore } from "./session-file-input-store.js";

export interface NodeSessionLifecycleDeps {
  files: FileService;
  filesBlob: BlobStore;
  sessionSecrets: {
    put(input: { tenantId: string; sessionId: string; resourceId: string; value: string }): Promise<void>;
    deleteAllForSession(input: { tenantId: string; sessionId: string }): Promise<void>;
  };
  sessionFileInputs?: Pick<SessionFileInputStore, "deleteBySession">;
}

/** Build the per-process lifecycle hooks bundle for main-node. */
export function nodeSessionLifecycle(deps: NodeSessionLifecycleDeps): SessionLifecycleHooks {
  return {
    cloneSessionFile: async ({ tenantId, sessionId, sourceFileId }) => {
      const source = await deps.files.get({ tenantId, fileId: sourceFileId });
      if (!source) return null;
      const blob = await deps.filesBlob.get(source.r2_key);
      if (!blob) return null;
      const newFileId = generateFileId();
      const blobKey = fileR2Key(tenantId, newFileId);
      const bytes = await blob.bytes();
      await deps.filesBlob.put(blobKey, bytes, {
        httpMetadata: { contentType: source.media_type },
      });
      try {
        await deps.files.create({
          id: newFileId,
          tenantId,
          sessionId,
          filename: source.filename,
          mediaType: source.media_type,
          sizeBytes: bytes.byteLength,
          r2Key: blobKey,
          downloadable: source.downloadable,
          createdBy: { type: "system", id: "session-resource-clone" },
        });
      } catch (error) {
        await deps.filesBlob.delete(blobKey).catch(() => undefined);
        throw error;
      }
      return {
        fileId: newFileId,
        filename: source.filename,
        mediaType: source.media_type,
        sizeBytes: bytes.byteLength,
      };
    },
    persistSessionResourceSecret: async (input) => {
      await deps.sessionSecrets.put(input);
    },
    promoteSandboxFile: async ({
      tenantId,
      sessionId,
      createdBy,
      sandboxPath,
      filename,
      mediaType,
      downloadable,
      bytes,
    }) => {
      const newFileId = generateFileId();
      const blobKey = fileR2Key(tenantId, newFileId);
      await deps.filesBlob.put(blobKey, bytes, {
        httpMetadata: { contentType: mediaType },
      });
      const row = await deps.files.create({
        id: newFileId,
        tenantId,
        createdBy,
        sessionId,
        filename,
        mediaType,
        sizeBytes: bytes.byteLength,
        r2Key: blobKey,
        downloadable,
      });
      void sandboxPath;
      return toFileRecord(row);
    },
    fileExists: async ({ tenantId, fileId }) => {
      return (await deps.files.get({ tenantId, fileId })) !== null;
    },
    cascadeDeleteFiles: async ({ tenantId, sessionId }) => {
      try {
        await deps.sessionSecrets.deleteAllForSession({ tenantId, sessionId });
        await deps.sessionFileInputs?.deleteBySession({ tenantId, sessionId });
        const orphans = await deps.files.deleteBySession({ sessionId });
        if (!orphans.length) return;
        await Promise.all(
          orphans.map((f) =>
            deps.filesBlob.delete(f.r2_key).catch((err) => {
              logWarn(
                {
                  op: "session.delete.blob_cleanup",
                  session_id: sessionId,
                  tenant_id: tenantId,
                  blob_key: f.r2_key,
                  err,
                },
                "orphan blob delete failed",
              );
            }),
          ),
        );
      } catch (err) {
        logWarn(
          {
            op: "session.delete.metadata_cleanup",
            session_id: sessionId,
            tenant_id: tenantId,
            err,
          },
          "files metadata cleanup failed",
        );
      }
    },
  };
}
