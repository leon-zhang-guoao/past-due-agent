import { useEffect, useRef, useState } from "react";
import { useApi } from "../../lib/api";
import type { CollectedArtifact } from "./Panels";

export interface PaperlessDestination { id: string; name: string }
export interface ArtifactPublication {
  id: string; artifact_id: string; status: "pending" | "reconciling" | "succeeded" | "failed" | "integrity_failed";
  task_id: string | null; document_id: number | null; document_url: string | null; error: string | null;
}

export function PaperlessArtifactPublication({ sessionId, artifact, destinations, onOutputsChanged, onlySelected = false }: {
  sessionId: string;
  artifact?: CollectedArtifact;
  destinations: PaperlessDestination[];
  onOutputsChanged?: () => void;
  onlySelected?: boolean;
}) {
  const { api } = useApi();
  const apiRef = useRef(api);
  apiRef.current = api;
  const [connectionId, setConnectionId] = useState(destinations[0]?.id ?? "");
  const [title, setTitle] = useState("");
  const [tags, setTags] = useState("");
  const [documentType, setDocumentType] = useState("");
  const [customFields, setCustomFields] = useState("");
  const [publications, setPublications] = useState<ArtifactPublication[]>([]);
  const [submittedArtifact, setSubmittedArtifact] = useState<string>();
  const [err, setErr] = useState<string | null>(null);
  const [publishing, setPublishing] = useState(false);

  const destination = destinations.some((entry) => entry.id === connectionId) ? connectionId : destinations[0]?.id;
  const artifactId = onlySelected ? artifact?.id : undefined;
  const visiblePublications = artifactId ? publications.filter((item) => item.artifact_id === artifactId) : publications;
  useEffect(() => {
    let active = true;
    void apiRef.current<{ data: ArtifactPublication[] }>(`/v1/sessions/${sessionId}/outputs/publications`)
      .then((value) => { if (active) setPublications((current) => [...current, ...value.data.filter((item) => !current.some((entry) => entry.id === item.id))]); })
      .catch((error) => { if (active) setErr(error instanceof Error ? error.message : String(error)); });
    return () => { active = false; };
  }, [sessionId]);

  useEffect(() => {
    if (artifact) {
      setTitle(artifact.filename);
      setSubmittedArtifact(undefined);
    }
  }, [artifact]);

  useEffect(() => {
    const pending = publications.filter((item) => item.status === "pending" && (!artifactId || item.artifact_id === artifactId));
    if (!pending.length) return;
    const timer = window.setInterval(() => {
      void Promise.all(pending.map((item) =>
        apiRef.current<ArtifactPublication>(`/v1/sessions/${sessionId}/outputs/publications/${item.id}`)))
        .then((updated) => {
          setPublications((current) => current.map((item) => updated.find((value) => value.id === item.id) ?? item));
          if (updated.some((item) => item.status !== "pending")) onOutputsChanged?.();
        })
        .catch((error) => setErr(error instanceof Error ? error.message : String(error)));
    }, 2000);
    return () => window.clearInterval(timer);
  }, [publications, sessionId, onOutputsChanged, artifactId]);

  const publish = async () => {
    if (!artifact || !destination) return;
    setPublishing(true); setErr(null);
    try {
      const tagIds = tags.trim() ? tags.split(",").map((part) => Number(part.trim())) : [];
      if (tagIds.some((id) => !Number.isSafeInteger(id) || id < 1)) throw new Error("Tags must be comma-separated numeric IDs");
      const fields = customFields.trim() ? JSON.parse(customFields) as unknown : {};
      if (!fields || typeof fields !== "object" || Array.isArray(fields)) throw new Error("Custom fields must be a JSON object keyed by field ID");
      const result = await api<ArtifactPublication>(`/v1/sessions/${sessionId}/outputs/publications`, {
        method: "POST", body: JSON.stringify({ artifact_id: artifact.id, connection_id: destination, mode: "create",
          ...(title.trim() ? { title: title.trim() } : {}), tags: tagIds,
          ...(documentType.trim() ? { document_type: Number(documentType) } : {}), custom_fields: fields }),
      });
      setPublications((current) => [result, ...current.filter((item) => item.id !== result.id)]);
      setSubmittedArtifact(artifact.id);
      onOutputsChanged?.();
    } catch (error) { setErr(error instanceof Error ? error.message : String(error)); }
    finally { setPublishing(false); }
  };

  return <>
    {err && <p role="alert" className="mt-2 text-danger">{err}</p>}
    {artifact && submittedArtifact !== artifact.id && destinations.length > 0 && <form className="mt-4 space-y-2 rounded border border-border p-3" onSubmit={(event) => { event.preventDefault(); void publish(); }}>
      <div className="font-semibold">Create Paperless document</div>
      <select aria-label="Paperless connection" value={destination} onChange={(event) => setConnectionId(event.target.value)} className="w-full border border-border bg-bg-surface p-1">
        {destinations.map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
      </select>
      <input aria-label="Document title" value={title} onChange={(event) => setTitle(event.target.value)} placeholder="Title" className="w-full border border-border bg-bg-surface p-1" />
      <input aria-label="Tag IDs" value={tags} onChange={(event) => setTags(event.target.value)} placeholder="Tag IDs, comma separated" className="w-full border border-border bg-bg-surface p-1" />
      <input aria-label="Document type ID" value={documentType} onChange={(event) => setDocumentType(event.target.value)} placeholder="Document type ID" className="w-full border border-border bg-bg-surface p-1" />
      <textarea aria-label="Custom fields" value={customFields} onChange={(event) => setCustomFields(event.target.value)} placeholder='Custom fields JSON, e.g. {"1":"x"}' className="w-full border border-border bg-bg-surface p-1" />
      <button type="submit" disabled={publishing || !destination} className="rounded bg-info px-2 py-1 text-white disabled:opacity-50">{publishing ? "Submitting…" : "Publish"}</button>
    </form>}
    {visiblePublications.length > 0 && <div className="mt-4 space-y-2"><div className="font-semibold">Paperless publications</div>
      {visiblePublications.map((item) => <div key={item.id} className="rounded border border-border p-2">
        <div>{item.status}{item.task_id ? ` · task ${item.task_id}` : ""}</div>
        {item.error && <div className="text-danger">{item.error}</div>}
        {item.status === "reconciling" && <button type="button" className="text-info hover:underline" onClick={() => {
          void api<ArtifactPublication>(`/v1/sessions/${sessionId}/outputs/publications/${item.id}`)
            .then((updated) => setPublications((current) => current.map((entry) => entry.id === updated.id ? updated : entry)))
            .catch((error) => setErr(error instanceof Error ? error.message : String(error)));
        }}>Reconcile with Paperless</button>}
        {item.document_url && <a href={item.document_url} target="_blank" rel="noopener noreferrer" className="text-info hover:underline">Document {item.document_id}</a>}
      </div>)}
    </div>}
  </>;
}
