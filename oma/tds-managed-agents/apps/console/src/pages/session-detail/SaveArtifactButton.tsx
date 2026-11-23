import { useState } from "react";
import { Link } from "react-router";
import { useApi } from "../../lib/api";
import { queryClient } from "../../lib/query-client";

export function useSaveArtifact(sessionId: string, artifactId: string) {
  const { api } = useApi();
  const [savedId, setSavedId] = useState<string>();
  const [saving, setSaving] = useState(false);

  const save = async () => {
    setSaving(true);
    try {
      const saved = await api<{ id: string }>(
        `/v1/sessions/${encodeURIComponent(sessionId)}/outputs/artifacts/${encodeURIComponent(artifactId)}/save`,
        { method: "POST" },
      );
      setSavedId(saved.id);
      void queryClient.invalidateQueries({ queryKey: ["/v1/artifacts"] });
    } catch {
      // useApi reports the failure.
    } finally {
      setSaving(false);
    }
  };

  return { savedId, saving, save };
}

export function SaveArtifactButton({ sessionId, artifactId, className }: {
  sessionId: string;
  artifactId: string;
  className?: string;
}) {
  const { savedId, saving, save } = useSaveArtifact(sessionId, artifactId);
  if (savedId) return <Link className={className} to={`/artifacts?q=${encodeURIComponent(savedId)}`}>Saved to Artifacts</Link>;
  return <button type="button" className={className} disabled={saving} onClick={() => void save()}>
    {saving ? "Saving…" : "Save to Artifacts"}
  </button>;
}
