import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";
import { server } from "../../mocks/server";
import { AgentSchedulesSection } from "./AgentSchedulesSection";

function renderSection() {
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MemoryRouter><AgentSchedulesSection agent={{ id: "agent_1", name: "Digest", version: 3 }} versions={[{ version: 2, skills: [{ skill_id: "skill_1", version: "latest" }] }, { version: 3, skills: [{ skill_id: "skill_1", version: "v3" }] }]} /></MemoryRouter></QueryClientProvider>);
}

describe("<AgentSchedulesSection />", () => {
  it("pauses and resumes a schedule, showing the active state again", async () => {
    let status = "active";
    const actions: string[] = [];
    const schedule = () => ({ id: "sch_1", name: "Daily", agent_id: "agent_1", agent_version: 3, environment_id: "env_1", initial_message: "Run", cron_expression: "0 9 * * *", timezone: "UTC", status, next_run_at: "2030-01-01T09:00:00.000Z", last_run_at: null, vault_ids: [], resources: [] });
    server.use(
      http.get("/v1/oma/access/self", () => HttpResponse.json({ mode: "enforce", role: "owner", principal: { type: "user", id: "owner_1" } })),
      http.get("/v1/agent-schedules", () => HttpResponse.json({ data: [schedule()] })),
      http.post("/v1/agent-schedules/sch_1/:action", ({ params }) => {
        actions.push(String(params.action));
        status = params.action === "pause" ? "paused" : "active";
        return HttpResponse.json(schedule());
      }),
    );
    renderSection();
    await userEvent.click(await screen.findByRole("button", { name: "Pause" }));
    expect(await screen.findByText("paused", { exact: true })).toBeInTheDocument();
    await userEvent.click(await screen.findByRole("button", { name: "Resume" }));
    expect(await screen.findByText("active", { exact: true })).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "Pause" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Run now" })).toBeEnabled();
    expect(actions).toEqual(["pause", "resume"]);
  });

  it("keeps a failed resume retryable and shows the reason", async () => {
    const schedule = { id: "sch_1", name: "Daily", agent_id: "agent_1", agent_version: 3, environment_id: "env_1", initial_message: "Run", cron_expression: "0 9 * * *", timezone: "UTC", status: "paused", next_run_at: null, last_run_at: null, vault_ids: [], resources: [] };
    server.use(
      http.get("/v1/oma/access/self", () => HttpResponse.json({ mode: "enforce", role: "owner", principal: { type: "user", id: "owner_1" } })),
      http.get("/v1/agent-schedules", () => HttpResponse.json({ data: [schedule] })),
      http.post("/v1/agent-schedules/sch_1/resume", () => HttpResponse.json({ error: "cron expression has no upcoming occurrence" }, { status: 422 })),
    );
    renderSection();
    await userEvent.click(await screen.findByRole("button", { name: "Resume" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("cron expression has no upcoming occurrence");
    expect(screen.getByRole("button", { name: "Resume" })).toBeEnabled();
    expect(screen.getByText("paused", { exact: true })).toBeInTheDocument();
  });

  it("creates a schedule bound to this agent and version", async () => {
    let body: unknown;
    server.use(
      http.get("/v1/oma/access/self", () => HttpResponse.json({ mode: "enforce", role: "admin", principal: { type: "user", id: "admin_1" } })),
      http.get("/v1/me", () => HttpResponse.json({ user: { id: "admin_1", email: "admin@example.com", name: "Admin" } })),
      http.get("/v1/agent-schedules/notification-options", () => HttpResponse.json({ data: { smtp: [], endpoints: [] } })),
      http.get("/v1/agent-schedules", () => HttpResponse.json({ data: [] })),
      http.get("/v1/environments", () => HttpResponse.json({ data: [{ id: "env_1", name: "Production", status: "ready" }] })),
      http.get("/v1/vaults", () => HttpResponse.json({ data: [{ id: "vault_1", name: "MCP credentials" }] })),
      http.get("/v1/files", () => HttpResponse.json({ data: [{ id: "file_1", filename: "brief.pdf" }] })),
      http.get("/v1/memory_stores", () => HttpResponse.json({ data: [{ id: "memory_1", name: "Team memory" }] })),
      http.get("/v1/runtimes", () => HttpResponse.json({ runtimes: [] })),
      http.post("/v1/agent-schedules", async ({ request }) => {
        body = await request.json();
        return HttpResponse.json({ id: "sch_1" }, { status: 201 });
      }),
    );
    renderSection();
    await userEvent.click(await screen.findByRole("button", { name: "New schedule" }));
    expect(screen.getByText("OMA run contract")).toBeInTheDocument();
    expect(screen.getByText("Fresh session per run")).toBeInTheDocument();
    expect(screen.getByText("Generated cron")).toBeInTheDocument();
    expect(screen.getByLabelText("Initial message")).toHaveClass("w-full");
    await userEvent.selectOptions(screen.getByLabelText("Environment"), "env_1");
    await screen.findByText("Run resources");
    const resourceChecks = await screen.findAllByRole("checkbox");
    await userEvent.click(resourceChecks[0]!);
    await userEvent.click(resourceChecks[1]!);
    await userEvent.click(resourceChecks[2]!);
    await userEvent.type(screen.getByLabelText("Initial message"), "Create the digest");
    await userEvent.click(screen.getByRole("button", { name: "Create recurring run" }));
    await waitFor(() => expect(body).toMatchObject({ agent_id: "agent_1", agent_version: 3, environment_id: "env_1", initial_message: "Create the digest", vault_ids: ["vault_1"], resources: [{ type: "file", file_id: "file_1" }, { type: "memory_store", memory_store_id: "memory_1", access: "read_write" }], cron: { expression: "0 9 * * 1-5" } }));
  });

  it("rebinds an unavailable Vault while keeping a legacy Agent version", async () => {
    let body: Record<string, unknown> | undefined;
    server.use(
      http.get("/v1/oma/access/self", () => HttpResponse.json({ mode: "enforce", role: "owner", principal: { type: "user", id: "owner_1" } })),
      http.get("/v1/me", () => HttpResponse.json({ user: { id: "owner_1", email: "owner@example.com", name: "Owner" } })),
      http.get("/v1/agent-schedules/notification-options", () => HttpResponse.json({ data: { smtp: [], endpoints: [] } })),
      http.get("/v1/agent-schedules", () => HttpResponse.json({ data: [{ id: "sch_1", name: "Daily", agent_id: "agent_1", agent_version: 2, environment_id: "env_1", initial_message: "Run", cron_expression: "0 9 * * *", timezone: "UTC", status: "active", history_retention_days: null, next_run_at: null, last_run_at: null, vault_ids: ["vault_1", "vault_missing"], resources: [{ type: "file", file_id: "file_1", mount_path: "/workspace/report.pdf" }, { type: "memory_store", memory_store_id: "memory_1", access: "read_only", mount_path: "/workspace/memory", instructions: "Reference notes" }] }] })),
      http.get("/v1/environments", () => HttpResponse.json({ data: [{ id: "env_1", name: "Production", status: "ready" }] })),
      http.get("/v1/vaults", () => HttpResponse.json({ data: [{ id: "vault_1", name: "Current vault" }] })),
      http.get("/v1/files", () => HttpResponse.json({ data: [] })),
      http.get("/v1/memory_stores", () => HttpResponse.json({ data: [] })),
      http.get("/v1/runtimes", () => HttpResponse.json({ runtimes: [] })),
      http.put("/v1/agent-schedules/sch_1", async ({ request }) => { body = await request.json() as Record<string, unknown>; return HttpResponse.json({ id: "sch_1" }); }),
    );
    renderSection();
    await userEvent.click(await screen.findByRole("button", { name: /Edit/ }));
    expect(screen.getByText(/Agent v2 has unpinned Skills/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Use Agent v3" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save changes" })).toBeEnabled();
    expect(screen.getByText(/Saving schedule changes will not make this Agent version runnable/)).toBeInTheDocument();
    expect((await screen.findAllByText("Not in available list — clear if inaccessible")).length).toBe(3);
    expect(screen.getByText("2 bound")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("checkbox", { name: /Current vault/ }));
    expect(screen.getByText("1 bound")).toBeInTheDocument();
    expect(screen.getAllByText("1 selected binding is not in the available list. Clear all to replace the bindings.")).toHaveLength(3);
    await userEvent.click(screen.getByRole("button", { name: "Clear all Credential vaults" }));
    expect(screen.getByText("0 bound")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("checkbox", { name: /Current vault/ }));
    await userEvent.click(screen.getByRole("button", { name: /Save/ }));
    await waitFor(() => expect(body).toMatchObject({ agent_version: 2, vault_ids: ["vault_1"], resources: [{ type: "file", file_id: "file_1", mount_path: "/workspace/report.pdf" }, { type: "memory_store", memory_store_id: "memory_1", access: "read_only", mount_path: "/workspace/memory", instructions: "Reference notes" }] }));
  });
});
