import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { MemoryRouter, Route, Routes } from "react-router";
import { expect, it, vi } from "vitest";
import { server } from "../mocks/server";
import type { RegisteredMcpConnection } from "../data/registered-mcp";
import { IntegrationsMetabase } from "./IntegrationsMetabase";

it("registers an instance privately and preserves an existing registration", async () => {
  const entries: RegisteredMcpConnection[] = [];
  const register = vi.fn();
  server.use(
    http.get("/v1/mcp-registry", () => HttpResponse.json({ data: entries })),
    http.post("/v1/mcp-registry", async ({ request }) => {
      const body = await request.json() as Omit<RegisteredMcpConnection, "id" | "owner_id" | "owner_type">;
      register(body);
      const entry = { ...body, id: "metabase-local", owner_type: "user" as const, owner_id: "owner" };
      entries.push(entry);
      return HttpResponse.json(entry, { status: 201 });
    }),
  );

  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={["/integrations/metabase"]}>
        <Routes>
          <Route path="/integrations/metabase" element={<IntegrationsMetabase />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );

  const user = userEvent.setup();
  const input = screen.getByRole("textbox", { name: "Metabase MCP endpoint" });
  const button = screen.getByRole("button", { name: "Register instance" });
  await screen.findByText("No Metabase instances registered.");

  await user.type(input, "http://localhost:3133/api/other");
  await user.click(button);
  expect(await screen.findByRole("alert")).toHaveTextContent("/api/metabase-mcp");
  expect(register).not.toHaveBeenCalled();

  const endpoint = "http://localhost:3133/api/metabase-mcp";
  await user.clear(input);
  await user.type(input, endpoint);
  await user.click(button);
  expect(await screen.findByText(endpoint, { exact: false })).toBeInTheDocument();
  expect(register).toHaveBeenCalledWith(expect.objectContaining({
    name: "Metabase", url: endpoint, type: "http", visibility: "private",
  }));

  await user.type(input, endpoint);
  await user.click(button);
  expect(await screen.findByRole("alert")).toHaveTextContent("already registered");
  expect(register).toHaveBeenCalledTimes(1);
});
