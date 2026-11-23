import { SESSION_FILE_LIMITS } from "@open-managed-agents/api-types";
export { SESSION_FILE_LIMITS };

export type SessionFileUsage = { file_id: string; size_bytes: number };

/** Validate a prospective Session file against the limits shared by uploads
 * and Workspace bindings. Rebinding an already-counted file is idempotent. */
export function sessionFileLimitError(
  existing: SessionFileUsage[],
  candidate: SessionFileUsage,
): string | null {
  return sessionFileSetLimitError([...existing, candidate]);
}

export function sessionFileSetLimitError(files: SessionFileUsage[]): string | null {
  const unique = new Map<string, number>();
  for (const file of files) {
    if (!Number.isSafeInteger(file.size_bytes) || file.size_bytes < 0) return "Invalid file size";
    if (file.size_bytes > SESSION_FILE_LIMITS.maxFileBytes) return "Session files must be 10 MiB or smaller";
    unique.set(file.file_id, file.size_bytes);
  }
  if (unique.size > SESSION_FILE_LIMITS.maxFiles) return "A Session can contain at most 25 files";
  if ([...unique.values()].reduce((sum, size) => sum + size, 0) > SESSION_FILE_LIMITS.maxTotalBytes) {
    return "Session files can total at most 150 MiB";
  }
  return null;
}
