import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { beforeEach, describe, expect, it } from "vitest";
import { server } from "../mocks/server";
import { Dashboard } from "./Dashboard";

beforeEach(() => {
  server.use(http.get("/v1/oma/analytics/session_examples", () => HttpResponse.json({ data: { window: "30d", sample_size: 0, examples: [] }, data_refreshed_at: "2026-11-20T00:00:00.000Z" })));
  server.use(http.get("/v1/oma/analytics/agent_usage", () => HttpResponse.json({ data: { window: "30d", starting_at: "2026-10-21T00:00:00.000Z", ending_at: "2026-11-20T00:00:00.000Z", sample_size: 0, agents: [] }, data_refreshed_at: "2026-11-20T00:00:00.000Z" })));
});

const member = { mode: "enforce", role: "member", principal: { type: "user", id: "member-1" } };
const agent = {
  id: "agent_report", name: "Monthly report assistant", description: "Build monthly sales reports",
  model: "claude-sonnet-4-6", version: 3, created_at: "2026-01-01T00:00:00Z",
  owner: { type: "user", id: "member-1" }, visibility: "private", migration_state: "resolved",
  skills: [{ skill_id: "skill_sheets", type: "custom", version: "2" }],
  mcp_servers: [{ name: "sales-data", url: "https://mcp.example.test" }],
  tools: [{ type: "custom", name: "export_report", description: "Export report" }],
};

function Location() { const location = useLocation(); return <output data-testid="location">{location.pathname}</output>; }
function renderPage() {
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter initialEntries={["/"]}><Routes><Route path="/" element={<Dashboard />} /><Route path="*" element={<Location />} /></Routes></MemoryRouter>
  </QueryClientProvider>);
}

describe("Explore landing page", () => {
  it("helps browse capabilities, distinguishes catalog visibility from Agent bindings, and starts a Session with the edited prompt", async () => {
    let createdSession: unknown;
    let postedEvents: unknown;
    server.use(
      http.get("/v1/oma/access/self", () => HttpResponse.json(member)),
      http.get("/v1/agents", () => HttpResponse.json({ data: [agent] })),
      http.get("/v1/skills", () => HttpResponse.json({ data: [{ id: "skill_sheets", name: "Spreadsheet analysis" }] })),
      http.get("/v1/environments", () => HttpResponse.json({ data: [{ id: "env_local", name: "Local sandbox", status: "ready" }] })),
      http.get("/v1/mcp-registry", () => HttpResponse.json({ data: [{ id: "catalog_sales", name: "Sales data", url: "https://catalog.example.test", description: "Read sales data" }] })),
      http.post("/v1/sessions", async ({ request }) => { createdSession = await request.json(); return HttpResponse.json({ id: "session-new" }, { status: 201 }); }),
      http.post("/v1/sessions/session-new/events", async ({ request }) => { postedEvents = await request.json(); return HttpResponse.json({ accepted: true }, { status: 201 }); }),
    );
    renderPage();
    const user = userEvent.setup();

    expect(await screen.findByRole("heading", { name: "Explore workspace capabilities" })).toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: /search Agents and capabilities/i })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /data & reporting/i }));
    expect(await screen.findByText("Monthly report assistant")).toBeInTheDocument();
    await user.click(screen.getByText("Configuration details"));
    expect(screen.getByText(/Spreadsheet analysis · v2/)).toBeInTheDocument();
    expect(screen.getByText("sales-data")).toBeInTheDocument();
    expect(screen.getByText(/export_report — Export report/)).toBeInTheDocument();
    expect(screen.getByText(/Authorization and reachability are not checked/)).toBeInTheDocument();
    expect(screen.getByText(/Directory:/)).toBeInTheDocument();
    expect(screen.queryByText(/connected and ready/i)).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: /reuse as draft/i })).toHaveAttribute("href", "/agents/agent_report?edit=builder");
    await user.type(screen.getByRole("textbox", { name: /filter available Agents/i }), "spreadsheet");
    expect(screen.getByText("Monthly report assistant")).toBeInTheDocument();
    await user.clear(screen.getByRole("textbox", { name: /filter available Agents/i }));

    await user.click(screen.getByRole("button", { name: /try monthly report assistant/i }));
    const prompt = screen.getByRole("textbox", { name: /starter prompt/i });
    await user.clear(prompt);
    await user.type(prompt, "Summarize this week's sales by region.");
    await user.click(screen.getByRole("button", { name: /start session/i }));

    await waitFor(() => expect(createdSession).toEqual({ agent: { id: "agent_report", version: 3 }, environment_id: "env_local", title: "Monthly report assistant" }));
    expect(postedEvents).toEqual({ events: [{ type: "user.message", content: [{ type: "text", text: "Summarize this week's sales by region." }] }] });
    await waitFor(() => expect(screen.getByTestId("location")).toHaveTextContent("/sessions/session-new"));
  });

  it("explains when no active matching Agent is available", async () => {
    server.use(
      http.get("/v1/oma/access/self", () => HttpResponse.json(member)),
      http.get("/v1/agents", () => HttpResponse.json({ data: [] })),
      http.get("/v1/skills", () => HttpResponse.json({ data: [] })),
      http.get("/v1/environments", () => HttpResponse.json({ data: [] })),
      http.get("/v1/mcp-registry", () => HttpResponse.json({ data: [] })),
    );
    renderPage();
    expect(await screen.findByText(/No matching Agent is available yet/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /browse all agents/i })).toHaveAttribute("href", "/agents");
  });

  it("shows a concise Agent card set first and expands the catalog on demand", async () => {
    const agents = Array.from({ length: 8 }, (_, index) => ({ ...agent, id: `agent_${index}`, name: `Workspace Agent ${index + 1}` }));
    server.use(
      http.get("/v1/oma/access/self", () => HttpResponse.json(member)),
      http.get("/v1/agents", () => HttpResponse.json({ data: agents })),
      http.get("/v1/skills", () => HttpResponse.json({ data: [] })),
      http.get("/v1/environments", () => HttpResponse.json({ data: [] })),
      http.get("/v1/mcp-registry", () => HttpResponse.json({ data: [] })),
    );
    renderPage();
    expect(await screen.findByText("Workspace Agent 1")).toBeInTheDocument();
    expect(screen.getAllByRole("article")).toHaveLength(6);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Show all 8 Agents" }));
    expect(screen.getAllByRole("article")).toHaveLength(8);
  });

  it("ranks the default Agent list by recent Sessions and offers a name sort", async () => {
    const agents = Array.from({ length: 8 }, (_, index) => ({ ...agent, id: `agent_${index}`, name: `Workspace Agent ${index + 1}` })).reverse();
    server.use(
      http.get("/v1/oma/access/self", () => HttpResponse.json(member)),
      http.get("/v1/agents", () => HttpResponse.json({ data: agents })),
      http.get("/v1/skills", () => HttpResponse.json({ data: [] })),
      http.get("/v1/environments", () => HttpResponse.json({ data: [] })),
      http.get("/v1/mcp-registry", () => HttpResponse.json({ data: [] })),
      http.get("/v1/oma/analytics/agent_usage", () => HttpResponse.json({ data: {
        window: "30d", starting_at: "2026-10-21T00:00:00.000Z", ending_at: "2026-11-20T00:00:00.000Z", sample_size: 8,
        agents: agents.map((item, index) => ({ agent_id: item.id, session_count: Number(item.id.slice(-1)) + 10 })),
      }, data_refreshed_at: "2026-11-20T00:00:00.000Z" })),
    );
    renderPage();
    expect(await screen.findByText("Workspace Agent 8")).toBeInTheDocument();
    const firstCardName = () => screen.getAllByRole("article")[0]?.querySelector("h3")?.textContent;
    expect(firstCardName()).toBe("Workspace Agent 8");
    expect(screen.getByText("17 Sessions · last 30 days")).toBeInTheDocument();

    await userEvent.setup().selectOptions(screen.getByRole("combobox", { name: "Sort Agents" }), "name");
    await waitFor(() => expect(firstCardName()).toBe("Workspace Agent 1"));
  });

  it("keeps task match ahead of activity and offers activity sorting within a task", async () => {
    const agents = [
      { ...agent, id: "agent_sales", name: "Sales Reporting Specialist", description: "Prepare weekly sales reports.", skills: [], mcp_servers: [], tools: [] },
      { ...agent, id: "agent_excel", name: "Excel Assistant", description: "Help with Excel files.", skills: [], mcp_servers: [], tools: [] },
    ];
    server.use(
      http.get("/v1/oma/access/self", () => HttpResponse.json(member)),
      http.get("/v1/agents", () => HttpResponse.json({ data: agents })),
      http.get("/v1/skills", () => HttpResponse.json({ data: [] })),
      http.get("/v1/environments", () => HttpResponse.json({ data: [] })),
      http.get("/v1/mcp-registry", () => HttpResponse.json({ data: [] })),
      http.get("/v1/oma/analytics/agent_usage", () => HttpResponse.json({ data: {
        window: "30d", starting_at: "2026-10-21T00:00:00.000Z", ending_at: "2026-11-20T00:00:00.000Z", sample_size: 2,
        agents: [{ agent_id: "agent_sales", session_count: 5 }, { agent_id: "agent_excel", session_count: 100 }],
      }, data_refreshed_at: "2026-11-20T00:00:00.000Z" })),
    );
    renderPage();
    const firstCardName = () => screen.getAllByRole("article")[0]?.querySelector("h3")?.textContent;
    expect(await screen.findByText("100 Sessions · last 30 days")).toBeInTheDocument();
    await waitFor(() => expect(firstCardName()).toBe("Excel Assistant"));

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: /data & reporting/i }));
    await waitFor(() => expect(firstCardName()).toBe("Sales Reporting Specialist"));
    await user.selectOptions(screen.getByRole("combobox", { name: "Sort Agents" }), "activity");
    await waitFor(() => expect(firstCardName()).toBe("Excel Assistant"));
  });

  it("asks OMA for task matches and opens Activities in an Explore drawer", async () => {
    let requestBody: unknown;
    server.use(
      http.get("/v1/oma/access/self", () => HttpResponse.json(member)),
      http.get("/v1/agents", () => HttpResponse.json({ data: [agent] })),
      http.get("/v1/skills", () => HttpResponse.json({ data: [] })),
      http.get("/v1/environments", () => HttpResponse.json({ data: [] })),
      http.get("/v1/mcp-registry", () => HttpResponse.json({ data: [] })),
      http.get("/v1/ask_oma/history", () => HttpResponse.json({ data: [], has_more: false })),
      http.post("/v1/ask_oma/builder/conversations", async ({ request }) => {
        requestBody = await request.json();
        return HttpResponse.json({
          session_id: "activity-1", reply: "This Agent may fit; confirm its data access.", transcript: [],
          summary: { agent_name: "", business_goal: "weekly reports", audience: "", inputs: [], outputs: [], constraints: [], confirmed: [], suggestions: [], open_questions: [], source_notes: [], skill_recommendations: [], connection_recommendations: [], agent_recommendations: [{
            agent_id: "agent_report", name: "Monthly report assistant", version: 3, reason: "It prepares sales reports.",
            gaps: ["No live data access is confirmed."], prerequisites: ["Provide a sales data source."], conditions_to_confirm: ["Confirm the reporting period."],
          }] },
        });
      }),
    );
    renderPage();
    const user = userEvent.setup();
    await user.type(await screen.findByRole("textbox", { name: /describe what you need/i }), "Prepare weekly sales reports");
    await user.click(screen.getByRole("button", { name: /ask oma to find/i }));
    expect(await screen.findByText("This Agent may fit; confirm its data access.")).toBeInTheDocument();
    expect(screen.getByText(/No live data access is confirmed/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /view monthly report assistant/i })).toHaveAttribute("href", "/agents/agent_report");
    await user.click(screen.getByRole("button", { name: "Ask OMA Activities" }));
    const activitiesDialog = await screen.findByRole("dialog", { name: /Ask OMA Activities/ });
    expect(activitiesDialog).toHaveClass("w-[80vw]", "sm:max-w-[80rem]");
    expect(activitiesDialog).toHaveClass("bg-bg", "text-fg");
    expect(await screen.findByText("No Ask OMA activities match these filters.")).toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "Your question" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Refresh activities" })).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: /Ask OMA Activities/ })).not.toBeInTheDocument();
    expect(requestBody).toEqual({ message: "Prepare weekly sales reports" });
  });

  it("keeps manual Explore browsing available when Ask OMA is unavailable", async () => {
    server.use(
      http.get("/v1/oma/access/self", () => HttpResponse.json(member)),
      http.get("/v1/agents", () => HttpResponse.json({ data: [agent] })),
      http.get("/v1/skills", () => HttpResponse.json({ data: [] })),
      http.get("/v1/environments", () => HttpResponse.json({ data: [] })),
      http.get("/v1/mcp-registry", () => HttpResponse.json({ data: [] })),
      http.post("/v1/ask_oma/builder/conversations", () => HttpResponse.json({ error: "unavailable" }, { status: 503 })),
    );
    renderPage();
    const user = userEvent.setup();
    await user.type(await screen.findByRole("textbox", { name: /describe what you need/i }), "Reports");
    await user.click(screen.getByRole("button", { name: /ask oma to find/i }));
    expect(await screen.findByText(/Ask OMA is unavailable right now/)).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: /filter available Agents/i })).toBeEnabled();
    expect(screen.getByRole("link", { name: /all agents/i })).toHaveAttribute("href", "/agents");
  });

  it("respects private Agent access when showing try and draft actions", async () => {
    server.use(
      http.get("/v1/oma/access/self", () => HttpResponse.json({ ...member, principal: { type: "user", id: "another-member" } })),
      http.get("/v1/agents", () => HttpResponse.json({ data: [agent] })),
      http.get("/v1/skills", () => HttpResponse.json({ data: [] })),
      http.get("/v1/environments", () => HttpResponse.json({ data: [] })),
      http.get("/v1/mcp-registry", () => HttpResponse.json({ data: [] })),
    );
    renderPage();
    expect(await screen.findByText(/No matching Agent is available yet/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /try monthly report assistant/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /reuse as a draft/i })).not.toBeInTheDocument();
  });

  it("explains a missing execution Environment before Session launch", async () => {
    server.use(
      http.get("/v1/oma/access/self", () => HttpResponse.json(member)),
      http.get("/v1/agents", () => HttpResponse.json({ data: [agent] })),
      http.get("/v1/skills", () => HttpResponse.json({ data: [] })),
      http.get("/v1/environments", () => HttpResponse.json({ data: [] })),
      http.get("/v1/mcp-registry", () => HttpResponse.json({ data: [] })),
    );
    renderPage();
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: /try monthly report assistant/i }));
    expect(await screen.findByText(/No Environment is available/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /start Session/i })).toBeDisabled();
  });

  it("shows administrator usage with an explicit window and separates binding evidence from runtime calls", async () => {
    let requestedWindow = "";
    server.use(
      http.get("/v1/oma/access/self", () => HttpResponse.json({ ...member, role: "admin" })),
      http.get("/v1/agents", () => HttpResponse.json({ data: [] })),
      http.get("/v1/skills", () => HttpResponse.json({ data: [] })),
      http.get("/v1/environments", () => HttpResponse.json({ data: [] })),
      http.get("/v1/mcp-registry", () => HttpResponse.json({ data: [] })),
      http.get("/v1/oma/analytics/resource_usage", ({ request }) => {
        requestedWindow = new URL(request.url).searchParams.get("window") ?? "";
        return HttpResponse.json({ data: {
          window: requestedWindow, starting_at: "2026-11-01T00:00:00.000Z", ending_at: "2026-11-20T00:00:00.000Z", sample_size: 4,
          agents: [{ id: "a", name: "Report Agent", count: 4 }],
          skills: [{ id: "s", name: "Spreadsheet skill", count: 2, sample_size: 2, measure: "session_usage_proxy" }],
          mcp: [{ id: "Sales MCP", name: "Sales MCP", count: 3, sample_size: 2, measure: "observed_calls" }],
          custom_tools: [{ id: "export", name: "export", count: 1, sample_size: 1, measure: "observed_calls" }],
          environments: [{ id: "e", name: "Local sandbox", count: 4 }],
        }, data_refreshed_at: "2026-11-20T00:00:00.000Z" });
      }),
    );
    renderPage();
    expect(await screen.findByRole("heading", { name: "Resource usage" })).toBeInTheDocument();
    expect(await screen.findByText(/4 Sessions in this sample/)).toBeInTheDocument();
    expect(screen.getByText(/counts show activity, not quality or success/i)).toBeInTheDocument();
    expect(screen.getByRole("progressbar", { name: "Spreadsheet skill: 2 Sessions" })).toBeInTheDocument();
    expect(screen.getByText(/Sessions with a custom Skill bound, not confirmed instruction use/i)).toBeInTheDocument();
    expect(screen.getByRole("progressbar", { name: "Sales MCP: 3 calls" })).toBeInTheDocument();
    expect(screen.getByText("Across 2 Sessions")).toBeInTheDocument();
    const windowSelect = screen.getByRole("combobox", { name: "Usage time window" });
    await userEvent.selectOptions(windowSelect, "7d");
    await waitFor(() => expect(requestedWindow).toBe("7d"));
  });

  it("shows anonymized real Session patterns to members with only currently authorized source links", async () => {
    server.use(
      http.get("/v1/oma/access/self", () => HttpResponse.json(member)),
      http.get("/v1/agents", () => HttpResponse.json({ data: [] })),
      http.get("/v1/skills", () => HttpResponse.json({ data: [] })),
      http.get("/v1/environments", () => HttpResponse.json({ data: [] })),
      http.get("/v1/mcp-registry", () => HttpResponse.json({ data: [] })),
      http.get("/v1/oma/analytics/session_examples", () => HttpResponse.json({ data: {
        window: "30d", sample_size: 3, examples: [{
          task_type: "Data & reporting", session_count: 3,
          resources: { agent: true, skills: 2, mcp_servers: 1, mcp_calls: 4, custom_tools: 1, custom_tool_calls: 2 },
          environment_category: "Cloud environment", output_type: "Text response observed", result_signal: "Reached idle",
          source_session_url: "/sessions/session-readable",
        }],
      }, data_refreshed_at: "2026-11-20T00:00:00.000Z" })),
    );
    renderPage();
    expect(await screen.findByRole("heading", { name: "Examples from real Sessions" })).toBeInTheDocument();
    expect(await screen.findByText("3 Sessions with this pattern")).toBeInTheDocument();
    expect(screen.getByText(/2 Skills bound · 1 MCP connector configured, 4 observed calls/)).toBeInTheDocument();
    expect(screen.getByText(/Cloud environment · Text response observed · Reached idle/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /open a source session/i })).toHaveAttribute("href", "/sessions/session-readable");
    expect(screen.getByText(/signals describe activity, not task success/i)).toBeInTheDocument();
  });
});
