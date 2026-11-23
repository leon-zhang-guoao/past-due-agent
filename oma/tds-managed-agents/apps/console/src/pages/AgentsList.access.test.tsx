import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { useState } from "react";
import { MemoryRouter, Outlet, Route, Routes } from "react-router";
import { describe, expect, it, vi } from "vitest";
import { server } from "../mocks/server";
import { AgentsList } from "./AgentsList";
import { AgentDetail } from "./AgentDetail";

function DetailShell() {
  const [pageHeaderSlot, setPageHeaderSlot] = useState<HTMLDivElement | null>(null);
  return <><div ref={setPageHeaderSlot} /><Outlet context={{ pageHeaderSlot }} /></>;
}

describe("<AgentsList /> access", () => {
  it("does not request admin-only runtime or app configuration for a member", async () => {
    const agents = vi.fn();
    const runtimes = vi.fn();
    const apps = vi.fn();
    server.use(
      http.get("/v1/oma/access/self", () => HttpResponse.json({ mode: "enforce", role: "member", principal: { type: "user", id: "member-1" } })),
      http.get("/v1/agents", () => { agents(); return HttpResponse.json({ data: [] }); }),
      http.get("/v1/skills", () => HttpResponse.json({ data: [] })),
      http.get("/v1/model_cards", () => HttpResponse.json({ data: [] })),
      http.get("/v1/environments", () => HttpResponse.json({ data: [] })),
      http.get("/v1/runtimes", () => { runtimes(); return HttpResponse.json({ runtimes: [] }); }),
      http.get("/v1/apps", () => { apps(); return HttpResponse.json({ data: [] }); }),
    );
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })}><MemoryRouter><AgentsList /></MemoryRouter></QueryClientProvider>);
    await waitFor(() => expect(agents).toHaveBeenCalled());
    expect(runtimes).not.toHaveBeenCalled();
    expect(apps).not.toHaveBeenCalled();
  });

  it("opens a member-owned Agent editor without requesting admin-only configuration", async () => {
    const agent = vi.fn();
    const runtimeData = vi.fn();
    const publicationData = vi.fn();
    const schedules = vi.fn();
    server.use(
      http.get("/v1/oma/access/self", () => HttpResponse.json({ mode: "enforce", role: "member", principal: { type: "user", id: "member-1" } })),
      http.get("/v1/me", () => HttpResponse.json({ user: { id: "member-1", email: "member@example.com", name: "Member" } })),
      http.get("/v1/agents/agent-1", () => { agent(); return HttpResponse.json({ id: "agent-1", name: "Personal Agent", model: "test", owner: { type: "user", id: "member-1" }, visibility: "private", migration_state: "resolved" }); }),
      http.get("/v1/agents/agent-1/versions", () => HttpResponse.json({ data: [] })),
      http.get("/v1/agents", () => HttpResponse.json({ data: [] })),
      http.get("/v1/skills", () => HttpResponse.json({ data: [] })),
      http.get("/v1/model_cards", () => HttpResponse.json({ data: [] })),
      http.get("/v1/harnesses", () => HttpResponse.json({ data: [] })),
      http.get("/v1/agent-schedules/notification-options", () => HttpResponse.json({ data: { smtp: [], endpoints: [] } })),
      http.get("/v1/agent-schedules", () => { schedules(); return HttpResponse.json({ data: [] }); }),
      http.get(/\/v1\/integrations\/(linear|github|slack)\/agents\/agent-1\/publications/, () => { publicationData(); return HttpResponse.json({ error: { message: "This principal is not permitted to perform this action" } }, { status: 403 }); }),
      http.get("/v1/runtimes", () => { runtimeData(); return HttpResponse.json({ error: { message: "This principal is not permitted to perform this action" } }, { status: 403 }); }),
      http.get(/\/v1\/(environments|vaults|files|memory_stores)/, () => HttpResponse.json({ data: [] })),
    );
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    render(<QueryClientProvider client={queryClient}><MemoryRouter initialEntries={["/agents/agent-1"]}><Routes><Route element={<DetailShell />}><Route path="/agents/:id" element={<AgentDetail />} /></Route></Routes></MemoryRouter></QueryClientProvider>);
    await waitFor(() => expect(agent).toHaveBeenCalled());
    expect(await screen.findByRole("button", { name: "New schedule" })).toBeInTheDocument();
    await waitFor(() => expect(schedules).toHaveBeenCalled());
    await userEvent.click(screen.getByRole("button", { name: "Advanced configuration" }));
    await screen.findByRole("dialog");
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(publicationData).not.toHaveBeenCalled();
    expect(runtimeData).not.toHaveBeenCalled();
  });
});
