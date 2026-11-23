import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { promisify } from "node:util";
import type { SkillFileInput, SkillGovernanceFinding, SkillSecretScanner } from "./governance.js";

const execFileAsync = promisify(execFile);

interface GitleaksReportFinding {
  RuleID?: string;
  Description?: string;
  File?: string;
  StartLine?: number;
}

export interface GitleaksScannerOptions {
  binary?: string;
  timeoutMs?: number;
}

/**
 * Runs Gitleaks against a per-upload temporary directory. The report is
 * converted to redacted governance findings; secret values never leave disk.
 */
export class GitleaksScanner implements SkillSecretScanner {
  private readonly binary: string;
  private readonly timeoutMs: number;

  constructor(options: GitleaksScannerOptions = {}) {
    this.binary = options.binary ?? "gitleaks";
    this.timeoutMs = options.timeoutMs ?? 15_000;
  }

  async scan(files: SkillFileInput[]): Promise<SkillGovernanceFinding[]> {
    const scanDir = await mkdtemp(join(tmpdir(), "oma-skill-scan-"));
    const reportPath = join(scanDir, "gitleaks-report.json");
    try {
      await Promise.all(files.map((file) => this.writeSafeFile(scanDir, file)));
      try {
        await execFileAsync(this.binary, [
          "detect",
          "--no-git",
          "--source", scanDir,
          "--report-format", "json",
          "--report-path", reportPath,
          "--redact",
        ], { timeout: this.timeoutMs, maxBuffer: 1024 * 1024, windowsHide: true });
      } catch (error) {
        // Gitleaks exits 1 when it found leaks; that is a completed scan.
        if (!(error && typeof error === "object" && "code" in error && error.code === 1)) throw error;
      }
      const report = await this.readReport(reportPath);
      return report.map((finding) => ({
        rule_id: `gitleaks-${finding.RuleID ?? "secret"}`,
        severity: "critical" as const,
        file: finding.File ?? "unknown",
        ...(typeof finding.StartLine === "number" ? { line: finding.StartLine } : {}),
        message: `Gitleaks detected a possible leaked credential${finding.Description ? `: ${finding.Description}` : ""}.`,
        suggestion: "Remove the credential and inject it through OMA Vault or an environment variable. Do not commit real secrets to a Skill package.",
      }));
    } finally {
      await rm(scanDir, { recursive: true, force: true });
    }
  }

  private async writeSafeFile(scanDir: string, file: SkillFileInput): Promise<void> {
    const target = resolve(scanDir, file.filename);
    if (target !== scanDir && !target.startsWith(`${scanDir}${sep}`)) {
      throw new Error(`Refusing unsafe scanner path: ${file.filename}`);
    }
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, file.encoding === "base64" ? Buffer.from(file.content, "base64") : file.content, { flag: "wx" });
  }

  private async readReport(reportPath: string): Promise<GitleaksReportFinding[]> {
    try {
      return JSON.parse(await readFile(reportPath, "utf8")) as GitleaksReportFinding[];
    } catch (error) {
      if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") return [];
      throw error;
    }
  }
}
