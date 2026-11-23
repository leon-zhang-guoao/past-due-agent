import { useState, type JSX } from "react";
import { Modal } from "./Modal";
import { MCP_REGISTRY, type McpRegistryEntry } from "../data/mcp-registry";
import { sameMcpUrl, type RegisteredMcpConnection } from "../data/registered-mcp";

interface Props {
  open: boolean;
  onClose: () => void;
  alreadyAddedUrls: ReadonlyArray<string>;
  registeredConnections: ReadonlyArray<RegisteredMcpConnection>;
  onPick: (entry: McpRegistryEntry) => void;
}

export function BusinessConnectionPickerModal({ open, onClose, alreadyAddedUrls, registeredConnections, onPick }: Props): JSX.Element {
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState("All");
  const catalog = MCP_REGISTRY.filter((entry) => entry.business);
  const categories = ["All", ...(registeredConnections.length ? ["Organization"] : []), ...new Set(catalog.map((entry) => entry.business!.category))];
  const query = search.trim().toLowerCase();
  const matches = catalog.filter((entry) => {
    const info = entry.business!;
    return (category === "All" || info.category === category)
      && (!query || [info.system, info.category, info.description, ...info.data].some((value) => value.toLowerCase().includes(query)));
  });
  const organizationMatches = registeredConnections.filter((entry) =>
    !MCP_REGISTRY.some((known) => sameMcpUrl(known.url, entry.url))
      && (category === "All" || category === "Organization")
      && (!query || [entry.name, entry.description, ...entry.systems, ...entry.data].some((value) => value.toLowerCase().includes(query))),
  );
  const close = () => {
    setSearch("");
    setCategory("All");
    onClose();
  };

  return <Modal open={open} onClose={close} title="Choose a system or data source" subtitle="Explore systems your agent can be configured to use." maxWidth="max-w-2xl">
    <div className="space-y-4">
      <p className="rounded-lg bg-bg-surface px-3 py-2 text-xs leading-relaxed text-fg-muted">
        Data shown here describes typical uses. Your agent can access only what your organization connects and authorizes. You can add credentials when starting a session.
      </p>
      <input
        aria-label="Search systems and data"
        value={search}
        onChange={(event) => setSearch(event.target.value)}
        placeholder="Search a system or type of data"
        className="w-full rounded-md border border-border bg-bg px-3 py-2 text-sm text-fg outline-none focus:border-brand"
        autoFocus
      />
      <div className="flex flex-wrap gap-2" aria-label="Connection categories">
        {categories.map((item) => <button key={item} type="button" onClick={() => setCategory(item)} aria-pressed={category === item}
          className={`rounded-full border px-3 py-1 text-xs ${category === item ? "border-brand bg-brand-subtle text-brand" : "border-border text-fg-muted hover:bg-bg-surface"}`}>{item}</button>)}
      </div>
      {organizationMatches.length > 0 && <section aria-label="Registered connections">
        <h3 className="mb-2 text-sm font-semibold text-fg">Registered connections</h3>
        <div className="grid gap-3 sm:grid-cols-2">
          {organizationMatches.map((entry) => {
            const added = alreadyAddedUrls.some((url) => sameMcpUrl(url, entry.url));
            return <button key={entry.id} type="button" disabled={added} onClick={() => { onPick({ ...entry, id: entry.url }); close(); }}
              className="rounded-xl border border-border bg-bg p-4 text-left hover:border-brand disabled:cursor-default disabled:opacity-60">
              <div className="flex items-center justify-between gap-2"><span className="font-medium text-fg">{entry.name}</span><span className="text-xs text-fg-muted">{added ? "Added" : "Add"}</span></div>
              <p className="mt-2 text-xs text-fg-muted">{entry.description || "No description yet"}</p>
              <p className="mt-2 text-xs text-fg-subtle">{entry.visibility === "private" ? "Private" : "Workspace"}{entry.systems.length ? ` · ${entry.systems.join(", ")}` : ""}</p>
              {entry.data.length > 0 && <div className="mt-2 flex flex-wrap gap-1.5">{entry.data.map((item) => <span key={item} className="rounded-full bg-bg-surface px-2 py-1 text-xs text-fg-muted">{item}</span>)}</div>}
            </button>;
          })}
        </div>
      </section>}
      {matches.length > 0 && <h3 className="text-sm font-semibold text-fg">Featured connections</h3>}
      <div className="grid gap-3 sm:grid-cols-2">
        {matches.map((entry) => {
          const info = entry.business!;
          const added = alreadyAddedUrls.includes(entry.url);
          return <button key={entry.id} type="button" disabled={added} onClick={() => { onPick(entry); close(); }}
            className="rounded-xl border border-border bg-bg p-4 text-left hover:border-brand disabled:cursor-default disabled:opacity-60">
            <div className="flex items-center gap-2">
              {entry.icon ? <img src={entry.icon} alt="" loading="lazy" className="h-6 w-6 rounded" /> : <span className="h-6 w-6 rounded bg-bg-surface" />}
              <span className="font-medium text-fg">{info.system}</span>
              <span className="ml-auto text-xs text-fg-muted">{added ? "Added" : "Add"}</span>
            </div>
            <p className="mt-2 text-xs font-medium text-brand">{info.category}</p>
            <p className="mt-1 text-sm text-fg-muted">{info.description}</p>
            <div className="mt-3 flex flex-wrap gap-1.5" aria-label={`${info.system} typical data`}>
              {info.data.map((item) => <span key={item} className="rounded-full bg-bg-surface px-2 py-1 text-xs text-fg-muted">{item}</span>)}
            </div>
          </button>;
        })}
      </div>
      {matches.length === 0 && organizationMatches.length === 0 && <p className="py-5 text-center text-sm text-fg-muted">No matching systems or data types.</p>}
    </div>
  </Modal>;
}
