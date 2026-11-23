import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { MemoryRouter, Outlet, Route, Routes } from "react-router";
import { describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { useState, type ReactElement } from "react";
import { server } from "../mocks/server";
import { MemoryStoreDetail } from "./MemoryStoreDetail";
import { EnvironmentDetail } from "./EnvironmentDetail";
import { EnvironmentsList } from "./EnvironmentsList";
import { VaultsList } from "./VaultsList";
import { ModelCardsList } from "./ModelCardsList";
import { canConfigureWorkspace, canManageWorkspaceAccess, type WorkspaceAccessSelf } from "../hooks/useWorkspaceRole";

function HeaderSlot() {
  const [pageHeaderSlot, setSlot] = useState<HTMLDivElement | null>(null);
  return <><div ref={setSlot} /><Outlet context={{ pageHeaderSlot }} /></>;
}

function mount(page: ReactElement) {
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter initialEntries={["/resources/r1"]}><Routes>
      <Route element={<HeaderSlot />}><Route path="/resources/:id" element={page} /></Route>
    </Routes></MemoryRouter>
  </QueryClientProvider>);
}

function access(mode: WorkspaceAccessSelf["mode"], role: WorkspaceAccessSelf["role"] = "member") {
  server.use(http.get("/v1/oma/access/self", () => HttpResponse.json({
    mode, role, principal: { type: "user", id: "viewer" },
  })));
}

describe("detail mutation access", () => {
  it.each(["enforce", "legacy", "shadow"] as const)("keeps shared memory readable in %s", async mode => {
    access(mode);
    const memory = { id: "m1", store_id: "r1", path: "/notes", content: "Shared notes",
      content_sha256: "abcdef", size_bytes: 12, updated_at: "2026-09-06T00:00:00Z" };
    server.use(
      http.get("/v1/memory_stores/r1", () => HttpResponse.json({ id: "r1", name: "Shared store",
        owner: { type: "user", id: "other" }, visibility: "workspace", migration_state: "resolved" })),
      http.get("/v1/memory_stores/r1/memories", () => HttpResponse.json({ data: [memory] })),
      http.get("/v1/memory_stores/r1/memories/m1", () => HttpResponse.json(memory)),
      http.get("/v1/memory_stores/r1/memory_versions", () => HttpResponse.json({ data: [{
        id: "v1", content: "Earlier notes", content_sha256: "old", operation: "modified",
        actor: { type: "user", id: "other" }, created_at: "2026-09-05T00:00:00Z",
      }] })),
    );
    mount(<MemoryStoreDetail />);
    const check = async (name: string) => {
      const button = await screen.findByRole("button", { name });
      await waitFor(() => mode === "enforce" ? expect(button).toBeDisabled() : expect(button).toBeEnabled());
    };
    await check("Archive");
    await check("Delete");
    await check("+ New memory");
    const user = userEvent.setup();
    await user.click(await screen.findByText("/notes"));
    expect(await screen.findByText("Shared notes")).toBeInTheDocument();
    await check("Edit");
    await check("Delete memory");
    await user.click(screen.getByRole("button", { name: "Show version history" }));
    await check("Roll back");
    await check("Redact");
  });

  it("renders metadata-only environments without requesting worker configuration", async () => {
    access("enforce");
    const restricted: string[] = [];
    server.use(
      http.get("/v1/environments/r1", () => HttpResponse.json({ id: "r1", name: "Production" })),
      http.get("/v1/environments/r1/:configuration", ({ request }) => {
        restricted.push(request.url);
        return new HttpResponse(null, { status: 403 });
      }),
    );
    mount(<EnvironmentDetail />);
    expect(await screen.findByRole("heading", { name: "Production" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /save/i })).not.toBeInTheDocument();
    expect(restricted).toEqual([]);
  });
});

describe("infrastructure configuration roles", () => {
  it("allows explicit local development configuration without access management", () => {
    const local: WorkspaceAccessSelf = {
      auth_disabled: true, mode: "legacy", role: null, principal: { type: "system", id: "local" },
    };
    expect(canConfigureWorkspace(local)).toBe(true);
    expect(canManageWorkspaceAccess(local)).toBe(false);
  });
  it.each([
    ["/v1/environments", "+ Add environment", EnvironmentsList],
    ["/v1/model_cards", "+ New model card", ModelCardsList],
  ] as const)("gates creation on %s", async (path, label, Component) => {
    access("enforce");
    server.use(http.get(path, () => HttpResponse.json({ data: [], has_more: false })));
    mount(<Component />);
    await waitFor(() => {
      const buttons = screen.getAllByRole("button", { name: label });
      for (const button of buttons) expect(button).toBeDisabled();
    });
  });
  it("creates, tests and edits a Decisions-capable Model Card", async () => {
    using warning = vi.spyOn(toast, "warning");
    using success = vi.spyOn(toast, "success");
    access("enforce", "admin");
    const probe = { ok: true, decisions: { ok: false, message: "Decisions endpoint returned HTTP 404." } };
    let card: Record<string, unknown> | undefined;
    let tested: unknown;
    let saved: unknown;
    server.use(
      http.get("/v1/model_cards", () => HttpResponse.json({ data: card ? [card] : [], has_more: false })),
      http.post("/v1/model_cards", async ({ request }) => {
        const { api_key: _key, ...input } = await request.json() as Record<string, unknown>;
        card = { ...input, id: "mdl-test", created_at: "2026-11-13T00:00:00Z" };
        return HttpResponse.json({ ...card, probe }, { status: 201 });
      }),
      http.post("/v1/model_cards/mdl-test/probe", async ({ request }) => {
        tested = await request.json();
        return HttpResponse.json(probe);
      }),
      http.post("/v1/model_cards/mdl-test", async ({ request }) => {
        saved = await request.json();
        return HttpResponse.json({ ...card, ...(saved as object) });
      }),
    );
    mount(<ModelCardsList />);
    const user = userEvent.setup();
    await waitFor(() => expect(screen.getAllByRole("button", { name: "+ New model card" })[0]).toBeEnabled());
    await user.click(screen.getAllByRole("button", { name: "+ New model card" })[0]);
    await user.click(screen.getByRole("button", { name: /OpenAI Responses-compatible/ }));
    await user.type(screen.getByLabelText(/^Model ID/), "luna");
    await user.type(screen.getByLabelText(/API Key/), "proxy-key");
    await user.type(screen.getByLabelText(/^Base URL/), "https://gateway.example/v1");
    await user.click(screen.getByRole("checkbox", { name: "Supports Decisions" }));
    const decisionsUrl = "https://gateway.example/ai/decision/luna/decisions";
    await user.type(screen.getByLabelText(/Decisions API URL/), decisionsUrl);
    await user.click(screen.getByRole("button", { name: "Create" }));
    await user.click(await screen.findByText("mdl-test"));
    expect(card).toMatchObject({ supports_decisions: true, decisions_url: decisionsUrl });
    expect(warning).toHaveBeenCalledWith(expect.stringContaining(`Decisions: failed (${probe.decisions.message})`));
    expect(screen.getByRole("checkbox", { name: "Supports Decisions" })).toBeChecked();
    await user.click(screen.getByRole("button", { name: "Test" }));
    await waitFor(() => expect(tested).toMatchObject({ supports_decisions: true, decisions_url: decisionsUrl }));
    expect(warning).toHaveBeenCalledTimes(2);
    const base = screen.getByLabelText(/^Base URL/);
    await user.clear(base);
    await user.type(base, "https://other.example/v1");
    expect(screen.getByRole("checkbox", { name: "Supports Decisions" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(saved).toMatchObject({ supports_decisions: false }));
  });

  it("lets a member create a private Vault", async () => {
    access("enforce");
    server.use(http.get("/v1/vaults", () => HttpResponse.json({ data: [], has_more: false })));
    mount(<VaultsList />);
    await waitFor(() => {
      for (const button of screen.getAllByRole("button", { name: "+ New vault" })) expect(button).toBeEnabled();
    });
  });
  it.each(["member", "operator", "admin", "owner"] as const)("checks %s while preserving compatibility modes", role => {
    for (const mode of ["legacy", "shadow", "enforce"] as const) {
      expect(canConfigureWorkspace({ mode, role, principal: { type: "user", id: "u1" } }))
        .toBe(mode !== "enforce" || role === "admin" || role === "owner");
    }
  });
  it("fails closed before resolution and rejects API-key owner", () => {
    expect(canConfigureWorkspace()).toBe(false);
    expect(canConfigureWorkspace({ mode: "enforce", role: "owner", principal: { type: "api_key", id: "k1" } })).toBe(false);
    expect(canConfigureWorkspace({ mode: "enforce", role: "admin", principal: { type: "api_key", id: "k1" } })).toBe(true);
  });
});
