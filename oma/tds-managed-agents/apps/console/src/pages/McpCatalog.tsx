import { useMemo, useState } from "react";
import { Cable } from "lucide-react";
import { Link } from "react-router";
import { METABASE_CONNECTION } from "../data/registered-mcp";

import { Page } from "../components/Page";
import { PageHeader } from "../components/PageHeader";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { MCP_REGISTRY, type McpRegistryEntry } from "../data/mcp-registry";
import type { RegisteredMcpConnection, RegisteredMcpResponse } from "../data/registered-mcp";
import { useApiQuery } from "../lib/useApiQuery";
import { sameMcpUrl } from "../data/registered-mcp";

interface CatalogEntry {
  id: string;
  name: string;
  url: string;
  type: string;
  description: string;
  systems: string[];
  data: string[];
  category?: string;
  source: "Built-in" | "Registered";
}

function builtInEntry(entry: McpRegistryEntry): CatalogEntry {
  return {
    id: `builtin:${entry.id}`,
    name: entry.name,
    url: entry.url,
    type: entry.type ?? "http",
    description: entry.business?.description ?? "",
    systems: entry.business ? [entry.business.system] : [],
    data: entry.business?.data ?? [],
    category: entry.business?.category,
    source: "Built-in",
  };
}

const metabaseTemplate: CatalogEntry = {
  ...METABASE_CONNECTION,
  id: "builtin:metabase",
  url: "",
  systems: [...METABASE_CONNECTION.systems],
  data: [...METABASE_CONNECTION.data],
  source: "Built-in",
};

function registeredEntry(entry: RegisteredMcpConnection): CatalogEntry {
  return {
    id: `registered:${entry.id}`,
    name: entry.name,
    url: entry.url,
    type: entry.type,
    description: entry.description,
    systems: entry.systems,
    data: entry.data,
    source: "Registered",
  };
}

function hasBusinessMetadata(entry: CatalogEntry): boolean {
  return !!entry.description.trim() || entry.systems.length > 0 || entry.data.length > 0;
}

function matchesSearch(entry: CatalogEntry, search: string): boolean {
  if (!search) return true;
  const haystack = [entry.name, entry.url, entry.description, entry.category, ...entry.systems, ...entry.data]
    .filter(Boolean)
    .join(" ")
    .toLocaleLowerCase();
  return haystack.includes(search);
}

function MetadataValue({ values }: { values: string[] }) {
  return values.length > 0
    ? <span className="text-fg">{values.join(", ")}</span>
    : <span className="text-fg-muted">Not provided</span>;
}

function CatalogCard({ entry }: { entry: CatalogEntry }) {
  const metadataProvided = hasBusinessMetadata(entry);

  return (
    <details className="rounded-lg border border-border bg-bg">
      <summary className="flex cursor-pointer list-none items-center gap-3 px-4 py-3 [&::-webkit-details-marker]:hidden">
        <Cable className="size-4 shrink-0 text-fg-muted" aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate font-medium text-fg">{entry.name}</span>
        <span className="rounded-full bg-bg-surface px-2 py-0.5 text-xs text-fg-muted">{entry.source}</span>
      </summary>
      <div className="space-y-4 border-t border-border px-4 py-4 text-sm">
        {!metadataProvided && (
          <p className="rounded-md bg-bg-surface px-3 py-2 text-fg-muted">
            Business metadata not provided
          </p>
        )}
        {entry.description && <p className="text-fg-muted">{entry.description}</p>}
        <dl className="grid gap-x-4 gap-y-2 sm:grid-cols-[max-content_1fr]">
          <dt className="text-fg-muted">System</dt>
          <dd><MetadataValue values={entry.systems} /></dd>
          {entry.category && <><dt className="text-fg-muted">Category</dt><dd className="text-fg">{entry.category}</dd></>}
          <dt className="text-fg-muted">Data described</dt>
          <dd><MetadataValue values={entry.data} /></dd>
          <dt className="text-fg-muted">Server URL</dt>
          <dd className="break-all text-xs text-fg">{entry.url
            ? <span className="font-mono">{entry.url}</span>
            : <Link to="/integrations/metabase" className="text-brand underline">Configure a Metabase instance</Link>}
          </dd>
          <dt className="text-fg-muted">Transport</dt>
          <dd className="text-fg">{entry.type.toUpperCase()}</dd>
        </dl>
        <p className="text-xs text-fg-subtle">
          Catalog details describe the connection only. Credentials and live connectivity are not verified here.
        </p>
      </div>
    </details>
  );
}

export function McpCatalog() {
  const { data, error, isLoading, refetch } = useApiQuery<RegisteredMcpResponse>("/v1/mcp-registry");
  const [query, setQuery] = useState("");
  const registered = data?.data ?? [];

  const entries = useMemo(() => {
    const builtIns = [...MCP_REGISTRY.map(builtInEntry), metabaseTemplate];
    const custom = registered
      .filter((entry) => !MCP_REGISTRY.some((known) => sameMcpUrl(known.url, entry.url)))
      .map(registeredEntry);
    return [...builtIns, ...custom];
  }, [registered]);

  const normalizedQuery = query.trim().toLocaleLowerCase();
  const visibleEntries = entries.filter((entry) => matchesSearch(entry, normalizedQuery));

  return (
    <Page
      header={<PageHeader title="Connectors Catalog" subtitle="Explore built-in and registered systems you can discover. Use depends on agent configuration and any required authorization." />}
      className="max-w-5xl"
    >
      <div className="space-y-4">
        <label className="sr-only" htmlFor="mcp-catalog-search">Search the Connectors Catalog</label>
        <Input
          id="mcp-catalog-search"
          type="search"
          role="searchbox"
          aria-label="Search the Connectors Catalog"
          placeholder="Search by name, system, use, data or endpoint"
          value={query}
          onChange={(event) => setQuery(event.currentTarget.value)}
        />

        {isLoading && !data ? (
          <p role="status" className="text-sm text-fg-muted">Loading Connectors Catalog…</p>
        ) : error ? (
          <div role="alert" className="space-y-2 rounded-lg border border-danger/30 bg-danger-subtle px-4 py-3 text-sm text-danger">
            <p>Could not load the Connectors Catalog. {error instanceof Error ? error.message : "Please try again."}</p>
            <Button variant="outline" onClick={() => void refetch()}>Retry</Button>
          </div>
        ) : visibleEntries.length === 0 ? (
          <p role="status" className="rounded-lg border border-border px-4 py-6 text-center text-sm text-fg-muted">
            {entries.length === 0
              ? "No connectors are available in this workspace."
              : "No connectors match your search."}
          </p>
        ) : (
          <div className="space-y-3" aria-label="Discoverable connectors">
            {visibleEntries.map((entry) => <CatalogCard key={entry.id} entry={entry} />)}
          </div>
        )}
      </div>
    </Page>
  );
}
