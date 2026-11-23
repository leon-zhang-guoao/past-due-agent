import { useState, type FormEvent } from "react";
import { Link } from "react-router";
import { Page } from "../components/Page";
import { PageHeader } from "../components/PageHeader";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { useApiMutation, useApiQuery } from "../lib/useApiQuery";
import { METABASE_CONNECTION, sameMcpUrl, type RegisteredMcpResponse } from "../data/registered-mcp";

const registryPath = "/v1/mcp-registry";

export function IntegrationsMetabase() {
  const [endpoint, setEndpoint] = useState("");
  const [validationError, setValidationError] = useState("");
  const [shareEndpoint, setShareEndpoint] = useState(false);
  const registry = useApiQuery<RegisteredMcpResponse>(registryPath);
  const register = useApiMutation({ onSuccess: () => registry.refetch() });
  const instances = registry.data?.data.filter((entry) => entry.systems.includes("Metabase")) ?? [];

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setValidationError("");
    let url: URL | undefined;
    try {
      url = new URL(endpoint.trim());
    } catch {
      // Report malformed addresses with the same guidance as unsupported URLs.
    }
    if (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password ||
        url.search || url.hash || !url.pathname.endsWith("/api/metabase-mcp")) {
      setValidationError("Enter the HTTP(S) MCP endpoint ending in /api/metabase-mcp, without credentials, query parameters, or a fragment.");
      return;
    }
    if (registry.data?.data.some((entry) => sameMcpUrl(entry.url, url.href))) {
      setValidationError("This endpoint is already registered.");
      return;
    }
    register.mutate({
      path: registryPath,
      body: { ...METABASE_CONNECTION, url: url.href, visibility: shareEndpoint ? "workspace" : "private" },
    }, { onSuccess: () => { setEndpoint(""); setShareEndpoint(false); } });
  };

  return (
    <Page header={<PageHeader title="Metabase" subtitle="Connect a Metabase 64 instance to OMA Agents." />} className="max-w-3xl">
      <form onSubmit={submit} className="space-y-4 rounded-lg border border-border bg-bg p-4">
        <div className="space-y-2">
          <label htmlFor="metabase-mcp-endpoint" className="text-sm font-medium">Metabase MCP endpoint</label>
          <Input id="metabase-mcp-endpoint" type="url" required value={endpoint}
            placeholder="https://metabase.example.com/api/metabase-mcp"
            onChange={(event) => setEndpoint(event.currentTarget.value)} />
          <p className="text-sm text-fg-muted">Enable MCP in Metabase under Admin → AI → MCP, then copy its server URL.</p>
        </div>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={shareEndpoint} onChange={(event) => setShareEndpoint(event.currentTarget.checked)} />
          Share the endpoint with this workspace
        </label>
        <p className="text-sm text-fg-muted">Sharing makes the endpoint discoverable. Users still need a Vault credential to connect.</p>
        {(validationError || register.error) && <p role="alert" className="text-sm text-danger">{validationError || register.error?.message}</p>}
        <Button type="submit" disabled={register.isPending || !registry.isSuccess}>{register.isPending ? "Registering…" : "Register instance"}</Button>
      </form>

      <section className="mt-6 space-y-3" aria-label="Registered Metabase instances">
        <h2 className="font-semibold">Registered instances</h2>
        {registry.isLoading && <p role="status">Loading instances…</p>}
        {registry.isError && <p role="alert">Could not load registered instances.</p>}
        {registry.isSuccess && instances.length === 0 && <p className="text-sm text-fg-muted">No Metabase instances registered.</p>}
        {instances.map((entry) => (
          <p key={entry.id} className="break-all rounded-lg border border-border p-3 font-mono text-sm">{entry.url} <span className="font-sans text-fg-muted">· {entry.visibility === "workspace" ? "Workspace" : "Private"}</span></p>
        ))}
        <p className="text-sm text-fg-muted">
          In <Link to="/vaults" className="text-brand underline">Vaults</Link>, add an MCP credential and select the registered instance to sign in.
          Select the instance in your Agent’s MCP settings and review its allowed tools before publishing. Attach the credential’s Vault when starting a Session.
        </p>
      </section>
    </Page>
  );
}
