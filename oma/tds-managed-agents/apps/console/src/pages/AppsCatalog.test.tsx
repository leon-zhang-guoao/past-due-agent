import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { expect, it, vi } from "vitest";

const api = vi.hoisted(() => vi.fn());
vi.mock("../lib/api", () => ({ useApi: () => ({ api }) }));

import { AppCatalogDetail } from "./AppsCatalog";

it("shows linked resources from the application overview independently of recent sessions", async () => {
  api.mockImplementation(async (path: string) => {
    if (path === "/v1/apps/app-1/overview") return {
      app: { id: "app-1", name: "Invoice processing", external_id: "invoices", status: "active" },
      summary: { session_count: 51 },
      agents: ["agent-1", "agent-unavailable"],
      environments: ["env-1"],
      recent_sessions: [{ id: "session-1", title: "Latest invoice", created_at: "2026-10-01T00:00:00Z" }],
    };
    if (path === "/v1/agents/agent-1") return { name: "Invoice reviewer", version: 4 };
    if (path === "/v1/environments/env-1") return { name: "Accounting sandbox" };
    throw new Error("Resource unavailable");
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}>
    <MemoryRouter initialEntries={["/apps/app-1"]}>
      <Routes><Route path="/apps/:id" element={<AppCatalogDetail />} /></Routes>
    </MemoryRouter>
  </QueryClientProvider>);

  expect((await screen.findByRole("link", { name: "Invoice reviewer" })).getAttribute("href")).toBe("/agents/agent-1");
  expect(screen.getByText("Current version · v4")).toBeTruthy();
  expect((await screen.findByRole("link", { name: "Accounting sandbox" })).getAttribute("href")).toBe("/environments/env-1");
  expect(await screen.findByText("Details unavailable")).toBeTruthy();
  expect(screen.getByText("agent-unavailable")).toBeTruthy();
  expect(screen.getByRole("link", { name: /Latest invoice/ })).toBeTruthy();
});
