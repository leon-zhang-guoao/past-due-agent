import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { MemoryRouter, Outlet, Route, Routes } from "react-router";
import { describe, expect, it } from "vitest";
import { server } from "../mocks/server";
import { PaperlessConnections } from "./PaperlessConnections";

describe("Paperless connection Console", () => {
  it("creates an approved connection, shows health checks and disables it", async () => {
    const entries: Array<Record<string, unknown>> = [];
    server.use(
      http.get("/v1/paperless-connections", () => HttpResponse.json({ data: entries })),
      http.post("/v1/paperless-connections", async ({ request }) => {
        const body = await request.json() as Record<string, unknown>;
        entries.push({ ...body, id: "paperless-1", health: { state: "configured", api_version: null, publication: "unknown", documents: false, tasks: false, message: null } });
        return HttpResponse.json(entries[0], { status: 201 });
      }),
      http.post("/v1/paperless-connections/paperless-1/verify", () => {
        const entry = entries[0]!;
        entry.health = { state: "reachable", api_version: 10, publication: "granted", documents: true, tasks: true, message: null };
        return HttpResponse.json(entry);
      }),
      http.post("/v1/paperless-connections/paperless-1/disable", () => {
        const entry = entries[0]!;
        entry.enabled = false;
        return HttpResponse.json(entry);
      }),
    );
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={["/paperless-connections"]}><Routes><Route element={<Outlet />}>
        <Route path="/paperless-connections" element={<PaperlessConnections />} />
      </Route></Routes></MemoryRouter>
    </QueryClientProvider>);
    await userEvent.type(screen.getByRole("textbox", { name: "Name" }), "Finance archive");
    await userEvent.type(screen.getByRole("textbox", { name: "Instance URL" }), "https://paperless.example.test");
    await userEvent.type(screen.getByRole("textbox", { name: "Approved scope" }), "Finance documents");
    await userEvent.type(screen.getByRole("textbox", { name: "Vault ID" }), "vault-a");
    await userEvent.type(screen.getByRole("textbox", { name: "Credential ID" }), "cred-a");
    await userEvent.type(screen.getByRole("textbox", { name: /Allowed principals/ }), "user:alice");
    await userEvent.click(screen.getByRole("button", { name: "Add connection" }));
    expect(await screen.findByText("https://paperless.example.test · Finance documents")).toBeInTheDocument();
    expect(entries[0]?.allowed_principals).toEqual([{ type: "user", id: "alice" }]);
    await userEvent.click(screen.getByRole("button", { name: "Check connection" }));
    await waitFor(() => expect(screen.getByText(/API version 10/)).toBeInTheDocument());
    await userEvent.click(screen.getByRole("button", { name: "Disable" }));
    await waitFor(() => expect(screen.getByText("disabled")).toBeInTheDocument());
  });
});
