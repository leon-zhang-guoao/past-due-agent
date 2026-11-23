import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { useState } from "react";
import { MemoryRouter, Outlet, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { server } from "../mocks/server";
import { FilesList } from "./FilesList";

function PageShell() {
  const [pageHeaderSlot, setPageHeaderSlot] = useState<HTMLDivElement | null>(null);
  return <><div ref={setPageHeaderSlot} /><Outlet context={{ pageHeaderSlot }} /></>;
}

describe("FilesList search", () => {
  const originalIntersectionObserver = globalThis.IntersectionObserver;
  beforeEach(() => {
    vi.stubGlobal("IntersectionObserver", class {
      observe() {}
      unobserve() {}
      disconnect() {}
    });
  });
  afterEach(() => {
    vi.stubGlobal("IntersectionObserver", originalIntersectionObserver);
  });

  it("finds a filename on a later server page", async () => {
    const pageOne = Array.from({ length: 20 }, (_, i) => ({
      id: `file_${i}`,
      filename: `ordinary-${i}.txt`,
      media_type: "text/plain",
      size_bytes: 1,
      scope_id: null,
      created_at: "2026-01-01T00:00:00.000Z",
      downloadable: true,
      visibility: "private",
      owner: { type: "user", id: "member" },
    }));
    let searchQuery: string | null = null;
    server.use(
      http.get("/v1/oma/access/self", () => HttpResponse.json({ mode: "enforce", role: "member", principal: { type: "user", id: "member" } })),
      http.get("/v1/sessions", () => HttpResponse.json({ data: [] })),
      http.get("/v1/files", ({ request }) => {
        const url = new URL(request.url);
        searchQuery = url.searchParams.get("q");
        if (searchQuery) return HttpResponse.json({ data: [{ ...pageOne[0], id: "file_old", filename: "target-report.csv" }], has_more: false });
        return HttpResponse.json({ data: pageOne, has_more: true, last_id: "file_19" });
      }),
    );
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter initialEntries={["/files"]}>
          <Routes><Route element={<PageShell />}><Route path="/files" element={<FilesList />} /></Route></Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const user = userEvent.setup();
    await screen.findByText("ordinary-0.txt");
    await user.type(screen.getByRole("searchbox"), "target-report");
    expect(await screen.findByText("target-report.csv")).toBeInTheDocument();
    await waitFor(() => expect(searchQuery).toBe("target-report"));
  });
});
