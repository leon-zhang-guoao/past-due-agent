import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { server } from "../mocks/server";
import { WorkspaceAccess } from "./WorkspaceAccess";
import { ApiKeysList } from "./ApiKeysList";

function mount(element = <WorkspaceAccess />) {
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })}><MemoryRouter>{element}</MemoryRouter></QueryClientProvider>);
}
const self = { mode: "legacy", role: "admin", principal: { type: "user", id: "u1" } };
function inventory() {
  return { ...self, resources: [{ tenant_id: "t1", resource_type: "agent", resource_id: "a1", owner_type: "system", owner_id: "legacy", visibility: "private", migration_state: "needs_review" }], keys: [{ id: "k1", name: "CI", role: null }] };
}
afterEach(() => vi.restoreAllMocks());

describe("WorkspaceMigration", () => {
  it.each([
    { role: "member", type: "user" },
    { role: "operator", type: "user" },
    { role: "admin", type: "api_key" },
  ])("denies management for $type $role without fetching inventory", async ({ role, type }) => {
    const read = vi.fn();
    server.use(http.get("/v1/oma/access/self", () => HttpResponse.json({ ...self, role, principal: { type, id: "actor" } })), http.get("/v1/oma/access", () => { read(); return HttpResponse.json(inventory()); }));
    mount();
    await screen.findByText(/available to signed-in workspace administrators/);
    expect(read).not.toHaveBeenCalled();
  });

  it("shows pending resources, runs inventory without enforcing, and saves ownership", async () => {
    let resourceBody: unknown;
    const modeChange = vi.fn();
    server.use(
      http.get("/v1/oma/access/self", () => HttpResponse.json(self)),
      http.get("/v1/oma/access", () => HttpResponse.json(inventory())),
      http.post("/v1/oma/access/migrate", () => HttpResponse.json({ needs_review: 1, resolved: 0 })),
      http.put("/v1/oma/access/mode", () => { modeChange(); return HttpResponse.json({}); }),
      http.patch("/v1/oma/access/resources/agent/a1", async ({ request }) => { resourceBody = await request.json(); return HttpResponse.json({}); }),
    );
    mount();
    const user = userEvent.setup();
    await screen.findByText("Review required · 1 resources");
    expect(screen.getByRole("heading", { name: "Access migration" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Run inventory" }));
    await screen.findByText("Inventory report (open for details)");
    expect(screen.getByText("Inventory report (open for details)").closest("details")).not.toHaveAttribute("open");
    expect(screen.getByRole("region", { name: "Resources requiring review" })).toHaveClass("overflow-y-scroll");
    expect(modeChange).not.toHaveBeenCalled();
    await user.selectOptions(screen.getByLabelText("Owner type"), "user");
    await user.clear(screen.getByLabelText("Owner ID"));
    await user.type(screen.getByLabelText("Owner ID"), "u2");
    await user.selectOptions(screen.getByLabelText("Visibility"), "workspace");
    await user.click(screen.getByRole("button", { name: "Save ownership & visibility" }));
    await waitFor(() => expect(resourceBody).toEqual({ owner_type: "user", owner_id: "u2", visibility: "workspace" }));
  });

  it("changes mode only after explicit confirmation and displays failures", async () => {
    const modeChange = vi.fn();
    server.use(
      http.get("/v1/oma/access/self", () => HttpResponse.json({ ...self, role: "owner" })),
      http.get("/v1/oma/access", () => HttpResponse.json(inventory())),
      http.put("/v1/oma/access/mode", async ({ request }) => { modeChange(await request.json()); return HttpResponse.json({ error: "Review unresolved resources first" }, { status: 409 }); }),
    );
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    mount();
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Switch to enforce" }));
    expect(modeChange).not.toHaveBeenCalled();
    confirm.mockReturnValue(true);
    await user.click(screen.getByRole("button", { name: "Switch to enforce" }));
    await screen.findByRole("alert");
    expect(modeChange).toHaveBeenCalledWith({ mode: "enforce" });
    expect(screen.getByRole("alert")).toHaveTextContent("Review unresolved resources first");
  });

  it("resolves workspace custody without inventing a user and loads audit only on request", async () => {
    let body: unknown;
    const auditRead = vi.fn();
    server.use(
      http.get("/v1/oma/access/self", () => HttpResponse.json(self)),
      http.get("/v1/oma/access", () => HttpResponse.json(inventory())),
      http.patch("/v1/oma/access/resources/agent/a1", async ({ request }) => { body = await request.json(); return HttpResponse.json({}); }),
      http.get("/v1/oma/access/audit", () => { auditRead(); return HttpResponse.json({ data: [{ id: "audit", operation: "access.resource", actor_type: "user", actor_id: "u1", created_at: 1, details: { resource_id: "a1" } }] }); }),
    );
    mount();
    const user = userEvent.setup();
    await screen.findByText("Review required · 1 resources");
    expect(auditRead).not.toHaveBeenCalled();
    expect(screen.queryByLabelText("Owner ID")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Save ownership & visibility" }));
    await waitFor(() => expect(body).toEqual({ owner_type: "system", visibility: "private" }));
    await user.click(screen.getByRole("button", { name: "Load latest audit" }));
    await screen.findByText(/access.resource/);
    expect(auditRead).toHaveBeenCalledOnce();
  });

  it("keeps API key creation available only in explicit auth-disabled local mode", async () => {
    server.use(
      http.get("/v1/oma/access/self", () => HttpResponse.json({ mode: "legacy", role: null, principal: { type: "system", id: "auth-disabled" }, auth_disabled: true })),
      http.get("/v1/api_keys", () => HttpResponse.json({ data: [] })),
    );
    mount(<ApiKeysList />);
    expect(await screen.findByRole("button", { name: /New API key/ })).toBeEnabled();
  });

  it("denies API key management to API-key principals", async () => {
    const read = vi.fn();
    server.use(http.get("/v1/oma/access/self", () => HttpResponse.json({ ...self, principal: { type: "api_key", id: "k1" } })), http.get("/v1/api_keys", () => { read(); return HttpResponse.json({ data: [] }); }));
    mount(<ApiKeysList />);
    await screen.findByText(/API key management requires/);
    expect(read).not.toHaveBeenCalled();
  });

  it("creates API keys with the selected role", async () => {
    let body: unknown;
    server.use(
      http.get("/v1/oma/access/self", () => HttpResponse.json(self)),
      http.get("/v1/api_keys", () => HttpResponse.json({ data: [] })),
      http.post("/v1/api_keys", async ({ request }) => { body = await request.json(); return HttpResponse.json({ key: "test-secret" }); }),
    );
    mount(<ApiKeysList />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: /New API key/ }));
    await user.type(screen.getByLabelText("Name (optional)"), "Build");
    await user.selectOptions(screen.getByLabelText("Role"), "operator");
    await user.click(screen.getByRole("button", { name: "Create" }));
    await waitFor(() => expect(body).toEqual({ name: "Build", role: "operator" }));
  });
});
