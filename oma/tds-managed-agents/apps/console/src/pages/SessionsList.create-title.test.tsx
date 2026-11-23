import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { server } from "../mocks/server";
import { SessionsList } from "./SessionsList";

function renderPage(initialEntry = "/sessions") {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });

  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[initialEntry]}>
        <SessionsList />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("<SessionsList /> create session", () => {
  afterEach(() => vi.unstubAllGlobals());
  beforeEach(() => {
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    server.use(
      http.get("/v1/agents/:id/versions", () => HttpResponse.json({ data: [] })),
    );
  });
  it("shows the environment name and ID, falling back to the ID when unavailable", async () => {
    server.use(
      http.get("/v1/oma/access/self", () => HttpResponse.json({ mode: "enforce", role: "member", principal: { type: "user", id: "member_1" } })),
      http.get("/v1/agents", () => HttpResponse.json({ data: [] })),
      http.get("/v1/vaults", () => HttpResponse.json({ data: [] })),
      http.get("/v1/files", () => HttpResponse.json({ data: [] })),
      http.get("/v1/memory_stores", () => HttpResponse.json({ data: [] })),
      http.get("/v1/sessions", () => HttpResponse.json({ data: [
        { id: "sess_named", agent: { id: "agent_1", version: 1 }, environment_id: "env_named", created_at: new Date(0).toISOString() },
        { id: "sess_missing", agent: { id: "agent_1", version: 1 }, environment_id: "env_missing", created_at: new Date(0).toISOString() },
      ] })),
      http.get("/v1/environments", () => HttpResponse.json({ data: [{ id: "env_named", name: "Production sandbox" }] })),
    );
    localStorage.setItem("dt-cols:/sessions", JSON.stringify({ environment: true }));
    renderPage();
    localStorage.removeItem("dt-cols:/sessions");
    await screen.findByText("sess_named");
    expect(await screen.findByText("Production sandbox")).toBeInTheDocument();
    expect(screen.getByText("env_named")).toBeInTheDocument();
    expect(screen.getByText("env_missing")).toBeInTheDocument();
  });

  it("only offers active agents in the new-session picker", async () => {
    const statuses: Array<string | null> = [];
    server.use(
      http.get("/v1/agents/agent_active", () => HttpResponse.json({ id: "agent_active", name: "Active Agent", version: 1, mcp_servers: [] })),
      http.get("/v1/agents/agent_active/mcp-requirements", () => HttpResponse.json({ data: [] })),
      http.get("/v1/oma/access/self", () => HttpResponse.json({ mode: "enforce", role: "member", principal: { type: "user", id: "member-1" } })),
      http.get("/v1/sessions", () => HttpResponse.json({ data: [] })),
      http.get("/v1/agents", ({ request }) => {
        const status = new URL(request.url).searchParams.get("status");
        statuses.push(status);
        return HttpResponse.json({ data: status === "active"
          ? [{ id: "agent_active", name: "Active Agent" }]
          : [{ id: "agent_active", name: "Active Agent" }, { id: "agent_archived", name: "Archived Agent", archived_at: "2026-01-01T00:00:00.000Z" }] });
      }),
      http.get("/v1/environments", () => HttpResponse.json({ data: [] })),
      http.get("/v1/vaults", () => HttpResponse.json({ data: [] })),
      http.get("/v1/files", () => HttpResponse.json({ data: [] })),
      http.get("/v1/memory_stores", () => HttpResponse.json({ data: [] })),
    );

    renderPage();
    await userEvent.click(await screen.findByRole("button", { name: /new session/i }));
    await userEvent.click((await screen.findAllByRole("combobox"))[0]!);
    await screen.findByText("Active Agent");

    expect(statuses).toContain("active");
    expect(screen.queryByText("Archived Agent")).not.toBeInTheDocument();
  });

  it("opens a normal New Session with the published Agent preselected", async () => {
    server.use(
      http.get("/v1/oma/access/self", () => HttpResponse.json({ mode: "enforce", role: "member", principal: { type: "user", id: "member-1" } })),
      http.get("/v1/sessions", () => HttpResponse.json({ data: [] })),
      http.get("/v1/agents", () => HttpResponse.json({ data: [{ id: "agent_published", name: "Published Agent" }] })),
      http.get("/v1/agents/agent_published", () => HttpResponse.json({ id: "agent_published", name: "Published Agent", version: 1, mcp_servers: [] })),
      http.get("/v1/agents/agent_published/mcp-requirements", () => HttpResponse.json({ data: [] })),
      http.get("/v1/environments", () => HttpResponse.json({ data: [{ id: "env_ready", name: "Quick Start execution", status: "ready" }] })),
      http.get("/v1/environments/env_ready", () => HttpResponse.json({ id: "env_ready", name: "Quick Start execution", status: "ready" })),
      http.get("/v1/vaults", () => HttpResponse.json({ data: [] })),
      http.get("/v1/files", () => HttpResponse.json({ data: [] })),
      http.get("/v1/memory_stores", () => HttpResponse.json({ data: [] })),
      http.get("/v1/runtimes", () => HttpResponse.json({ runtimes: [] })),
    );

    renderPage("/sessions?new=1&agent_id=agent_published");

    const [agentPicker] = await screen.findAllByRole("combobox");
    expect(agentPicker).toHaveTextContent("agent_published");
  });

  it("reviews the recommended historical version and submits a normal Session with an active Agent check", async () => {
    const agent = { id: "agent_reporter", name: "Work Reporter", mcp_servers: [] };
    let createBody: unknown;
    server.use(
      http.get("/v1/oma/access/self", () => HttpResponse.json({ mode: "enforce", role: "member", principal: { type: "user", id: "member-1" } })),
      http.get("/v1/sessions", () => HttpResponse.json({ data: [] })),
      http.get("/v1/agents", () => HttpResponse.json({ data: [{ id: "agent_first", name: "Unrelated Agent" }] })),
      http.get("/v1/agents/agent_reporter", () => HttpResponse.json({ ...agent, version: 4 })),
      http.get("/v1/agents/agent_reporter/versions", () => HttpResponse.json({ data: [{ ...agent, version: 3 }] })),
      http.get("/v1/agents/agent_reporter/mcp-requirements", () => HttpResponse.json({ data: [] })),
      http.get("/v1/environments", () => HttpResponse.json({ data: [{ id: "env_trial", name: "Trial Sandbox" }] })),
      http.get("/v1/environments/env_trial", () => HttpResponse.json({ id: "env_trial", name: "Trial Sandbox" })),
      http.get("/v1/vaults", () => HttpResponse.json({ data: [] })),
      http.get("/v1/files", () => HttpResponse.json({ data: [] })),
      http.get("/v1/memory_stores", () => HttpResponse.json({ data: [] })),
      http.post("/v1/sessions", async ({ request }) => {
        createBody = await request.json();
        return HttpResponse.json({ error: { type: "agent_archived", message: "Agent unavailable" } }, { status: 409 });
      }),
    );

    renderPage("/sessions?new=1&agent_id=agent_reporter&agent_version=3&trial=1");
    await waitFor(() => expect(screen.getByLabelText("Agent version")).toHaveValue("3"));
    expect(screen.getByRole("option", { name: "v4 (latest)" })).toBeInTheDocument();
    expect(await screen.findByText(/Trial Sandbox/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Create" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("This Agent is no longer available to try.");
    expect(createBody).toMatchObject({
      agent: { id: agent.id, version: 3 },
      environment_id: "env_trial",
      require_active_agent: true,
    });
  });

  it("runs one reviewed sample task in the locked published composition version", async () => {
    const agent = { id: "agent_coordinator", name: "Totals Coordinator", mcp_servers: [] };
    let creation: unknown;
    let submitted: unknown;
    server.use(
      http.get("/v1/oma/access/self", () => HttpResponse.json({ mode: "enforce", role: "member", principal: { type: "user", id: "member-1" } })),
      http.get("/v1/sessions", () => HttpResponse.json({ data: [] })),
      http.get("/v1/agents", () => HttpResponse.json({ data: [agent] })),
      http.get("/v1/agents/agent_coordinator", () => HttpResponse.json({ ...agent, version: 5 })),
      http.get("/v1/agents/agent_coordinator/versions", () => HttpResponse.json({ data: [{ ...agent, version: 4 }] })),
      http.get("/v1/agents/agent_coordinator/mcp-requirements", () => HttpResponse.json({ data: [] })),
      http.get("/v1/environments", () => HttpResponse.json({ data: [{ id: "env_trial", name: "Trial Sandbox" }] })),
      http.get("/v1/environments/env_trial", () => HttpResponse.json({ id: "env_trial", name: "Trial Sandbox" })),
      http.get("/v1/vaults", () => HttpResponse.json({ data: [] })),
      http.get("/v1/files", () => HttpResponse.json({ data: [] })),
      http.get("/v1/memory_stores", () => HttpResponse.json({ data: [] })),
      http.post("/v1/sessions", async ({ request }) => {
        creation = await request.json();
        return HttpResponse.json({ id: "sess_composition" }, { status: 201 });
      }),
      http.post("/v1/sessions/sess_composition/events", async ({ request }) => {
        submitted = await request.json();
        return HttpResponse.json({}, { status: 202 });
      }),
    );
    renderPage("/sessions?new=1&agent_id=agent_coordinator&agent_version=4&trial=composition");
    const version = await screen.findByLabelText("Agent version");
    await waitFor(() => expect(version).toHaveValue("4"));
    expect(version).toBeDisabled();
    const run = screen.getByRole("button", { name: "Run trial" });
    expect(run).toBeDisabled();
    await userEvent.type(screen.getByLabelText(/Sample task/), "Review the synthetic sale total of 12.");
    await userEvent.click(run);
    await waitFor(() => expect(submitted).toMatchObject({
      events: [{ type: "user.message", content: [{ type: "text", text: expect.stringContaining("Review the synthetic sale total of 12.") }] }],
    }));
    expect(creation).toMatchObject({ agent: { id: agent.id, version: 4 }, require_active_agent: true, environment_id: "env_trial" });
  });

  it("does not request admin-only runtimes for a member", async () => {
    const agents = vi.fn();
    const runtimes = vi.fn();
    server.use(
      http.get("/v1/oma/access/self", () => HttpResponse.json({ mode: "enforce", role: "member", principal: { type: "user", id: "member-1" } })),
      http.get("/v1/sessions", () => HttpResponse.json({ data: [] })),
      http.get("/v1/agents", () => { agents(); return HttpResponse.json({ data: [] }); }),
      http.get("/v1/environments", () => HttpResponse.json({ data: [] })),
      http.get("/v1/vaults", () => HttpResponse.json({ data: [] })),
      http.get("/v1/files", () => HttpResponse.json({ data: [] })),
      http.get("/v1/memory_stores", () => HttpResponse.json({ data: [] })),
      http.get("/v1/runtimes", () => { runtimes(); return HttpResponse.json({ runtimes: [] }); }),
    );
    renderPage();
    await waitFor(() => expect(agents).toHaveBeenCalled());
    expect(runtimes).not.toHaveBeenCalled();
  });

  it("does not inspect vault credentials when a member selects a vault", async () => {
    const credentials = vi.fn();
    const requirementQueries: string[] = [];
    server.use(
      http.get("/v1/oma/access/self", () => HttpResponse.json({ mode: "enforce", role: "member", principal: { type: "user", id: "member-1" } })),
      http.get("/v1/sessions", () => HttpResponse.json({ data: [] })),
      http.get("/v1/agents", () => HttpResponse.json({ data: [{ id: "agent_test", name: "Test Agent" }] })),
      http.get("/v1/agents/agent_test", () => HttpResponse.json({ id: "agent_test", name: "Test Agent", version: 1, mcp_servers: [] })),
      http.get("/v1/agents/agent_test/mcp-requirements", ({ request }) => {
        const query = new URL(request.url).search;
        requirementQueries.push(query);
        return HttpResponse.json({ data: [{ host: "atlas.test", requires_vault: true,
          covered: new URL(request.url).searchParams.has("vault_id"),
          sources: [{ agent_id: "agent_child", agent_name: "Order tracking", server_name: "open-atlas" }] }] });
      }),
      http.get("/v1/environments", () => HttpResponse.json({ data: [{ id: "env_test", name: "Test Environment" }] })),
      http.get("/v1/environments/env_test", () => HttpResponse.json({ id: "env_test", name: "Test Environment" })),
      http.get("/v1/vaults", () => HttpResponse.json({ data: [{ id: "vault_test", name: "Test Vault" }] })),
      http.get("/v1/vaults/vault_test/credentials", () => { credentials(); return HttpResponse.json({ error: "This principal is not permitted to perform this action" }, { status: 403 }); }),
      http.get("/v1/files", () => HttpResponse.json({ data: [] })),
      http.get("/v1/memory_stores", () => HttpResponse.json({ data: [] })),
      http.get("/v1/runtimes", () => HttpResponse.json({ runtimes: [] })),
    );
    renderPage();
    await screen.findByRole("button", { name: /new session/i });
    await userEvent.click(screen.getByRole("button", { name: /new session/i }));
    await screen.findByText(/Agent topology uses 1 MCP service/i);
    await userEvent.click(await screen.findByLabelText(/test vault/i));
    await waitFor(() => expect(credentials).not.toHaveBeenCalled());
    await waitFor(() => expect(requirementQueries.some((query) => query.includes("vault_id=vault_test"))).toBe(true));
  });

  it("loads only workspace-scoped files for the new-session resource picker", async () => {
    let fileScope: string | null = null;

    server.use(
      http.get("/v1/sessions", () => HttpResponse.json({ data: [] })),
      http.get("/v1/agents", () => HttpResponse.json({ data: [] })),
      http.get("/v1/environments", () => HttpResponse.json({ data: [] })),
      http.get("/v1/vaults", () => HttpResponse.json({ data: [] })),
      http.get("/v1/files", ({ request }) => {
        fileScope = new URL(request.url).searchParams.get("scope");
        return HttpResponse.json({ data: [] });
      }),
      http.get("/v1/memory_stores", () => HttpResponse.json({ data: [] })),
      http.get("/v1/runtimes", () => HttpResponse.json({ runtimes: [] })),
    );

    renderPage();

    await waitFor(() => expect(fileScope).toBe("workspace"));
  });

  it("sends the user-entered title in the create-session request", async () => {
    let createBody: unknown;

    server.use(
      http.get("/v1/sessions", () => HttpResponse.json({ data: [] })),
      http.get("/v1/agents", () =>
        HttpResponse.json({
          data: [{ id: "agent_test", name: "Test Agent" }],
        }),
      ),
      http.get("/v1/agents/agent_test", () =>
        HttpResponse.json({
          id: "agent_test",
          name: "Test Agent",
          version: 1,
          mcp_servers: [],
        }),
      ),
      http.get("/v1/agents/agent_test/mcp-requirements", () => HttpResponse.json({ data: [] })),
      http.get("/v1/environments", () =>
        HttpResponse.json({
          data: [{ id: "env_test", name: "Test Environment" }],
        }),
      ),
      http.get("/v1/environments/env_test", () =>
        HttpResponse.json({
          id: "env_test",
          name: "Test Environment",
        }),
      ),
      http.get("/v1/vaults", () => HttpResponse.json({ data: [] })),
      http.get("/v1/files", () => HttpResponse.json({ data: [] })),
      http.get("/v1/memory_stores", () => HttpResponse.json({ data: [] })),
      http.get("/v1/runtimes", () => HttpResponse.json({ runtimes: [] })),
      http.post("/v1/sessions", async ({ request }) => {
        createBody = await request.json();
        return HttpResponse.json(
          {
            id: "sess_test",
            agent_id: "agent_test",
            environment_id: "env_test",
            title: "My explicit title",
            status: "idle",
            created_at: new Date(0).toISOString(),
          },
          { status: 201 },
        );
      }),
    );

    renderPage();

    await waitFor(() => {
      expect(screen.getByRole("button", { name: /new session/i })).toBeEnabled();
    });
    await userEvent.click(screen.getByRole("button", { name: /new session/i }));

    await screen.findByText(/Test Agent/);
    await screen.findByText(/Test Environment/);
    await userEvent.type(screen.getByLabelText(/title/i), "My explicit title");
    await userEvent.click(screen.getByRole("button", { name: "Create" }));

    await waitFor(() => {
      expect(createBody).toMatchObject({
        agent: { id: "agent_test", version: 1 },
        environment_id: "env_test",
        title: "My explicit title",
      });
    });
  });
});
