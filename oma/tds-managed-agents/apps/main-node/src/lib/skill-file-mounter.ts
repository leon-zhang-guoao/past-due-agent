import type { SandboxExecutor } from "@open-managed-agents/sandbox";
import { SandboxFileBatchWriter } from "./sandbox-file-batch-writer.js";

export function safeSkillFilePath(filename: string): string | null {
  const parts = filename.replace(/\\/g, "/").split("/").map((part) => part.trim()).filter(Boolean);
  if (!parts.length || parts.some((part) => part === "." || part === "..")) return null;
  return parts.join("/");
}

export async function mountSkillFiles(input: {
  sandbox: SandboxExecutor;
  skillDir: string;
  files: readonly { filename: string; bytes: Uint8Array }[];
  onFileError?: (filename: string, error: unknown) => void;
}): Promise<Array<{ source_path: string; target_path: string }>> {
  const mounted: Array<{ source_path: string; target_path: string }> = [];
  const writer = new SandboxFileBatchWriter(input.sandbox, input.onFileError ? {
    onFileError: (file, error) => input.onFileError!(file.path.slice(input.skillDir.length + 1), error),
  } : {});
  for (const file of input.files) {
    const relativePath = safeSkillFilePath(file.filename);
    if (!relativePath) continue;
    const targetPath = `${input.skillDir}/${relativePath}`;
    await writer.add({ path: targetPath, bytes: file.bytes }, () => {
      mounted.push({ source_path: relativePath, target_path: targetPath });
    });
  }
  await writer.flush();
  return mounted;
}
