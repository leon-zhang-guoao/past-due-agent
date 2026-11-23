import { ExternalLinkIcon } from "lucide-react";

import { Page } from "../components/Page";
import { PageHeader } from "../components/PageHeader";
import { useApiQuery } from "../lib/useApiQuery";
import {
  capabilitySupportClass,
  harnessStatusClass,
  type HarnessManifest,
  type HarnessRegistryResponse,
} from "../lib/harnesses";

export function HarnessCatalog() {
  const {
    data,
    error,
    isLoading,
  } = useApiQuery<HarnessRegistryResponse>("/v1/harnesses");

  const manifests = data?.data ?? [];
  const message = error instanceof Error ? error.message : error ? String(error) : "";

  return (
    <Page
      header={
        <PageHeader
          title="Harness Catalog"
          subtitle="Execution engines available to OMA agents."
        />
      }
      className="max-w-5xl"
    >
      {message && (
        <div className="rounded-lg border border-danger/30 bg-danger-subtle px-4 py-3 text-sm text-danger">
          {message}
        </div>
      )}

      {isLoading && !data ? (
        <div className="text-sm text-fg-muted">Loading harnesses...</div>
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          {manifests.map((manifest) => (
            <HarnessCard key={manifest.id} manifest={manifest} />
          ))}
        </div>
      )}
    </Page>
  );
}

function HarnessCard({ manifest }: { manifest: HarnessManifest }) {
  const full = manifest.capabilities.filter((capability) => capability.support === "full").length;
  const partial = manifest.capabilities.filter((capability) => capability.support === "partial").length;
  const planned = manifest.capabilities.filter((capability) => capability.support === "planned").length;
  const docsUrl = manifest.docs_url?.startsWith("http") ? manifest.docs_url : undefined;
  const upstreamUrl = manifest.upstream?.url?.startsWith("http") ? manifest.upstream.url : docsUrl;

  return (
    <section className="rounded-lg border border-border bg-bg px-4 py-4">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="font-display text-base font-semibold text-fg">
              {manifest.display_name}
            </h2>
            <span className={`rounded-full px-2 py-0.5 text-xs ${harnessStatusClass(manifest.status)}`}>
              {manifest.status}
            </span>
          </div>
          <p className="mt-1 text-sm text-fg-muted">{manifest.description}</p>
        </div>
        {docsUrl && (
          <a
            href={docsUrl}
            className="inline-flex size-8 shrink-0 items-center justify-center rounded-md text-fg-muted hover:bg-bg-surface hover:text-fg"
            title="Open docs"
            target="_blank"
            rel="noreferrer"
          >
            <ExternalLinkIcon className="size-4" />
          </a>
        )}
      </div>

      <div className="mt-4 grid grid-cols-2 gap-x-4 gap-y-1 text-sm">
        <span className="text-fg-muted">Provider</span>
        <span className="truncate text-fg">{manifest.provider}</span>
        {manifest.upstream && (
          <>
            <span className="text-fg-muted">Upstream</span>
            <span className="min-w-0 text-fg">
              {upstreamUrl ? (
                <a
                  href={upstreamUrl}
                  className="inline-flex min-w-0 items-center gap-1 text-primary hover:underline"
                  target="_blank"
                  rel="noreferrer"
                >
                  <span className="truncate">{manifest.upstream.name}</span>
                  <ExternalLinkIcon className="size-3 shrink-0" />
                </a>
              ) : (
                manifest.upstream.name
              )}
              <span className="ml-1 text-fg-muted">· {manifest.upstream.attribution}</span>
            </span>
          </>
        )}
        <span className="text-fg-muted">Version</span>
        <span className="truncate font-mono text-xs text-fg">{manifest.version}</span>
        <span className="text-fg-muted">Availability</span>
        <span className="text-fg">
          {manifest.installed ? "Installed" : "Not installed"}
          {manifest.enabled ? "" : " / disabled"}
        </span>
      </div>

      <div className="mt-4 flex flex-wrap gap-1.5 text-xs">
        <span className="rounded-full bg-success-subtle px-2 py-0.5 text-success">
          {full} full
        </span>
        <span className="rounded-full bg-info-subtle px-2 py-0.5 text-info">
          {partial} partial
        </span>
        <span className="rounded-full bg-bg-surface px-2 py-0.5 text-fg-muted">
          {planned} planned
        </span>
      </div>

      <div className="mt-4 space-y-2">
        {manifest.capabilities.map((capability) => (
          <div key={capability.key} className="rounded-md border border-border/70 px-3 py-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-medium text-fg">{capability.label}</span>
              <span className={`rounded-full px-2 py-0.5 text-xs ${capabilitySupportClass(capability.support)}`}>
                {capability.support}
              </span>
              <span className="rounded-full bg-bg-surface px-2 py-0.5 text-xs text-fg-muted">
                {capability.source}
              </span>
            </div>
            <p className="mt-1 text-xs leading-relaxed text-fg-muted">
              {capability.description}
            </p>
          </div>
        ))}
      </div>

      {manifest.tools && manifest.tools.length > 0 && (
        <div className="mt-4">
          <div className="mb-2 flex items-center justify-between gap-2">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-fg-muted">
              Native capabilities
            </h3>
            <span className="text-[11px] text-fg-subtle">
              {manifest.tools.filter((tool) => tool.configurable).length} configurable
            </span>
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            {manifest.tools.map((tool) => (
              <div
                key={tool.key}
                className="rounded-md border border-border/70 bg-bg-surface/40 px-3 py-2"
              >
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="font-mono text-xs font-medium text-fg">{tool.key}</span>
                  <span className="rounded-full bg-bg px-1.5 py-0.5 text-[10px] text-fg-muted">
                    {tool.kind}
                  </span>
                  <span className={`text-[10px] ${tool.default_enabled ? "text-success" : "text-fg-subtle"}`}>
                    {tool.default_enabled ? "default on" : "default off"}
                  </span>
                </div>
                <p className="mt-1 text-xs leading-relaxed text-fg-muted">
                  {tool.description}
                </p>
                {tool.requires?.length ? (
                  <p className="mt-1 text-[10px] text-fg-subtle">
                    Requires: {tool.requires.join(", ")}
                  </p>
                ) : null}
              </div>
            ))}
          </div>
        </div>
      )}

      {(manifest.compatibility?.supported_oma_tools?.length
        || manifest.compatibility?.conflicts?.length) && (
        <div className="mt-4 rounded-md border border-border/70 bg-bg-surface/30 px-3 py-2 text-xs">
          {manifest.compatibility.supported_oma_tools?.length ? (
            <p className="text-fg-muted">
              <span className="font-medium text-fg">OMA backend tools:</span>{" "}
              <span className="font-mono">
                {manifest.compatibility.supported_oma_tools.join(", ")}
              </span>
            </p>
          ) : null}
          {manifest.compatibility.conflicts?.length ? (
            <p className="mt-1 text-fg-muted">
              <span className="font-medium text-fg">Not in this beta:</span>{" "}
              {manifest.compatibility.conflicts.join(", ")}
            </p>
          ) : null}
        </div>
      )}
    </section>
  );
}
