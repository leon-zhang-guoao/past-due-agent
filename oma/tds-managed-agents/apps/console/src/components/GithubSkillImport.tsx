import { useEffect, useState } from "react";
import { Modal } from "./Modal";
import { Button } from "./ui/button";
import { useApi } from "../lib/api";

interface Finding { severity: string; file: string; line?: number; message: string; suggestion: string }
interface Preview {
  repository: string;
  commit: string;
  license: string | null;
  candidates: string[];
  path?: string;
  metadata?: { name?: string; description?: string };
  files?: Array<{ filename: string; content: string; encoding: "utf8" | "base64"; size_bytes: number }>;
  governance?: { status: string; risk_tier: string; checksum: string; findings: Finding[] };
  compatibility?: string[];
}

export function GithubSkillImport({ open, onClose, onInstalled, skillId, initialSource }: { open: boolean; onClose: () => void; onInstalled: () => void; skillId?: string; initialSource?: string }) {
  const { api } = useApi();
  const [source, setSource] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [visibility, setVisibility] = useState<"private" | "workspace">("private");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!open || !initialSource) return;
    let active = true;
    setSource(initialSource); setPreview(null); setError(""); setBusy(true);
    void api<Preview>("/v1/skills/github/preview", { method: "POST", body: JSON.stringify({ source: initialSource }) })
      .then((result) => { if (active) setPreview(result); })
      .catch((e: unknown) => { if (active) setError(e instanceof Error ? e.message : "Could not inspect repository."); })
      .finally(() => { if (active) setBusy(false); });
    return () => { active = false; };
  }, [open, initialSource, api]);

  const inspect = async (path?: string) => {
    setBusy(true); setError(""); setPreview(null);
    try {
      setPreview(await api<Preview>("/v1/skills/github/preview", { method: "POST", body: JSON.stringify({ source, ...(path !== undefined ? { path } : {}) }) }));
    } catch (e) { setError(e instanceof Error ? e.message : "Could not inspect repository."); }
    finally { setBusy(false); }
  };
  const install = async () => {
    if (!preview?.governance || preview.path === undefined || preview.governance.status !== "available") return;
    setBusy(true); setError("");
    try {
      await api(skillId ? `/v1/skills/${encodeURIComponent(skillId)}/github/version` : "/v1/skills/github/install", { method: "POST", body: JSON.stringify({ source, path: preview.path, commit: preview.commit, checksum: preview.governance.checksum, ...(!skillId ? { visibility } : {}) }) });
      setSource(""); setPreview(null); onInstalled(); onClose();
    } catch (e) { setError(e instanceof Error ? e.message : "Could not install skill."); }
    finally { setBusy(false); }
  };
  const close = () => { if (!busy) { setSource(""); setPreview(null); setError(""); onClose(); } };

  return <Modal open={open} onClose={close} title={skillId ? "Update from GitHub" : "Install from GitHub"} subtitle="Find a public Skill and review its security checks before installing." maxWidth="max-w-2xl" footer={<>
    <Button variant="ghost" disabled={busy} onClick={close}>Cancel</Button>
    <Button disabled={busy || !preview?.governance || preview.governance.status !== "available"} onClick={() => void install()}>{busy ? "Working…" : skillId ? "Publish update" : "Install skill"}</Button>
  </>}>
    <div className="space-y-5">
      <div><label htmlFor="github-skill-source" className="block text-sm font-medium mb-1">Repository or GitHub URL</label>
        <div className="flex gap-2"><input id="github-skill-source" className="min-w-0 flex-1 rounded-md border border-border bg-bg px-3 py-2 text-sm" placeholder="owner/repository" value={source} disabled={busy} onChange={(event) => { setSource(event.target.value); setPreview(null); setError(""); }} /><Button variant="outline" disabled={!source.trim() || busy} onClick={() => void inspect()}>Find skills</Button></div>
      </div>
      {error && <p role="alert" className="rounded-md bg-danger-subtle p-3 text-sm text-danger">{error}</p>}
      {busy && <p role="status" className="text-sm text-fg-muted">Checking the repository…</p>}
      {preview && <section className="space-y-3"><h3 className="font-medium">Choose a skill</h3>
        <p className="text-xs text-fg-muted break-all">{preview.repository} · {preview.commit} · {preview.license ?? "License not provided"}</p>
        {preview.candidates.map((path) => <button key={path} type="button" className={`block w-full rounded-md border p-3 text-left text-sm ${preview.path === path ? "border-brand bg-brand-subtle" : "border-border"}`} disabled={busy} onClick={() => void inspect(path)}>{path || "Repository root"}</button>)}
      </section>}
      {preview?.governance && <section className="space-y-3 border-t border-border pt-4"><h3 className="font-medium">Review before installing</h3>
        <p className="text-sm">{preview.metadata?.name} {preview.metadata?.description && `— ${preview.metadata.description}`}</p>
        <p className="text-sm font-medium">Security: {preview.governance.risk_tier} · {preview.governance.status}</p>
        {preview.governance.findings.map((finding, index) => <div key={`${finding.file}-${index}`} className="rounded-md bg-bg-surface p-3 text-sm"><strong>{finding.severity}: {finding.file}{finding.line ? `:${finding.line}` : ""}</strong><p>{finding.message}</p><p className="text-fg-muted">{finding.suggestion}</p></div>)}
        {preview.compatibility?.map((note) => <p key={note} className="text-sm text-fg-muted">{note}</p>)}
        <p className="text-sm text-fg-muted">Installing a Skill does not bind it to an Agent.</p>
        <details><summary className="cursor-pointer text-sm">Files ({preview.files?.length ?? 0})</summary><ul className="mt-2 space-y-1 text-xs text-fg-muted">{preview.files?.map((file) => <li key={file.filename}><details><summary className="cursor-pointer break-all">{file.filename} · {file.size_bytes} bytes</summary><pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-all rounded-md bg-bg-surface p-3">{file.encoding === "base64" ? `Binary content (base64):\n${file.content}` : file.content}</pre></details></li>)}</ul></details>
        {!skillId && <div><label htmlFor="github-skill-visibility" className="block text-sm font-medium mb-1">Visibility</label><select id="github-skill-visibility" value={visibility} onChange={(event) => setVisibility(event.target.value as "private" | "workspace")} className="w-full rounded-md border border-border bg-bg px-3 py-2 text-sm"><option value="private">Private</option><option value="workspace">Workspace</option></select></div>}
      </section>}
    </div>
  </Modal>;
}
