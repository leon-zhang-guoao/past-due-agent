import type { SandboxExecutor, SandboxFileWrite } from "@open-managed-agents/sandbox";
import {
  SANDBOX_WRITE_BATCH_MAX_BYTES,
  SANDBOX_WRITE_BATCH_MAX_FILES,
} from "@open-managed-agents/execution-plane";

interface PendingWrite {
  file: SandboxFileWrite;
  onWritten?: () => void;
}

/** Bounded preparation writes; adapters without native batches retain their
 * single-file path. Mounted state advances only after an acknowledged write. */
export class SandboxFileBatchWriter {
  private pending: PendingWrite[] = [];
  private pendingBytes = 0;

  constructor(private readonly sandbox: SandboxExecutor, private readonly options: {
    measureWrite?: (run: () => Promise<void>, sizeBytes: number) => Promise<void>;
    /** Skill mounting is best-effort: retry a failed batch per file so one bad
     * file cannot suppress the remaining skill package. Attachments fail closed. */
    onFileError?: (file: SandboxFileWrite, error: unknown) => void;
  } = {}) {}

  async add(file: SandboxFileWrite, onWritten?: () => void): Promise<void> {
    if (!this.sandbox.writeFilesBytes || file.bytes.byteLength > SANDBOX_WRITE_BATCH_MAX_BYTES || file.path.length > 4096) {
      await this.flush();
      await this.writeOne({ file, onWritten });
      return;
    }
    if (this.pending.length >= SANDBOX_WRITE_BATCH_MAX_FILES ||
        this.pendingBytes + file.bytes.byteLength > SANDBOX_WRITE_BATCH_MAX_BYTES ||
        this.pending.some((entry) => entry.file.path === file.path)) {
      await this.flush();
    }
    this.pending.push({ file, onWritten });
    this.pendingBytes += file.bytes.byteLength;
  }

  async flush(): Promise<void> {
    if (!this.pending.length) return;
    const batch = this.pending;
    const sizeBytes = this.pendingBytes;
    this.pending = [];
    this.pendingBytes = 0;
    try {
      await this.measure(() => this.sandbox.writeFilesBytes!(batch.map(({ file }) => file)), sizeBytes);
    } catch (error) {
      if (!this.options.onFileError) throw error;
      for (const entry of batch) await this.writeOne(entry);
      return;
    }
    for (const entry of batch) entry.onWritten?.();
  }

  private async writeOne(entry: PendingWrite): Promise<void> {
    try {
      await this.measure(async () => {
        if (this.sandbox.writeFileBytes) await this.sandbox.writeFileBytes(entry.file.path, entry.file.bytes);
        else await this.sandbox.writeFile(entry.file.path, new TextDecoder("utf-8").decode(entry.file.bytes));
      }, entry.file.bytes.byteLength);
    } catch (error) {
      if (!this.options.onFileError) throw error;
      this.options.onFileError(entry.file, error);
      return;
    }
    entry.onWritten?.();
  }

  private measure(run: () => Promise<void>, sizeBytes: number): Promise<void> {
    return this.options.measureWrite ? this.options.measureWrite(run, sizeBytes) : run();
  }
}
