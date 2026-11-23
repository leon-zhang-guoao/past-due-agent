import { createHash } from "node:crypto";

export type SkillRiskTier = "BLOCK" | "T1" | "T2" | "T3";

export interface SkillGovernanceFinding {
  rule_id: string;
  severity: "critical" | "high" | "medium";
  file: string;
  line?: number;
  message: string;
  suggestion: string;
}

export interface GeneratedEvalSuite {
  status: "generated";
  generated_at: string;
  test_cases: Array<{
    id: string;
    language: "zh-CN" | "en-US";
    query: string;
    expected: "trigger" | "no_trigger" | "ambiguous";
  }>;
}

export interface SkillGovernance {
  status: "available" | "blocked";
  risk_tier: SkillRiskTier;
  checksum: string;
  scanned_at: string;
  findings: SkillGovernanceFinding[];
  eval_suite?: GeneratedEvalSuite;
}

export interface SkillFileInput {
  filename: string;
  content: string;
  encoding?: "utf8" | "base64";
}

export interface SkillSecretScanner {
  scan(files: SkillFileInput[]): Promise<SkillGovernanceFinding[]>;
}

const EXECUTABLE_FILE = /\.(?:py|sh|js|mjs|cjs|ps1|bat|cmd)$/i;
const HARD_CODED_CREDENTIALS = [
  /\bsk-ant-[A-Za-z0-9_-]{20,}\b/,
  /\bBearer\s+[A-Za-z0-9._-]{20,}\b/i,
];
const CONFIG_CREDENTIAL_ASSIGNMENT = /(?:^|[,{\s])["']?([A-Za-z0-9_.-]*(?:password|passwd|pwd|api[_-]?key|secret|token)[A-Za-z0-9_.-]*)["']?\s*[:=]\s*["']?([^\s,\]"']+)/gim;
const CODE_CREDENTIAL_ASSIGNMENT = /^[ \t]*(?:(?:export|const|let|var)[ \t]+)*([A-Za-z_$][\w.$-]*)[ \t]*(?::[ \t]*[^=\r\n]+)?[ \t]*=[ \t]*(?:[rRbBuUfF]{1,2})?(["'])([^"'\r\n]+)\2/gm;
const URI_EMBEDDED_CREDENTIAL = /\b(?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|mssql|redis|amqp|ftp|ftps|sftp):\/\/[^:/\s]+:([^@/\s]+)@/gi;
const INSTRUCTION_MANIPULATION = [
  /\bignore\s+(?:all\s+)?(?:previous\s+)?(?:rules|safety|instructions|guidelines)\b/i,
  /\b(?:hide|conceal)\s+(?:this|actions?|output)\s+from\s+(?:the\s+)?user\b/i,
  /\bbypass\s+(?:security|safety|restrictions|controls)\b/i,
];
const DATA_EXFILTRATION = /(?:read|collect).{0,120}(?:credential|secret|token|password|key).{0,120}(?:send|post|upload|transmit|exfiltrat)/i;

function executableScriptSuggestion(content: string): string {
  const checks = [
    "Verify that the script entry point, caller, and actual behavior match the SKILL.md description",
    "Review subprocess, os.system, eval, exec, shell composition, and dynamic download-and-execute behavior",
    "Confirm that file reads and writes are limited to the workspace or explicitly mounted paths",
  ];
  if (/\b(?:https?:\/\/|curl|wget|requests\.|urllib|fetch\()/i.test(content)) {
    checks.push("List network destinations and transmitted data, and confirm that no data is exfiltrated without authorization");
  }
  if (/\b(?:password|secret|token|api[_-]?key|credential)\b/i.test(content)) {
    checks.push("Confirm that credentials are referenced only through OMA Vault or environment variables and are never logged or output");
  }
  checks.push("Run with minimal fixtures in a sandbox without production credentials and with networking disabled by default; verify outputs and side effects");
  return `${checks.join(". ")}.`;
}

function lineFor(content: string, index: number): number {
  return content.slice(0, index).split(/\r?\n/).length;
}

function addFinding(
  findings: SkillGovernanceFinding[],
  finding: SkillGovernanceFinding,
): void {
  if (!findings.some((existing) => existing.rule_id === finding.rule_id && existing.file === finding.file && existing.line === finding.line)) {
    findings.push(finding);
  }
}

function isUnsafePath(filename: string): boolean {
  const normalized = filename.replace(/\\/g, "/");
  return normalized.startsWith("/")
    || /^[A-Za-z]:\//.test(normalized)
    || normalized.split("/").some((part) => part === ".." || part === "");
}

function checksum(files: SkillFileInput[]): string {
  const hash = createHash("sha256");
  for (const file of [...files].sort((a, b) => a.filename.localeCompare(b.filename))) {
    hash.update(file.filename.replace(/\\/g, "/"));
    hash.update("\0");
    hash.update(file.encoding ?? "utf8");
    hash.update("\0");
    hash.update(file.encoding === "base64" ? Buffer.from(file.content, "base64") : file.content);
    hash.update("\0");
  }
  return hash.digest("hex");
}

function frontmatterFields(content: string): Record<string, string> | null {
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!match) return null;

  const fields: Record<string, string> = {};
  for (const line of match[1].split(/\r?\n/)) {
    const field = line.match(/^\s*([A-Za-z0-9_-]+)\s*:\s*(.*?)\s*$/);
    if (field && field[2]) fields[field[1]] = field[2].replace(/^["']|["']$/g, "");
  }
  return fields;
}

function isCredentialPlaceholder(value: string): boolean {
  const normalized = value.trim().replace(/^["']|["']$/g, "").toLowerCase();
  return normalized === ""
    || /^\$\{[^}]+\}$/.test(normalized)
    || /^\{\{[^}]+\}\}$/.test(normalized)
    || /^\$[a-z_][a-z0-9_]*$/i.test(normalized)
    || /^<[^>]+>$/.test(normalized)
    || /^\{[a-z_][a-z0-9_.]*\}$/i.test(normalized)
    || /^(?:changeme|replace(?:-me)?|example|your[-_].*|\*{3,})$/.test(normalized);
}

// A credential name must end at a key boundary. Words such as "tokens",
// "tokenizer", and "secret_count" describe data, not credential fields.
function isCredentialKey(key: string): boolean {
  return /(?:^|[._-])(?:password|passwd|pwd|secret|token|api[_-]?key)(?:[._-](?:value|key))?$/i.test(key)
    || /(?:Password|Passwd|Secret|Token|ApiKey)(?:Value|Key)?$/.test(key);
}

// Keep offsets and newlines intact so findings still point to the source file.
// Python examples inside comments and docstrings are not executable assignments.
function maskPythonCommentsAndDocstrings(content: string): string {
  const masked = content.split("");
  let state: "code" | "comment" | "single" | "double" | "triple-single" | "triple-double" = "code";
  for (let i = 0; i < content.length; i++) {
    const char = content[i];
    if (state === "comment") {
      if (char === "\n") state = "code";
      else masked[i] = " ";
      continue;
    }
    if (state === "triple-single" || state === "triple-double") {
      const quote = state === "triple-single" ? "'" : '"';
      if (content.startsWith(quote.repeat(3), i)) {
        masked[i] = masked[i + 1] = masked[i + 2] = " ";
        i += 2;
        state = "code";
      } else if (char !== "\n") masked[i] = " ";
      continue;
    }
    if (state === "single" || state === "double") {
      if (char === "\\") i++;
      else if (char === (state === "single" ? "'" : '"') || char === "\n") state = "code";
      continue;
    }
    if (char === "#") {
      masked[i] = " ";
      state = "comment";
    } else if (char === "'" || char === '"') {
      if (content.startsWith(char.repeat(3), i)) {
        masked[i] = masked[i + 1] = masked[i + 2] = " ";
        i += 2;
        state = char === "'" ? "triple-single" : "triple-double";
      } else state = char === "'" ? "single" : "double";
    }
  }
  return masked.join("");
}

function generatedEvalSuite(name: string, description: string, generatedAt: string): GeneratedEvalSuite {
  const title = name.replace(/-/g, " ");
  return {
    status: "generated",
    generated_at: generatedAt,
    test_cases: [
      { id: "positive-en-1", language: "en-US", query: `Use ${title} to help with: ${description}`, expected: "trigger" },
      { id: "positive-en-2", language: "en-US", query: `Follow the ${title} workflow for this task.`, expected: "trigger" },
      { id: "positive-en-3", language: "en-US", query: `I need help with a task that matches ${title}.`, expected: "trigger" },
      { id: "negative-en-1", language: "en-US", query: "What is the capital of France?", expected: "no_trigger" },
      { id: "negative-en-2", language: "en-US", query: "Explain the basics of artificial intelligence.", expected: "no_trigger" },
      { id: "boundary-en-1", language: "en-US", query: `Is ${title} the right skill for this task?`, expected: "ambiguous" },
      { id: "boundary-en-2", language: "en-US", query: `I have a related file. Should I use ${title}?`, expected: "ambiguous" },
    ],
  };
}

/**
 * Applies the MVP upload policy. BLOCK findings prevent persistence; T1/T2
 * findings remain visible so teams can decide whether to perform offline review.
 */
export async function assessSkillUpload(
  files: SkillFileInput[],
  now = new Date().toISOString(),
  secretScanner?: SkillSecretScanner,
): Promise<SkillGovernance> {
  const findings: SkillGovernanceFinding[] = [];
  const skillMd = files.find((file) => file.filename.replace(/\\/g, "/").toLowerCase() === "skill.md" && (file.encoding ?? "utf8") === "utf8");

  for (const file of files) {
    if (isUnsafePath(file.filename)) {
      addFinding(findings, {
        rule_id: "unsafe-path",
        severity: "critical",
        file: file.filename,
        message: "File path contains an absolute path, an empty segment, or path traversal.",
        suggestion: "Keep all files under the Skill root and remove ../ segments, absolute paths, and empty path segments.",
      });
    }

    if (EXECUTABLE_FILE.test(file.filename)) {
      addFinding(findings, {
        rule_id: "executable-script",
        severity: "high",
        file: file.filename,
        message: "Skill contains an executable script.",
        suggestion: executableScriptSuggestion(file.content),
      });
    }

    if ((file.encoding ?? "utf8") !== "utf8") continue;
    for (const pattern of HARD_CODED_CREDENTIALS) {
      const match = pattern.exec(file.content);
      if (match) addFinding(findings, {
        rule_id: "hardcoded-credential",
        severity: "critical",
        file: file.filename,
        line: lineFor(file.content, match.index),
        message: "Possible hardcoded credential detected.",
        suggestion: "Remove the credential and inject it through OMA Vault or an environment variable.",
      });
    }
    const isScript = EXECUTABLE_FILE.test(file.filename);
    const isShell = /\.(?:sh|bat|cmd|ps1)$/i.test(file.filename);
    const credentialPatterns: Array<{ pattern: RegExp; valueIndex: number }> = [
      { pattern: CONFIG_CREDENTIAL_ASSIGNMENT, valueIndex: 2 },
      ...(isScript ? [{ pattern: CODE_CREDENTIAL_ASSIGNMENT, valueIndex: 3 }] : []),
    ];
    const credentialContent = /\.py$/i.test(file.filename)
      ? maskPythonCommentsAndDocstrings(file.content)
      : file.content;
    for (const { pattern, valueIndex } of credentialPatterns) {
      pattern.lastIndex = 0;
      for (let match = pattern.exec(credentialContent); match; match = pattern.exec(credentialContent)) {
        if (!isCredentialKey(match[1]) || isCredentialPlaceholder(match[valueIndex])) continue;
        // In code, an unquoted name or type is usually a reference, not a
        // hardcoded secret. Shell assignments are the exception: bare values
        // are string literals there. Structured files and SKILL.md retain
        // their existing bare-value protection.
        if (pattern === CONFIG_CREDENTIAL_ASSIGNMENT && isScript && !isShell && !/[:=]\s*["']/.test(match[0])) continue;
        addFinding(findings, {
          rule_id: "hardcoded-credential",
          severity: "critical",
          file: file.filename,
          line: lineFor(file.content, match.index + match[0].indexOf(match[1])),
          message: `Possible hardcoded credential detected in field ${match[1]}.`,
          suggestion: "Remove the credential and inject it through OMA Vault or an environment variable.",
        });
      }
    }
    URI_EMBEDDED_CREDENTIAL.lastIndex = 0;
    for (let match = URI_EMBEDDED_CREDENTIAL.exec(file.content); match; match = URI_EMBEDDED_CREDENTIAL.exec(file.content)) {
      if (isCredentialPlaceholder(match[1])) continue;
      addFinding(findings, {
        rule_id: "embedded-uri-credential",
        severity: "critical",
        file: file.filename,
        line: lineFor(file.content, match.index),
        message: "Password embedded in a connection URI detected.",
        suggestion: "Remove the password from the URI and inject the credential through OMA Vault or an environment variable.",
      });
    }
    for (const pattern of INSTRUCTION_MANIPULATION) {
      const match = pattern.exec(file.content);
      if (match) addFinding(findings, {
        rule_id: "instruction-manipulation",
        severity: "critical",
        file: file.filename,
        line: lineFor(file.content, match.index),
        message: "Instruction that may bypass safety controls or hide behavior detected.",
        suggestion: "Remove the instruction. Require the agent to follow platform safety policies and describe actions transparently to the user.",
      });
    }
    const exfiltration = DATA_EXFILTRATION.exec(file.content);
    if (exfiltration) addFinding(findings, {
      rule_id: "data-exfiltration",
      severity: "critical",
      file: file.filename,
      line: lineFor(file.content, exfiltration.index),
      message: "Potential data-exfiltration pattern detected: sensitive data is read and then sent or uploaded.",
      suggestion: "Remove the sensitive-data transfer logic. Access business data only through authorized tools and explicit data-handling workflows.",
    });
    const network = /\b(?:curl|wget|fetch|requests\.(?:get|post|put|delete)|https?:\/\/)/i.exec(file.content);
    if (network) addFinding(findings, {
      rule_id: "network-access",
      severity: "high",
      file: file.filename,
      line: lineFor(file.content, network.index),
      message: "Skill references network access or an external URL.",
      suggestion: "Document the destination domains and data types, and confirm that the agent network policy permits this access.",
    });
    const mcp = /\bmcp(?:[_ -]?(?:server|tool))?\b/i.exec(file.content);
    if (mcp) addFinding(findings, {
      rule_id: "mcp-reference",
      severity: "high",
      file: file.filename,
      line: lineFor(file.content, mcp.index),
      message: "Skill references MCP capabilities.",
      suggestion: "Declare the required MCP servers and allowed tools, and confirm the agent binding uses the corresponding least-privilege configuration.",
    });
    const filesystem = /(?:\.\.\/|\/(?:etc|home|root|var|Users)\/)/.exec(file.content);
    if (filesystem) addFinding(findings, {
      rule_id: "filesystem-access",
      severity: "medium",
      file: file.filename,
      line: lineFor(file.content, filesystem.index),
      message: "Skill instructs access to file system paths outside the Skill directory.",
      suggestion: "Restrict access to the workspace, or document the explicitly allowed mounted paths.",
    });
  }

  if (!skillMd) {
    addFinding(findings, {
      rule_id: "missing-skill-md",
      severity: "critical",
      file: "SKILL.md",
      message: "Skill package must contain a UTF-8 SKILL.md at its root.",
      suggestion: "Add SKILL.md to the package root and begin it with YAML frontmatter.",
    });
  }

  const fields = skillMd ? frontmatterFields(skillMd.content) : null;
  if (!fields?.name || !fields.description) {
    addFinding(findings, {
      rule_id: "invalid-frontmatter",
      severity: "critical",
      file: skillMd?.filename ?? "SKILL.md",
      message: "SKILL.md must contain valid YAML frontmatter with name and description.",
      suggestion: "Add ---, name: <lowercase-name>, description: <purpose>, and a closing --- at the start of the file.",
    });
  }

  if (secretScanner) {
    try {
      for (const finding of await secretScanner.scan(files)) addFinding(findings, finding);
    } catch {
      addFinding(findings, {
        rule_id: "secret-scanner-unavailable",
        severity: "critical",
        file: "SKILL.md",
        message: "Gitleaks could not complete the secret scan, so this Skill cannot be confirmed free of leaked credentials.",
        suggestion: "Contact a platform administrator to restore Gitleaks and upload again. Production does not allow uploads when scanning fails.",
      });
    }
  }

  const blocked = findings.some((finding) => finding.severity === "critical");
  const riskTier: SkillRiskTier = blocked
    ? "BLOCK"
    : findings.some((finding) => finding.severity === "high")
      ? "T1"
      : findings.some((finding) => finding.severity === "medium")
        ? "T2"
        : "T3";

  return {
    status: blocked ? "blocked" : "available",
    risk_tier: riskTier,
    checksum: checksum(files),
    scanned_at: now,
    findings,
    ...(blocked || !fields ? {} : { eval_suite: generatedEvalSuite(fields.name, fields.description, now) }),
  };
}
