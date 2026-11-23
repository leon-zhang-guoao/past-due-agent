import { createHash } from "node:crypto";

export interface GithubSkillFile {
  filename: string;
  content: string;
  encoding: "utf8" | "base64";
}

export interface GithubSource {
  owner: string;
  repo: string;
  ref?: string;
  path: string;
}

const NAME = /^[a-zA-Z0-9_.-]+$/;
const SHA = /^[a-f0-9]{40}$/;
const MAX_FILES = 500;
const MAX_FILE = 25 * 1024 * 1024;
const MAX_TOTAL = 100 * 1024 * 1024;

/** Parse public GitHub sources without allowing arbitrary outbound URLs. */
export function parseGithubSource(input: unknown): GithubSource {
  if (typeof input !== "string" || !input.trim() || input.length > 2048) throw new Error("Enter a GitHub repository or URL.");
  const value = input.trim();
  let parts: string[];
  if (value.includes("://")) {
    let url: URL;
    try { url = new URL(value); } catch { throw new Error("Invalid GitHub URL."); }
    if (url.protocol !== "https:" || url.hostname !== "github.com" || url.port || url.username || url.password || url.search || url.hash) throw new Error("Only public github.com HTTPS URLs are supported.");
    try { parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent); } catch { throw new Error("Invalid GitHub URL encoding."); }
  } else {
    parts = value.split("/").filter(Boolean);
  }
  const [owner, rawRepo, kind, ref, ...path] = parts;
  const repo = rawRepo?.replace(/\.git$/, "");
  if (!owner || !repo || !NAME.test(owner) || !NAME.test(repo) || owner === "." || owner === ".." || repo === "." || repo === "..") throw new Error("Invalid GitHub repository.");
  if (kind && ((kind !== "tree" && kind !== "blob") || !ref)) throw new Error("Expected a GitHub repository or tree URL.");
  if (ref && (!NAME.test(ref) || ref === "." || ref === "..")) throw new Error("Invalid GitHub reference.");
  if (path.some((part) => !part || part === "." || part === ".." || part.includes("/") || part.includes("\\") || part.includes("\0"))) throw new Error("Invalid GitHub path.");
  if (kind === "blob" && path.at(-1)?.toLowerCase() === "skill.md") path.pop();
  else if (kind === "blob") throw new Error("A file URL must point to SKILL.md.");
  return { owner, repo, ref, path: path.join("/") };
}

interface GithubTreeEntry { path: string; type: string; mode: string; sha: string; size?: number }
type Fetcher = typeof fetch;

async function githubBytes(url: string, limit: number, fetcher: Fetcher): Promise<Buffer> {
  const response = await fetcher(url, {
    headers: { "user-agent": "OMA-Skill-Import" },
    redirect: "error",
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error(`GitHub request failed (HTTP ${response.status}).`);
  const length = Number(response.headers.get("content-length") ?? "0");
  if (length > limit) throw new Error("GitHub response is too large.");
  if (!response.body) throw new Error("GitHub response is empty.");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) { await reader.cancel(); throw new Error("GitHub response is too large."); }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

async function githubJson<T>(path: string, fetcher: Fetcher): Promise<T> {
  const body = (await githubBytes(`https://api.github.com${path}`, 20 * 1024 * 1024, fetcher)).toString("utf8");
  try { return JSON.parse(body) as T; } catch { throw new Error("GitHub returned an invalid response."); }
}

export async function resolveGithubSkills(source: GithubSource, fetcher: Fetcher = fetch) {
  const base = `/repos/${encodeURIComponent(source.owner)}/${encodeURIComponent(source.repo)}`;
  const repo = await githubJson<{ default_branch: string; license?: { spdx_id?: string } | null }>(base, fetcher);
  const ref = source.ref ?? repo.default_branch;
  const commit = await githubJson<{ sha: string; commit?: { tree?: { sha?: string } } }>(`${base}/commits/${encodeURIComponent(ref)}`, fetcher);
  const treeSha = commit.commit?.tree?.sha;
  if (!SHA.test(commit.sha) || typeof treeSha !== "string" || !SHA.test(treeSha)) throw new Error("GitHub did not return a valid commit and tree.");
  const tree = await githubJson<{ truncated?: boolean; tree: GithubTreeEntry[] }>(`${base}/git/trees/${treeSha}?recursive=1`, fetcher);
  if (tree.truncated || !Array.isArray(tree.tree)) throw new Error("GitHub repository tree is incomplete.");
  const within = (path: string) => !source.path || path === source.path || path.startsWith(`${source.path}/`);
  const candidates = tree.tree.filter((entry) => entry.type === "blob" && ["100644", "100755"].includes(entry.mode) && entry.path.split("/").at(-1) === "SKILL.md" && within(entry.path)).map((entry) => entry.path.slice(0, -"SKILL.md".length).replace(/\/$/, ""));
  if (!candidates.length) throw new Error("No SKILL.md found in the selected repository path.");
  return { source, commit: commit.sha, license: repo.license?.spdx_id ?? null, candidates, tree: tree.tree };
}

export async function loadGithubSkill(resolved: Awaited<ReturnType<typeof resolveGithubSkills>>, selectedPath: string, fetcher: Fetcher = fetch) {
  if (!resolved.candidates.includes(selectedPath)) throw new Error("Select a discovered Skill.");
  const prefix = selectedPath ? `${selectedPath}/` : "";
  const entries = resolved.tree.filter((entry) => entry.path.startsWith(prefix) && entry.type !== "tree" && !resolved.candidates.some((other) => other !== selectedPath && other.startsWith(prefix) && other !== "" && entry.path.startsWith(`${other}/`)));
  if (entries.length > MAX_FILES) throw new Error("Skill contains too many files.");
  let total = 0;
  const files: GithubSkillFile[] = [];
  for (const entry of entries) {
    if (entry.type !== "blob" || !["100644", "100755"].includes(entry.mode) || !SHA.test(entry.sha)) throw new Error("Skill contains unsupported file types.");
    const filename = entry.path.slice(prefix.length);
    if (!filename || filename.split("/").some((part) => !part || part === "." || part === "..") || filename.includes("\\")) throw new Error("Skill contains an unsafe path.");
    if ((entry.size ?? 0) > MAX_FILE) throw new Error("Skill contains an oversized file.");
    const rawPath = entry.path.split("/").map(encodeURIComponent).join("/");
    const rawUrl = `https://raw.githubusercontent.com/${encodeURIComponent(resolved.source.owner)}/${encodeURIComponent(resolved.source.repo)}/${resolved.commit}/${rawPath}`;
    const bytes = await githubBytes(rawUrl, MAX_FILE, fetcher);
    if (entry.size !== undefined && entry.size !== bytes.length) throw new Error("GitHub file size did not match its metadata.");
    const gitHash = createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
    if (gitHash !== entry.sha) throw new Error("GitHub file content failed verification.");
    total += bytes.length;
    if (total > MAX_TOTAL) throw new Error("Skill exceeds the total file size limit.");
    try { files.push({ filename, content: new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes), encoding: "utf8" }); }
    catch { files.push({ filename, content: bytes.toString("base64"), encoding: "base64" }); }
  }
  if (!files.some((file) => file.filename === "SKILL.md" && file.encoding === "utf8")) throw new Error("Skill must have a UTF-8 SKILL.md at its root.");
  return files;
}
