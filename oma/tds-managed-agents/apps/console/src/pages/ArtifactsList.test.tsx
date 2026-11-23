import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { expect, it, vi } from "vitest";

const api = vi.hoisted(() => vi.fn());
vi.mock("../lib/api", () => ({ getActiveTenantId: () => "tenant-1", useApi: () => ({ api }) }));

import { ArtifactsList } from "./ArtifactsList";

it("archives a collected file from the library using its source session", async () => {
  const artifact = {
    id: `artifact-${"b".repeat(64)}`, filename: "report.pdf", size_bytes: 7, collection_status: "complete",
  };
  const publicationsPath = "/v1/sessions/session-1/outputs/publications";
  api.mockImplementation(async (path: string, init?: RequestInit) => {
    if (path === "/v1/artifacts?limit=50") return { data: [], has_more: false };
    if (path === "/v1/sessions?limit=12") return { data: [{ id: "session-1", title: "Monthly report" }] };
    if (path === "/v1/sessions/session-1/outputs") return { artifacts: [
      artifact, { ...artifact, id: "expired", filename: "expired.pdf", expires_at: "2000-01-01T00:00:00Z" },
    ] };
    if (path === "/v1/paperless-connections/available") return { data: [{ id: "archive", name: "Archive" }] };
    if (path === publicationsPath && init?.method === "POST") {
      return { id: "publication-1", artifact_id: artifact.id, status: "succeeded", document_id: 42,
        document_url: "https://paperless.example.test/documents/42/details" };
    }
    if (path === publicationsPath) return { data: [] };
    throw new Error(`Unexpected API path ${path}`);
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><MemoryRouter><ArtifactsList /></MemoryRouter></QueryClientProvider>);

  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Recent Session outputs" }));
  await user.click(await screen.findByRole("button", { name: "More actions for report.pdf" }));
  await user.click(await screen.findByRole("menuitem", { name: "Archive to Paperless…" }));
  expect(screen.queryByText("expired.pdf")).toBeNull();
  expect(screen.getByRole("dialog", { name: "Archive to Paperless" })).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Publish" }));
  expect(api).toHaveBeenCalledWith(publicationsPath, {
    method: "POST", body: JSON.stringify({
      artifact_id: artifact.id, connection_id: "archive", mode: "create", title: "report.pdf", tags: [], custom_fields: {},
    }),
  });
  expect(await screen.findByRole("link", { name: "Document 42" })).toBeTruthy();
});

it("groups saved results by their source and searches the workspace library", async () => {
  const saved = { id: "art_1", kind: "bundle", filename: "research.zip", source_session_id: "session-1",
    source_session_title: "Research report", size_bytes: 7, created_at: "2026-11-09T08:00:00Z" };
  api.mockImplementation(async (path: string) => {
    if (!path.startsWith("/v1/artifacts?")) throw new Error(`Unexpected API path ${path}`);
    const search = new URL(path, "http://test").searchParams.get("q");
    return { data: search ? [{ ...saved, id: "art_2", filename: "summary.txt" }] : [saved], has_more: false };
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><MemoryRouter><ArtifactsList /></MemoryRouter></QueryClientProvider>);

  expect(await screen.findByRole("heading", { name: "Research report" })).toBeTruthy();
  expect(screen.getByText(/Bundle · 7 B/)).toBeTruthy();
  expect(screen.getAllByRole("link", { name: /Download/ })).toHaveLength(1);
  expect(screen.getByRole("link", { name: "Download research.zip" }).getAttribute("href")).toBe("/v1/artifacts/art_1/download");
  await userEvent.setup().type(screen.getByRole("searchbox", { name: "Search saved artifacts" }), "session-1");
  expect(await screen.findByText("summary.txt")).toBeTruthy();
  expect(api.mock.calls.some(([path]) => new URL(path, "http://test").searchParams.get("q") === "session-1")).toBe(true);
});

it("opens the newest Session represented by an initial Saved Artifacts search", async () => {
  const matchingRecent = { id: "art_match_recent", filename: "matching-report.html", source_session_id: "session-match-recent",
    source_session_title: "Matching recent Session", size_bytes: 10, created_at: "2026-11-11T10:00:00Z" };
  const matchingOlder = { id: "art_match_old", filename: "matching-archive.html", source_session_id: "session-match-old",
    source_session_title: "Matching older Session", size_bytes: 12, created_at: "2026-11-10T10:00:00Z" };
  api.mockImplementation(async (path: string) => {
    if (path.startsWith("/v1/artifacts?")) {
      const q = new URL(path, window.location.origin).searchParams.get("q");
      return { data: q === "matching" ? [matchingRecent, matchingOlder] : [], has_more: false };
    }
    if (path === "/v1/paperless-connections/available") return { data: [] };
    throw new Error(`Unexpected API path ${path}`);
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><MemoryRouter initialEntries={["/artifacts?q=matching"]}><ArtifactsList /></MemoryRouter></QueryClientProvider>);

  const matchingRecentGroup = await screen.findByRole("button", { name: "Matching recent Session" });
  const matchingOlderGroup = screen.getByRole("button", { name: "Matching older Session" });
  expect(matchingRecentGroup.getAttribute("aria-expanded")).toBe("true");
  expect(matchingOlderGroup.getAttribute("aria-expanded")).toBe("false");
});

it("keeps saved Session groups independently expandable and previews one selected Artifact", async () => {
  const newest = { id: "art_new", filename: "new-report.html", source_session_id: "session-new",
    source_session_title: "Newest Session", size_bytes: 10, created_at: "2026-11-12T10:00:00Z" };
  const older = { id: "art_old", filename: "old-report.html", source_session_id: "session-old",
    source_session_title: "Older Session", size_bytes: 12, created_at: "2026-11-11T10:00:00Z" };
  const oldest = { id: "art_oldest", filename: "oldest-report.html", source_session_id: "session-oldest",
    source_session_title: "Oldest Session", size_bytes: 14, created_at: "2026-11-10T10:00:00Z" };
  const middle = Array.from({ length: 38 }, (_, index) => ({
    id: `art_${index + 1}`, filename: `report-${index + 1}.html`, source_session_id: `session-${index + 1}`,
    source_session_title: `Session ${index + 1}`, size_bytes: 9, created_at: `2026-11-12T09:${String(index).padStart(2, "0")}:00Z`,
  }));
  api.mockImplementation(async (path: string) => {
    if (path.startsWith("/v1/artifacts?")) {
      const params = new URL(path, window.location.origin).searchParams;
      if (params.get("after_id") === older.id) return { data: [oldest], has_more: false };
      if (params.get("q")) return { data: [older], has_more: false };
      return { data: [newest, ...middle, older], has_more: true, last_id: older.id };
    }
    if (path.endsWith("/preview")) return { url: `${window.location.origin}/preview.html` };
    if (path === "/v1/paperless-connections/available") return { data: [] };
    throw new Error(`Unexpected API path ${path}`);
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><MemoryRouter><ArtifactsList /></MemoryRouter></QueryClientProvider>);

  const newestGroup = await screen.findByRole("button", { name: "Newest Session" });
  const olderGroup = screen.getByRole("button", { name: "Older Session" });
  const workspace = screen.getByRole("region", { name: "Artifacts workspace" });
  const savedPanel = screen.getByRole("region", { name: "Saved Artifacts" });
  const emptyPreview = screen.getByRole("region", { name: "Artifact preview" });
  const resultsList = screen.getByRole("region", { name: "Saved Artifact results" });
  expect(screen.getByRole("button", { name: "Session 38" })).toBeTruthy();
  expect(workspace.className).toContain("lg:h-[min(calc(100dvh-15rem),64rem)]");
  expect(savedPanel.className).toContain("lg:min-h-0");
  expect(emptyPreview.className).toContain("lg:min-h-0");
  expect(resultsList.className).toContain("overflow-y-auto");
  expect(resultsList.getAttribute("tabindex")).toBe("0");
  expect(newestGroup.getAttribute("aria-expanded")).toBe("true");
  expect(olderGroup.getAttribute("aria-expanded")).toBe("false");
  expect(screen.getByRole("link", { name: "Download new-report.html" })).toBeTruthy();
  expect(screen.queryByRole("link", { name: "Download old-report.html" })).toBeNull();

  const user = userEvent.setup();
  newestGroup.focus();
  await user.keyboard(" ");
  expect(newestGroup.getAttribute("aria-expanded")).toBe("false");
  await user.keyboard("{Enter}");
  expect(newestGroup.getAttribute("aria-expanded")).toBe("true");
  await user.click(olderGroup);
  expect(olderGroup.getAttribute("aria-expanded")).toBe("true");
  expect(newestGroup.getAttribute("aria-expanded")).toBe("true");
  await user.click(olderGroup);
  expect(olderGroup.getAttribute("aria-expanded")).toBe("false");
  await user.click(screen.getByRole("button", { name: "Load more artifacts" }));
  const oldestGroup = await screen.findByRole("button", { name: "Oldest Session" });
  expect(olderGroup.getAttribute("aria-expanded")).toBe("false");
  expect(oldestGroup.getAttribute("aria-expanded")).toBe("false");
  await user.type(screen.getByRole("searchbox", { name: "Search saved artifacts" }), "session-old");
  await screen.findByText("1 results");
  const filteredOlderGroup = screen.getByRole("button", { name: "Older Session" });
  expect(filteredOlderGroup.getAttribute("aria-expanded")).toBe("false");
  await user.click(filteredOlderGroup);
  expect(filteredOlderGroup.getAttribute("aria-expanded")).toBe("true");
  await user.click(screen.getAllByRole("button", { name: "Preview" })[0]);
  const preview = await screen.findByRole("region", { name: "Preview of old-report.html" });
  expect(preview).toBeTruthy();
  expect(screen.getByTitle("Preview of old-report.html").className).toContain("min-h-0");
  expect(screen.getAllByRole("link", { name: "Download old-report.html" }).length).toBeGreaterThan(0);
  await user.click(screen.getByRole("button", { name: "Back to results" }));
  expect(screen.queryByRole("region", { name: "Preview of old-report.html" })).toBeNull();
  expect(filteredOlderGroup.getAttribute("aria-expanded")).toBe("true");
});

it("expands the newest matching Recent Session output group", async () => {
  const makeOutput = (id: string, filename: string, collected_at: string) => ({
    id, filename, relative_path: filename, sha256: "test-sha", sandbox_generation: 1,
    size_bytes: 8, collection_status: "complete", collected_at,
  });
  api.mockImplementation(async (path: string) => {
    if (path === "/v1/artifacts?limit=50") return { data: [], has_more: false };
    if (path === "/v1/sessions?limit=12") return { data: [
      { id: "session-old", title: "Old output" }, { id: "session-new", title: "New output" },
    ] };
    if (path === "/v1/sessions/session-old/outputs") return { artifacts: [makeOutput("old", "old.html", "2026-11-10T10:00:00Z")] };
    if (path === "/v1/sessions/session-new/outputs") return { artifacts: [makeOutput("new", "new.html", "2026-11-12T10:00:00Z")] };
    if (path.endsWith("/preview")) return { url: `${window.location.origin}/preview.html` };
    if (path === "/v1/paperless-connections/available") return { data: [] };
    throw new Error(`Unexpected API path ${path}`);
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><MemoryRouter><ArtifactsList /></MemoryRouter></QueryClientProvider>);

  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Recent Session outputs" }));
  const newestGroup = await screen.findByRole("button", { name: "New output" });
  const olderGroup = screen.getByRole("button", { name: "Old output" });
  expect(screen.getByRole("region", { name: "Recent Session outputs" }).className).toContain("lg:min-h-0");
  expect(newestGroup.getAttribute("aria-expanded")).toBe("true");
  expect(olderGroup.getAttribute("aria-expanded")).toBe("false");

  await user.type(screen.getByRole("searchbox", { name: "Search recent outputs" }), "Old");
  expect(await screen.findByText("old.html")).toBeTruthy();
  expect(olderGroup.getAttribute("aria-expanded")).toBe("true");
  await user.click(screen.getByRole("button", { name: "Preview" }));
  const preview = await screen.findByRole("region", { name: "Preview of old.html" });
  expect(preview).toBeTruthy();
  expect(screen.getAllByRole("link", { name: "Download" })
    .some((link) => link.getAttribute("href") === "/v1/sessions/session-old/outputs/artifacts/old")).toBe(true);
  await user.click(screen.getByRole("button", { name: "Back to results" }));
  expect(screen.queryByRole("region", { name: "Preview of old.html" })).toBeNull();
  const recentSearch = screen.getByRole("searchbox", { name: "Search recent outputs" });
  await user.clear(recentSearch);
  await user.type(recentSearch, "Nothing");
  await screen.findByText("0 of 2");
  expect(screen.queryByRole("button", { name: "Old output" })).toBeNull();
});
