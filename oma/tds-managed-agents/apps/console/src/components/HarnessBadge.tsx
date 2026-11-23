import { harnessStatusClass, type HarnessManifest } from "../lib/harnesses";

interface HarnessBadgeProps {
  manifest: HarnessManifest;
  showStatus?: boolean;
}

export function HarnessBadge({ manifest, showStatus = false }: HarnessBadgeProps) {
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5">
      <span
        title={`${manifest.display_name} (${manifest.id})`}
        className="inline-flex max-w-full items-center rounded-full bg-bg-surface px-2 py-0.5 text-xs text-fg-muted"
      >
        <span className="truncate">{manifest.display_name}</span>
      </span>
      {showStatus && (
        <span
          className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs ${harnessStatusClass(manifest.status)}`}
        >
          {manifest.status}
        </span>
      )}
    </span>
  );
}
