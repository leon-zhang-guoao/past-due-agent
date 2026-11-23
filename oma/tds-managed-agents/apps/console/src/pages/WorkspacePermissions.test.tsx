import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";
import { server } from "../mocks/server";
import { WorkspacePermissions } from "./WorkspacePermissions";

const self = { mode: "enforce", role: "admin", principal: { type: "user", id: "u1" } };

function mount() {
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })}><MemoryRouter><WorkspacePermissions /></MemoryRouter></QueryClientProvider>);
}

describe("WorkspacePermissions", () => {
  it("assigns API key roles and looks up one exact resource without rendering a registry", async () => {
    let resourceBody: unknown;
    let roleBody: unknown;
    server.use(
      http.get("/v1/oma/access/self", () => HttpResponse.json(self)),
      http.get("/v1/oma/access", () => HttpResponse.json({ ...self, resources: [], keys: [{ id: "k1", name: "CI", role: null }] })),
      http.get("/v1/tenants/current/members", () => HttpResponse.json({ data: [{ user_id: "u1", name: "Alice", email: "alice@example.com", role: "operator" }] })),
      http.get("/v1/oma/access/resources/agent/a1", () => HttpResponse.json({ tenant_id: "t1", resource_type: "agent", resource_id: "a1", owner_type: "user", owner_id: "u1", visibility: "private", migration_state: "resolved" })),
      http.patch("/v1/oma/access/resources/agent/a1", async ({ request }) => { resourceBody = await request.json(); return HttpResponse.json({}); }),
      http.patch("/v1/oma/access/keys/k1", async ({ request }) => { roleBody = await request.json(); return HttpResponse.json({}); }),
    );
    mount();
    const user = userEvent.setup();
    expect(await screen.findByRole("heading", { name: "Role permissions" })).toBeInTheDocument();
    expect(screen.queryByText(/Managed resources/)).not.toBeInTheDocument();
    await user.type(screen.getByLabelText("Resource ID"), "a1");
    await user.click(screen.getByRole("button", { name: "Find resource" }));
    await screen.findByText("a1");
    expect(screen.getAllByText("Alice <alice@example.com>").length).toBeGreaterThan(0);
    expect(screen.getByRole("heading", { name: "Effective access" })).toBeInTheDocument();
    expect(screen.getByText(/Changing visibility changes who can discover and use this resource/)).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText("Visibility"), "workspace");
    await user.click(screen.getByRole("button", { name: "Save ownership & visibility" }));
    await waitFor(() => expect(resourceBody).toEqual({ owner_type: "user", owner_id: "u1", visibility: "workspace" }));
    await user.selectOptions(screen.getByLabelText("Role for CI"), "operator");
    await waitFor(() => expect(roleBody).toEqual({ role: "operator" }));
  });
});
