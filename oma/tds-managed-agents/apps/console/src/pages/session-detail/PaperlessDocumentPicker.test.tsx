import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { describe, expect, it, vi } from "vitest";
import { server } from "../../mocks/server";
import { PaperlessDocumentPicker } from "./PaperlessDocumentPicker";

describe("Paperless document picker", () => {
  it("searches pages, shows a concrete version and submits its displayed checksum", async () => {
    const posted = vi.fn();
    server.use(
      http.get("/v1/paperless-connections/available", () => HttpResponse.json({ data: [{ id: "connection-a", name: "Archive", approved_scope: "Team records" }] })),
      http.get("/v1/paperless-connections/connection-a/documents", ({ request }) => {
        const page = Number(new URL(request.url).searchParams.get("page"));
        return HttpResponse.json({ count: 2, next_page: page === 1 ? 2 : null, previous_page: page === 2 ? 1 : null,
          results: [{ id: page === 1 ? 7 : 8, title: page === 1 ? "First" : "Chosen", original_file_name: "input.pdf",
            versions: [{ id: 12, version_label: null, added: "2026-11-02" }] }] });
      }),
      http.get("/v1/paperless-connections/connection-a/documents/8", () => HttpResponse.json({
        document: { id: 8, title: "Chosen", versions: [{ id: 12, version_label: null, added: "2026-11-02" }] },
        version_id: 12, original: { filename: "input.pdf", media_type: "application/pdf", size_bytes: 593,
          checksum: "a".repeat(64), selectable: true }, archive: null,
      })),
      http.post("/v1/sessions/session-a/resources", async ({ request }) => { posted(await request.json()); return HttpResponse.json({ id: "resource-a" }, { status: 201 }); }),
    );
    const onAttached = vi.fn().mockResolvedValue(undefined);
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <PaperlessDocumentPicker sessionId="session-a" onAttached={onAttached} />
    </QueryClientProvider>);
    await screen.findByRole("option", { name: "Archive · Team records" });
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Paperless connection" }), "connection-a");
    expect(await screen.findByText(/First/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Next" }));
    await userEvent.click(await screen.findByRole("button", { name: /Chosen #8/ }));
    expect(await screen.findByText(/593 bytes/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Attach selected document" }));
    await waitFor(() => expect(posted).toHaveBeenCalledWith(expect.objectContaining({
      connection_id: "connection-a", document_id: 8, version_id: 12, variant: "original", expected_checksum: "a".repeat(64),
    })));
    expect(onAttached).toHaveBeenCalledOnce();
  });

  it("shows empty, unavailable, and changed-source states before allowing another selection", async () => {
    let mode: "empty" | "unavailable" | "found" = "empty";
    server.use(
      http.get("/v1/paperless-connections/available", () => HttpResponse.json({ data: [{ id: "connection-a", name: "Archive", approved_scope: "Team records" }] })),
      http.get("/v1/paperless-connections/connection-a/documents", () => mode === "unavailable"
        ? HttpResponse.json({ error: "Paperless document service unavailable" }, { status: 502 })
        : HttpResponse.json({ count: mode === "empty" ? 0 : 1, next_page: null, previous_page: null,
          results: mode === "empty" ? [] : [{ id: 7, title: "Changed source", original_file_name: "input.pdf",
            versions: [{ id: 12, version_label: null, added: "2026-11-02" }] }] })),
      http.get("/v1/paperless-connections/connection-a/documents/7", () => HttpResponse.json({
        document: { id: 7, title: "Changed source", versions: [{ id: 12, version_label: null, added: "2026-11-02" }] },
        version_id: 12, original: { filename: "input.pdf", media_type: "application/pdf", size_bytes: 4,
          checksum: "a".repeat(64), selectable: true }, archive: null,
      })),
      http.post("/v1/sessions/session-a/resources", () => HttpResponse.json({ error: "Paperless source changed" }, { status: 409 })),
    );
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <PaperlessDocumentPicker sessionId="session-a" onAttached={vi.fn().mockResolvedValue(undefined)} />
    </QueryClientProvider>);
    await screen.findByRole("option", { name: "Archive · Team records" });
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Paperless connection" }), "connection-a");
    expect(await screen.findByText("No Paperless documents found.")).toBeInTheDocument();
    mode = "unavailable";
    await userEvent.type(screen.getByRole("textbox", { name: "Search Paperless documents" }), "outage");
    await userEvent.click(screen.getByRole("button", { name: "Search" }));
    expect(await screen.findByText("Paperless search failed. Check the connection and try again.")).toBeInTheDocument();
    mode = "found";
    await userEvent.clear(screen.getByRole("textbox", { name: "Search Paperless documents" }));
    await userEvent.type(screen.getByRole("textbox", { name: "Search Paperless documents" }), "changed");
    await userEvent.click(screen.getByRole("button", { name: "Search" }));
    await userEvent.click(await screen.findByRole("button", { name: /Changed source #7/ }));
    await screen.findByText(/SHA-256/);
    await userEvent.click(screen.getByRole("button", { name: "Attach selected document" }));
    expect(await screen.findByText("The Paperless source changed since you selected it. Refresh details and select again.")).toBeInTheDocument();
  });

});
