import { useEffect, useRef, useState } from "react";
import type { ArtifactPreviewGrant } from "@open-managed-agents/api-types";
import { ArrowLeftIcon, Maximize2Icon, Minimize2Icon, XIcon } from "lucide-react";
import { useApi } from "../../lib/api";
import { OutputDownloadLink } from "./Panels";

export interface ArtifactPreviewSelection {
  filename: string;
  previewPath: string;
  downloadPath: string;
}

export function ArtifactPreview({ selection, onClose, subtitle, closeLabel, className, frameClassName }: {
  selection: ArtifactPreviewSelection;
  onClose?: () => void;
  subtitle?: string;
  closeLabel?: string;
  className?: string;
  frameClassName?: string;
}) {
  const { api } = useApi();
  const previewRef = useRef<HTMLElement>(null);
  const [attempt, setAttempt] = useState(0);
  const [frame, setFrame] = useState<{ url: string } | { error: string }>();
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [fullscreenError, setFullscreenError] = useState(false);
  const { filename, previewPath, downloadPath } = selection;
  useEffect(() => {
    const controller = new AbortController();
    setFrame(undefined);
    void api<ArtifactPreviewGrant>(previewPath, {
      method: "POST", body: "{}", quiet: true, signal: controller.signal,
    }).then((grant) => {
      const url = new URL(grant.url);
      if (!["http:", "https:"].includes(url.protocol) || url.origin !== window.location.origin) throw new Error();
      if (!controller.signal.aborted) setFrame({ url: url.href });
    }).catch(() => {
      if (!controller.signal.aborted) setFrame({ error: "Preview unavailable. Download the Artifact to inspect it." });
    });
    return () => controller.abort();
  }, [api, previewPath, attempt]);

  useEffect(() => {
    const syncFullscreen = () => setIsFullscreen(document.fullscreenElement === previewRef.current);
    document.addEventListener("fullscreenchange", syncFullscreen);
    return () => document.removeEventListener("fullscreenchange", syncFullscreen);
  }, []);

  const toggleFullscreen = async () => {
    setFullscreenError(false);
    try {
      if (document.fullscreenElement === previewRef.current) {
        await document.exitFullscreen();
      } else {
        await previewRef.current?.requestFullscreen();
      }
    } catch {
      setFullscreenError(true);
    }
  };

  return (
    <section ref={previewRef} aria-label={`Preview of ${filename}`} className={className ?? (onClose
      ? "flex h-full w-[min(52rem,60vw)] min-w-0 shrink-0 flex-col border-l border-border bg-bg max-sm:absolute max-sm:inset-0 max-sm:z-30 max-sm:w-full"
      : "flex min-h-[min(62vh,40rem)] flex-col")}>
      <header className="flex flex-wrap items-center gap-3 border-b border-border px-4 py-3 text-sm">
        <div className="mr-auto min-w-0">
          <h2 className="break-all font-medium">{filename}</h2>
          {subtitle && <p className="mt-0.5 break-all text-xs text-fg-muted">{subtitle}</p>}
        </div>
        <OutputDownloadLink href={downloadPath} filename={filename} className="text-info hover:underline">Download</OutputDownloadLink>
        <button type="button" aria-label={isFullscreen ? "Exit fullscreen preview" : "Enter fullscreen preview"}
          title={isFullscreen ? "Exit fullscreen" : "View fullscreen"} onClick={() => void toggleFullscreen()}
          className="inline-flex size-8 items-center justify-center rounded-md text-fg-muted hover:bg-bg-surface hover:text-fg">
          {isFullscreen ? <Minimize2Icon aria-hidden="true" className="size-4" /> : <Maximize2Icon aria-hidden="true" className="size-4" />}
        </button>
        <button type="button" className="text-info hover:underline" onClick={() => setAttempt((value) => value + 1)}>
          Reload preview
        </button>
        {onClose && <button type="button" aria-label={closeLabel ?? "Close preview"} onClick={onClose} className="inline-flex size-8 items-center justify-center rounded-md text-fg-muted hover:bg-bg-surface hover:text-fg">
          {closeLabel ? <ArrowLeftIcon className="size-4" /> : <XIcon className="size-4" />}
        </button>}
      </header>
      {fullscreenError && <p role="status" className="border-b border-border px-4 py-2 text-xs text-fg-muted">Fullscreen preview could not be opened in this browser.</p>}
      {!frame && <p role="status" className="p-4 text-sm text-fg-muted">Opening preview…</p>}
      {frame && "error" in frame && <p role="alert" className="p-4 text-sm text-fg-muted">{frame.error}</p>}
      {frame && "url" in frame && <>
        <iframe title={`Preview of ${filename}`} src={frame.url} referrerPolicy="no-referrer"
          className={`${frameClassName ?? "min-h-[min(55vh,34rem)]"} w-full flex-1 bg-white`}
          onError={() => setFrame({ error: "Preview unavailable. Download the Artifact to inspect it." })} />
        <p className="px-4 py-2 text-xs text-fg-muted">If the preview is blank or incomplete, download the Artifact.</p>
      </>}
    </section>
  );
}
