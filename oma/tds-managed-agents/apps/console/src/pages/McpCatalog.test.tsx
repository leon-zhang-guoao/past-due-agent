import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { useState } from "react";
import { MemoryRouter, Outlet, Route, Routes } from "react-router";
import { describe, expect, it } from "vitest";
import { server } from "../mocks/server";
import { McpCatalog } from "./McpCatalog";

function PageShell() {
  const [pageHeaderSlot, setPageHeaderSlot] = useState<HTMLDivElement | null>(null);
  return <><div ref={setPageHeaderSlot} /><Outlet context={{ pageHeaderSlot }} /></>;
}

function mount() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={["/mcp-catalog"]}>
        <Routes>
          <Route element={<PageShell />}>
            <Route path="/mcp-catalog" element={<McpCatalog />} />
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("Connectors Catalog", () => {
  it("shows built-in and registered entries even when business metadata is absent", async () => {
    server.use(http.get("/v1/mcp-registry", () => HttpResponse.json({ data: [
      {
        id: "mcp_private-tools", name: "Private Tools", url: "https://tools.example.test/mcp",
        type: "http", description: "", systems: [], data: [], visibility: "private",
        owner_type: "user", owner_id: "current-user",
      },
      {
        id: "mcp_warehouse", name: "Warehouse", url: "https://warehouse.example.test/mcp",
        type: "http", description: "Inventory and purchase orders", systems: ["ERP"],
        data: ["Stock levels", "Purchase orders"], visibility: "workspace",
        owner_type: "user", owner_id: "another-user",
      },
    ] } satisfies { data: Array<Record<string, unknown>> })));

    mount();

    expect(await screen.findByRole("heading", { name: "Connectors Catalog" })).toBeInTheDocument();
    expect(screen.getByText(/Use depends on agent configuration and any required authorization/)).toBeInTheDocument();
    await screen.findAllByText("GitHub");
    expect(screen.getAllByText("Built-in").length).toBeGreaterThan(0);
    expect(screen.getByText("Warehouse")).toBeInTheDocument();
    expect(screen.getAllByText("Registered").length).toBeGreaterThan(0);
    await userEvent.click(screen.getByText("Private Tools"));
    expect(await screen.findByText("Business metadata not provided")).toBeInTheDocument();
    expect(screen.getByText("https://tools.example.test/mcp")).toBeInTheDocument();
  });

  it("searches system and data descriptions, and distinguishes an empty search", async () => {
    server.use(http.get("/v1/mcp-registry", () => HttpResponse.json({ data: [
      {
        id: "mcp_warehouse", name: "Warehouse", url: "https://warehouse.example.test/mcp",
        type: "http", description: "Inventory", systems: ["ERP"], data: ["Stock levels"],
        visibility: "workspace", owner_type: "user", owner_id: "owner",
      },
      {
        id: "mcp_hr", name: "People", url: "https://people.example.test/mcp",
        type: "http", description: "Staff directory", systems: ["HRIS"], data: ["Employees"],
        visibility: "workspace", owner_type: "user", owner_id: "owner",
      },
    ] })));
    mount();
    const search = await screen.findByRole("searchbox", { name: "Search the Connectors Catalog" });
    await userEvent.type(search, "stock levels");
    expect(await screen.findByText("Warehouse")).toBeInTheDocument();
    expect(screen.queryByText("People")).not.toBeInTheDocument();

    await userEvent.clear(search);
    await userEvent.type(search, "payroll not listed");
    expect(await screen.findByText("No connectors match your search.")).toBeInTheDocument();
  });

  it("shows a load failure separately and retries the authenticated directory request", async () => {
    let attempts = 0;
    server.use(http.get("/v1/mcp-registry", () => {
      attempts += 1;
      return attempts === 1
        ? HttpResponse.json({ error: "Unavailable" }, { status: 503 })
        : HttpResponse.json({ data: [] });
    }));
    mount();

    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findAllByText("GitHub")).not.toHaveLength(0);
    await waitFor(() => expect(attempts).toBe(2));
  });
});
