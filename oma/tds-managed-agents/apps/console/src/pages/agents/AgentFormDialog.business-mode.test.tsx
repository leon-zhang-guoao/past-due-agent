import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { useState } from "react";
import { MemoryRouter, useLocation } from "react-router";
import { beforeEach, describe, expect, it } from "vitest";

import { server } from "../../mocks/server";
import type { AgentRecord } from "../../types/agent";
import { AgentFormDialog } from "./AgentFormDialog";

function LocationDisplay() {
  const location = useLocation();
  return <output data-testid="location">{`${location.pathname}${location.search}`}</output>;
}

function builderResponse(draft: { name: string; audience: string; business_goal: string; output_format: string; rationale: string }, sourceNotes: string[] = [], skillRecommendations: Array<{ skill_id: string; reason: string }> = [], connectionRecommendations: Array<{ connection_id: string; reason: string }> = []) {
  return HttpResponse.json({
    session_id: "sess_builder",
    reply: draft.rationale,
    transcript: [{ role: "assistant", text: draft.rationale }],
    summary: {
      agent_name: draft.name, business_goal: draft.business_goal,
      audience: draft.audience,
      inputs: [], outputs: draft.output_format ? [draft.output_format] : [], constraints: [], confirmed: [], suggestions: [], open_questions: [], source_notes: sourceNotes,
      skill_recommendations: skillRecommendations,
      connection_recommendations: connectionRecommendations,
    },
  });
}

function renderDialog({
  editAgent,
  updatedEditAgent,
  customSkills = [],
}: {
  editAgent?: AgentRecord;
  updatedEditAgent?: AgentRecord;
  customSkills?: Array<{ id: string; name: string; description: string; latest_version?: string; retired?: boolean }>;
} = {}) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <BuilderDialogHarness
          editAgent={editAgent}
          updatedEditAgent={updatedEditAgent}
          customSkills={customSkills}
        />
        <LocationDisplay />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function BuilderDialogHarness({
  editAgent,
  updatedEditAgent,
  customSkills,
}: {
  editAgent?: AgentRecord;
  updatedEditAgent?: AgentRecord;
  customSkills: Array<{ id: string; name: string; description: string; latest_version?: string; retired?: boolean }>;
}) {
  const [activeEditAgent, setActiveEditAgent] = useState(editAgent);
  return <AgentFormDialog
    open
    onClose={() => undefined}
    onCreated={() => { if (updatedEditAgent) setActiveEditAgent(updatedEditAgent); }}
    allAgents={[]}
    editAgent={activeEditAgent}
    customSkills={customSkills}
    modelCards={[]}
    runtimes={[]}
  />;
}

describe("<AgentFormDialog /> business mode", () => {
  beforeEach(() => {
    server.use(http.get("/v1/oma/access/self", () => HttpResponse.json({
      mode: "legacy", role: "operator", principal: { type: "user", id: "maker" },
    })));
    server.use(http.post("/v1/ask_oma/builder/conversations", () => builderResponse({
        name: "Business assistant",
        audience: "Business users",
        business_goal: "Help the business team complete the requested work.",
        output_format: "Start with the outcome and next step.",
        rationale: "This creates a reviewable business draft.",
      })));
    server.use(
      http.get("/v1/skills/:id", () => HttpResponse.json({ latest_version: "3" })),
      http.get("/v1/skills/:id/versions", () => HttpResponse.json({ data: [{ version: "3" }] })),
    );
    server.use(http.get("/v1/environments", () => HttpResponse.json({ data: [] })));
    server.use(http.get("/v1/mcp-registry", () => HttpResponse.json({ data: [] })));
  });
  it("presents templates as business recipes with included capabilities", () => {
    server.use(
      http.get("/v1/harnesses", () => HttpResponse.json({ data: [] })),
    );

    renderDialog();

    expect(screen.getByRole("button", { name: /start from scratch/i })).toBeInTheDocument();
    expect(screen.getByText("Connected systems: notion, slack")).toBeInTheDocument();
    expect(screen.getAllByText(/Before launch: review the business goal/i).length).toBeGreaterThan(0);
  });

  it("opens a template preview with source, setup, and limitation details before creating an Agent", async () => {
    server.use(
      http.get("/v1/harnesses", () => HttpResponse.json({ data: [] })),
    );

    renderDialog();
    await userEvent.click(screen.getByRole("button", { name: /Codebase explorer/i }));

    expect(screen.getByText("Source & adaptation notes")).toBeInTheDocument();
    expect(screen.getByText("Setup requirements")).toBeInTheDocument();
    expect(screen.getByText("Current limitations")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Use this template" })).toBeInTheDocument();
    expect(screen.queryByText("Evaluation Plan")).not.toBeInTheDocument();
  });

  it("uses the business builder by default and keeps technical controls in Advanced", async () => {
    server.use(
      http.get("/v1/harnesses", () =>
        HttpResponse.json({
          data: [{
            id: "default",
            display_name: "Default",
            description: "Default agent harness",
            provider: "OMA",
            version: "1",
            status: "ready",
            capabilities: [],
          }],
        }),
      ),
    );

    renderDialog();

    await userEvent.click(screen.getByRole("button", { name: /start from scratch/i }));

    expect(screen.getByText("Build with Ask OMA")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Agent configuration draft" })).toBeInTheDocument();
    expect(screen.queryByText("Harness")).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Advanced" }));

    expect(screen.getByText("Harness")).toBeInTheDocument();
    expect(screen.getByText("System Prompt")).toBeInTheDocument();
  });

  it("lists send_notification in the Advanced Tools tab for agent creation", async () => {
    server.use(http.get("/v1/harnesses", () => HttpResponse.json({ data: [] })));
    renderDialog();

    await userEvent.click(screen.getByRole("button", { name: /start from scratch/i }));
    await userEvent.click(screen.getByRole("button", { name: "Advanced" }));
    await userEvent.click(screen.getByRole("tab", { name: "Tools" }));

    expect(screen.getByText("send_notification (opt-in)")).toBeInTheDocument();
    expect(screen.getByText(/active workspace email, Slack, or Teams transport/i)).toBeInTheDocument();
  });

  it("explains custom tool request fields and lets the user add one", async () => {
    server.use(http.get("/v1/harnesses", () => HttpResponse.json({ data: [] })));
    renderDialog();

    await userEvent.click(screen.getByRole("button", { name: /start from scratch/i }));
    await userEvent.click(screen.getByRole("button", { name: "Advanced" }));
    await userEvent.click(screen.getByRole("tab", { name: "Tools" }));
    await userEvent.click(screen.getByRole("button", { name: "Add custom tool" }));

    const customTools = screen.getByRole("region", { name: "Custom tools" });
    expect(within(customTools).getByText(/Each field is one piece of information/)).toBeInTheDocument();
    expect(within(customTools).getByText(/customer_id/)).toBeInTheDocument();
    expect(within(customTools).getByText(/Agent can call this tool without arguments/)).toBeInTheDocument();

    await userEvent.click(within(customTools).getByRole("button", { name: "Add request field" }));

    expect(within(customTools).getByLabelText("Field name")).toHaveValue("field_1");
    expect(within(customTools).getByLabelText("Type")).toHaveValue("string");
  });

  it("lists send_notification in the Advanced Tools tab when editing an Agent", async () => {
    server.use(http.get("/v1/harnesses", () => HttpResponse.json({ data: [] })));
    renderDialog({
      editAgent: {
        id: "agent_notification",
        name: "Notifier",
        model: "claude-sonnet-4-6",
        system: "Notify the operations team.",
        version: 1,
        created_at: "2026-01-01T00:00:00.000Z",
      },
    });

    await userEvent.click(screen.getByRole("button", { name: "Advanced" }));
    await userEvent.click(screen.getByRole("tab", { name: "Tools" }));

    expect(screen.getByText("send_notification (opt-in)")).toBeInTheDocument();
    expect(screen.getByText(/active workspace email, Slack, or Teams transport/i)).toBeInTheDocument();
  });

  it("stores an enabled confirmation-gated notification tool", async () => {
    let savedPayload: Record<string, unknown> | undefined;
    server.use(
      http.get("/v1/harnesses", () => HttpResponse.json({ data: [] })),
      http.put("/v1/agents/agent_notification", async ({ request }) => {
        savedPayload = await request.json() as Record<string, unknown>;
        return HttpResponse.json({});
      }),
    );
    renderDialog({
      editAgent: {
        id: "agent_notification",
        name: "Notifier",
        model: "claude-sonnet-4-6",
        system: "Notify the operations team.",
        version: 1,
        created_at: "2026-01-01T00:00:00.000Z",
      },
    });

    await userEvent.click(screen.getByRole("button", { name: "Advanced" }));
    await userEvent.click(screen.getByRole("tab", { name: "Tools" }));
    await userEvent.click(screen.getByRole("checkbox", { name: "Enable send_notification" }));
    await userEvent.click(screen.getByRole("button", { name: "Save business changes" }));

    expect(savedPayload?.tools).toContainEqual({
      type: "agent_toolset_20260401",
      default_config: { enabled: true, permission_policy: { type: "always_allow" } },
      configs: [{ name: "send_notification", enabled: true, permission_policy: { type: "always_ask" } }],
    });
  });

  it.each([
    { savedOverride: [], policy: "always_allow", enabled: true },
    { savedOverride: [{ name: "declare_artifact", enabled: false }], policy: "disabled", enabled: false },
  ])("publishes artifact declarations ($policy) with a locked DeepAgents toolset default", async ({ savedOverride, policy, enabled }) => {
    let savedPayload: Record<string, unknown> | undefined;
    server.use(
      http.get("/v1/harnesses", () => HttpResponse.json({ data: [{
        id: "deepagents", display_name: "DeepAgents", status: "experimental",
        capabilities: [],
      }] })),
      http.put("/v1/agents/agent_deep", async ({ request }) => {
        savedPayload = await request.json() as Record<string, unknown>;
        return HttpResponse.json({});
      }),
    );
    renderDialog({ editAgent: {
      id: "agent_deep", name: "Dashboard agent", model: "claude-sonnet-4-6",
      system: "Build dashboards.", version: 1, created_at: "2026-01-01T00:00:00.000Z",
      _oma: { harness: "deepagents" },
      tools: [{
        type: "agent_toolset_20260401", default_config: { enabled: false },
        configs: [{ name: "write", enabled: true }, ...savedOverride],
      }],
    } });
    await userEvent.click(screen.getByRole("button", { name: "Advanced" }));
    await userEvent.click(screen.getByRole("tab", { name: /^Tools/ }));
    const artifactPolicy = screen.getByRole("combobox", { name: "declare_artifact policy" });
    expect(artifactPolicy).toBeEnabled();
    expect(artifactPolicy).toHaveValue(policy);
    await userEvent.click(screen.getByRole("button", { name: "Save business changes" }));
    expect(savedPayload?.tools).toContainEqual(expect.objectContaining({
      type: "agent_toolset_20260401",
      default_config: expect.objectContaining({ enabled: false }),
      configs: expect.arrayContaining([
        expect.objectContaining({ name: "declare_artifact", enabled }),
      ]),
    }));
  });

  it("uses the same Ask OMA Business Builder when editing an existing Agent", async () => {
    server.use(http.get("/v1/harnesses", () => HttpResponse.json({ data: [] })));
    renderDialog({
      editAgent: {
        id: "agent_existing",
        name: "Existing monitor",
        model: "claude-sonnet-4-6",
        system: "Monitor daily risk.",
        version: 2,
        created_at: "2026-01-01T00:00:00.000Z",
      },
    });

    expect(screen.getByText("Build with Ask OMA")).toBeInTheDocument();
    expect(screen.getByLabelText("Attach requirement document")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Send" })).toBeInTheDocument();
  });

  it("updates the editable draft and shows a version diff when Ask OMA refines an existing Agent", async () => {
    let requestBody: Record<string, unknown> | undefined;
    server.use(http.post("/v1/ask_oma/builder/conversations", async ({ request }) => {
      requestBody = await request.json() as Record<string, unknown>;
      return builderResponse({
        name: "Business assistant",
        audience: "Business users",
        business_goal: "Help the business team complete the requested work.",
        output_format: "Start with the outcome and next step.",
        rationale: "This creates a reviewable business draft.",
      });
    }));
    server.use(http.get("/v1/harnesses", () => HttpResponse.json({ data: [] })));
    renderDialog({
      editAgent: {
        id: "agent_existing", name: "Existing monitor", model: "claude-sonnet-4-6",
        system: "Monitor daily risk.\n\nResponse format:\nState the risk and owner.", version: 2, created_at: "2026-01-01T00:00:00.000Z",
      },
    });

    expect(screen.getByText(/No configuration changes yet/i)).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText("Ask OMA message"), "Also escalate severe risk to finance.");
    await userEvent.click(screen.getByRole("button", { name: "Send" }));

    expect(await screen.findByDisplayValue("Business assistant")).toBeInTheDocument();
    expect(screen.getByText("Instructions")).toBeInTheDocument();
    expect(requestBody).toMatchObject({
      agent_context: {
        mode: "edit",
        agent_id: "agent_existing",
        current_draft: {
          name: "Existing monitor",
          business_instructions: "Monitor daily risk.",
          output_format: "State the risk and owner.",
        },
      },
    });
  });

  it("does not show mirrored built-in document skills as business knowledge", async () => {
    server.use(http.get("/v1/harnesses", () => HttpResponse.json({ data: [] })));
    renderDialog({
      customSkills: [
        { id: "skill_builtin_xlsx", name: "xlsx", description: "Mirrored built-in spreadsheet skill." },
        { id: "skill_policy", name: "Policy playbook", description: "Approved policy guidance." },
      ],
    });

    await userEvent.click(screen.getByRole("button", { name: /start from scratch/i }));
    await userEvent.click(screen.getByRole("button", { name: "Capabilities" }));

    expect(screen.getByText("Excel (xlsx)")).toBeInTheDocument();
    expect(screen.queryByText("Mirrored built-in spreadsheet skill.")).not.toBeInTheDocument();
    expect(screen.getByText("Policy playbook")).toBeInTheDocument();
  });

  it("generates an Ask OMA draft before progressively revealing editable details", async () => {
    server.use(
      http.get("/v1/harnesses", () => HttpResponse.json({ data: [] })),
      http.post("/v1/ask_oma/builder/conversations", () => builderResponse({
          name: "Customer policy assistant",
          audience: "Customer support team",
          business_goal: "Answer customer policy questions from approved documentation.",
          output_format: "Give a short answer and the next step.",
          rationale: "Uses approved documentation and safely handles uncertainty.",
      })),
    );

    renderDialog();
    await userEvent.click(screen.getByRole("button", { name: /start from scratch/i }));

    await userEvent.type(
      screen.getByLabelText("Ask OMA message"),
      "Answer customer policy questions from approved documentation.",
    );
    expect(screen.getByRole("heading", { name: "Agent configuration draft" })).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText("Uses approved documentation and safely handles uncertainty.")).toBeInTheDocument();

    expect(screen.getByLabelText("Agent name")).toHaveValue("Customer policy assistant");
    expect(
      (screen.getByLabelText("Business instructions") as HTMLTextAreaElement).value,
    ).toContain("Answer customer policy questions");
    expect(screen.getByLabelText("Output format")).toBeInTheDocument();
  });

  it("previews and explicitly adopts a recommended template as an editable Agent draft", async () => {
    let packageInput: unknown;
    server.use(
      http.get("/v1/harnesses", () => HttpResponse.json({ data: [] })),
      http.post("/v1/ask_oma/builder/conversations", () => builderResponse({
        name: "Sales reporting assistant",
        audience: "Finance",
        business_goal: "Analyze an attached spreadsheet and report the results.",
        output_format: "State the result and caveats.",
        rationale: "Describe the reporting task.",
      })),
      http.post("/v1/ask_oma/builder/conversations/sess_builder/turns", () => builderResponse({
        name: "Refreshed reporting assistant",
        audience: "Sales",
        business_goal: "Analyze a spreadsheet and explain quarterly sales.",
        output_format: "Lead with the quarterly totals.",
        rationale: "I have updated the reporting requirements.",
      })),
      http.post("/v1/agent-packages", async ({ request }) => {
        packageInput = await request.json();
        return HttpResponse.json({ id: "pkg_template", revision: 1 });
      }),
      http.post("/v1/agent-packages/pkg_template/validate", () => HttpResponse.json({ valid: true, issues: [] })),
    );

    renderDialog();
    await userEvent.click(screen.getByRole("button", { name: /start from scratch/i }));
    await userEvent.type(screen.getByLabelText("Ask OMA message"), "Analyze an attached spreadsheet.");
    await userEvent.click(screen.getByRole("button", { name: "Send" }));

    const recommendations = await screen.findByRole("region", { name: "Recommended templates" });
    await userEvent.click(within(recommendations).getByRole("button", { name: "Preview Data analyst" }));
    expect(within(recommendations).getByText(/Matches “spreadsheet”/)).toBeInTheDocument();
    expect(within(recommendations).getByText("Included Skills: Excel (xlsx)")).toBeInTheDocument();
    expect(within(recommendations).getByText("Attach a dataset or File resource")).toBeInTheDocument();
    expect(within(recommendations).getByText("Choose a configured Workspace model in Advanced.")).toBeInTheDocument();
    expect(within(recommendations).getByText(/does not validate report quality/i)).toBeInTheDocument();
    expect(screen.getByLabelText("Agent name")).toHaveValue("Sales reporting assistant");
    expect(packageInput).toBeUndefined();

    await userEvent.click(within(recommendations).getByRole("button", { name: "Use this template" }));
    expect(screen.getByLabelText("Agent name")).toHaveValue("Data analyst");
    expect((screen.getByLabelText("Business instructions") as HTMLTextAreaElement).value).toContain("You analyze data.");
    await userEvent.clear(screen.getByLabelText("Agent name"));
    await userEvent.type(screen.getByLabelText("Agent name"), "Quarterly sales analyst");
    await userEvent.clear(screen.getByLabelText("Who it helps"));

    await userEvent.type(screen.getByLabelText("Ask OMA message"), "Focus on quarterly totals.");
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText("I have updated the reporting requirements.")).toBeInTheDocument();
    expect(screen.getByLabelText("Agent name")).toHaveValue("Quarterly sales analyst");
    expect(screen.getByLabelText("Who it helps")).toHaveValue("");
    expect((screen.getByLabelText("Business instructions") as HTMLTextAreaElement).value).toContain("You analyze data.");

    await userEvent.click(screen.getByRole("button", { name: "Finalize Agent draft" }));
    expect(await screen.findByRole("button", { name: "Publish Agent" })).toBeInTheDocument();
    expect(packageInput).toMatchObject({
      agents: [{
        name: "Quarterly sales analyst",
        system: expect.stringContaining("You analyze data."),
        skills: [{ skill_id: "builtin_xlsx", type: "anthropic", version: "1" }],
      }],
    });
  });

  it("continues from an editable draft when no built-in template matches", async () => {
    renderDialog();
    await userEvent.click(screen.getByRole("button", { name: /start from scratch/i }));
    await userEvent.type(screen.getByLabelText("Ask OMA message"), "Write polite reminders for overdue invoices.");
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    const recommendations = await screen.findByRole("region", { name: "Recommended templates" });
    expect(within(recommendations).getByText(/No built-in template matches/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Finalize Agent draft" })).toBeEnabled();
  });

  it("checks a recommended Agent again before opening the normal Session flow", async () => {
    const agent = {
      agent_id: "agent_reporter", version: 3, name: "Work reporter", reason: "Prepares weekly summaries.",
      gaps: ["Confirm the reporting period."], prerequisites: ["Select an eligible Environment."],
      conditions_to_confirm: ["Verify access to the reporting data."],
    };
    let available = false;
    const response = (agent_recommendations: typeof agent[]) => HttpResponse.json({
      session_id: "sess_builder",
      reply: "I can help with weekly reporting.",
      summary: { business_goal: "Summarize work", agent_recommendations },
    });
    server.use(
      http.get("/v1/harnesses", () => HttpResponse.json({ data: [] })),
      http.post("/v1/ask_oma/builder/conversations", () => response([agent])),
      http.get("/v1/ask_oma/builder/conversations/sess_builder", () => response(available ? [agent] : [])),
      http.post("/v1/ask_oma/builder/conversations/sess_builder/turns", () => response([agent])),
    );

    renderDialog();
    await userEvent.click(screen.getByRole("button", { name: /start from scratch/i }));
    await userEvent.type(screen.getByLabelText("Ask OMA message"), "Summarize this week's work.");
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    const recommendations = await screen.findByRole("region", { name: "Recommended Workspace Agents" });
    expect(within(recommendations).getByText("Prepares weekly summaries.")).toBeInTheDocument();
    expect(within(recommendations).getByText("Confirm the reporting period.", { exact: false })).toBeInTheDocument();
    expect(within(recommendations).getByText("Select an eligible Environment.", { exact: false })).toBeInTheDocument();
    expect(within(recommendations).getByText("Verify access to the reporting data.", { exact: false })).toBeInTheDocument();
    await userEvent.click(within(recommendations).getByRole("button", { name: "Try Work reporter" }));
    expect(await screen.findByText("This Agent is no longer available to try.")).toBeInTheDocument();
    expect(screen.getByText(/Continue with the editable draft below/)).toBeInTheDocument();
    expect(screen.getByTestId("location")).toHaveTextContent("/");

    available = true;
    await userEvent.type(screen.getByLabelText("Ask OMA message"), "The weekly report is suitable.");
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    await userEvent.click(await screen.findByRole("button", { name: "Try Work reporter" }));
    await waitFor(() => expect(screen.getByTestId("location")).toHaveTextContent("/sessions?new=1&agent_id=agent_reporter&agent_version=3&trial=1"));
  });

  it("rechecks a version before copying and preserves edited draft text through the next recommendation", async () => {
    const agent = {
      agent_id: "agent_reporter", version: 3, name: "Work reporter", reason: "Prepares weekly summaries.",
      gaps: ["Read PDF expenses."], prerequisites: [], conditions_to_confirm: [],
    };
    let available = true;
    let followUp: unknown;
    let packageInput: unknown;
    server.use(
      http.get("/v1/harnesses", () => HttpResponse.json({ data: [] })),
      http.post("/v1/ask_oma/builder/conversations", () => HttpResponse.json({
        session_id: "sess_builder", reply: "Try a weekly reporter.",
        summary: { agent_name: "Proposed", business_goal: "Report monthly expenses", agent_recommendations: [agent] },
      })),
      http.get("/v1/ask_oma/builder/agents/agent_reporter/versions/3/draft-preview", () => available
        ? HttpResponse.json({
          source: { agent_id: agent.agent_id, version: 3, name: agent.name },
          draft: { name: agent.name, description: "Operations", system: "Summarize weekly work." },
          rebind: [{ kind: "model", count: 1 }, { kind: "mcp_connection", count: 2 }],
        })
        : HttpResponse.json({ error: "Agent version unavailable" }, { status: 404 })),
      http.post("/v1/ask_oma/builder/conversations/sess_builder/turns", async ({ request }) => {
        followUp = await request.json();
        return builderResponse({
          name: "Further proposal", audience: "Finance", business_goal: "Analyze PDF expenses",
          output_format: "Table", rationale: "Review the PDF expenses.",
        }, [], [{ skill_id: "pdf", reason: "Read the expense report." }]);
      }),
      http.post("/v1/agent-packages", async ({ request }) => {
        packageInput = await request.json();
        return HttpResponse.json({ id: "pkg_copy", revision: 1 });
      }),
      http.post("/v1/agent-packages/pkg_copy/validate", () => HttpResponse.json({ valid: true, issues: [] })),
    );

    renderDialog();
    await userEvent.click(screen.getByRole("button", { name: /start from scratch/i }));
    await userEvent.type(screen.getByLabelText("Ask OMA message"), "Summarize monthly expenses.");
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    const previewButton = await screen.findByRole("button", { name: "Preview draft from Work reporter" });
    await userEvent.click(previewButton);
    expect(await screen.findByRole("region", { name: "Agent version draft preview" })).toHaveTextContent("Work reporter v3");
    expect(screen.getByText("MCP connections (2)")).toBeInTheDocument();
    expect(screen.getByLabelText("Agent name")).toHaveValue("Proposed");
    available = false;
    await userEvent.click(screen.getByRole("button", { name: "Use this version" }));
    expect(await screen.findByText(/This Agent version is no longer available as a draft source/)).toBeInTheDocument();
    expect(screen.getByLabelText("Agent name")).toHaveValue("Proposed");

    available = true;
    await userEvent.click(previewButton);
    await userEvent.click(await screen.findByRole("button", { name: "Use this version" }));
    await waitFor(() => expect(screen.getByLabelText("Agent name")).toHaveValue(agent.name));
    expect(screen.getByLabelText("Business instructions")).toHaveValue("Summarize weekly work.");
    await userEvent.clear(screen.getByLabelText("Agent name"));
    await userEvent.type(screen.getByLabelText("Agent name"), "Expense assistant");

    await userEvent.type(screen.getByLabelText("Ask OMA message"), "Which Skills are still needed?");
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    await userEvent.click(await screen.findByRole("button", { name: "Add PDF" }));
    expect(followUp).toMatchObject({ draft_context: { task_gaps: ["Read PDF expenses."] } });
    expect(screen.getByLabelText("Agent name")).toHaveValue("Expense assistant");
    expect(screen.getByLabelText("Business instructions")).toHaveValue("Summarize weekly work.");

    await userEvent.click(screen.getByRole("button", { name: "Finalize Agent draft" }));
    expect(await screen.findByRole("button", { name: "Publish Agent" })).toBeInTheDocument();
    expect(packageInput).toMatchObject({ agents: [expect.objectContaining({
      name: "Expense assistant", system: "Summarize weekly work.",
      skills: [{ type: "anthropic", skill_id: "builtin_pdf", version: "1" }],
    })] });
    expect(packageInput).not.toMatchObject({ agents: [expect.objectContaining({ update_target: expect.anything() })] });
  });

  it("lets the user explicitly add an available Skill recommended by Ask OMA", async () => {
    let packageInput: { agents: Array<{ skills: unknown[] }> } | undefined;
    server.use(
      http.post("/v1/agent-packages", async ({ request }) => {
        packageInput = await request.json() as typeof packageInput;
        return HttpResponse.json({ id: "pkg_pdf", revision: 1 });
      }),
      http.get("/v1/harnesses", () => HttpResponse.json({ data: [] })),
      http.post("/v1/ask_oma/builder/conversations", () => builderResponse({
        name: "Policy assistant", audience: "Support", business_goal: "Answer policy questions.",
        output_format: "Answer with a citation.", rationale: "A PDF skill will help with the policy manuals.",
      }, [], [{ skill_id: "pdf", reason: "Read the supplied policy manuals." }])),
    );

    renderDialog();
    await userEvent.click(screen.getByRole("button", { name: /start from scratch/i }));
    await userEvent.type(screen.getByLabelText("Ask OMA message"), "Answer questions from policy PDFs.");
    await userEvent.click(screen.getByRole("button", { name: "Send" }));

    expect(await screen.findByText("Recommended capabilities")).toBeInTheDocument();
    expect(screen.getByText("PDF")).toBeInTheDocument();
    expect(screen.getByText("Read the supplied policy manuals.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Add PDF" }));
    expect(screen.getByRole("button", { name: "Added PDF" })).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: "Finalize Agent draft" }));
    await waitFor(() => expect(packageInput?.agents[0].skills).toEqual([
      { skill_id: "builtin_pdf", type: "anthropic", version: "1" },
    ]));
  });

  it("recommends registered and built-in systems and adds them only when chosen", async () => {
    server.use(
      http.get("/v1/harnesses", () => HttpResponse.json({ data: [] })),
      http.get("/v1/mcp-registry", () => HttpResponse.json({ data: [{
        id: "mcp_inventory", name: "Inventory", type: "sse", url: "https://internal.example.test/sse",
        description: "Inventory operations", systems: ["ERP"], data: ["Stock levels"],
        visibility: "workspace", owner_type: "user", owner_id: "maker",
      }] })),
      http.post("/v1/ask_oma/builder/conversations", () => builderResponse({
        name: "Stock monitor", audience: "Operations", business_goal: "Monitor stock and prepare Slack alerts.",
        output_format: "Stock summary", rationale: "Use the registered inventory system and Slack.",
      }, [], [], [
        { connection_id: "mcp_inventory", reason: "Read current stock levels." },
        { connection_id: "slack", reason: "Prepare updates for the operations channel." },
        { connection_id: "mcp_unknown", reason: "Unavailable system must be hidden." },
      ])),
    );
    renderDialog();
    await userEvent.click(screen.getByRole("button", { name: /start from scratch/i }));
    await userEvent.type(screen.getByLabelText("Ask OMA message"), "Monitor inventory and prepare Slack updates.");
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    const recommendations = await screen.findByRole("region", { name: "Recommended connected systems" });
    expect(within(recommendations).getByText("Read current stock levels.")).toBeInTheDocument();
    expect(screen.queryByText("Unavailable system must be hidden.")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Remove connected system Inventory" })).not.toBeInTheDocument();
    await userEvent.click(within(recommendations).getByRole("button", { name: "Add Inventory" }));
    expect(within(recommendations).getByRole("button", { name: "Added Inventory" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Remove connected system Inventory" })).toBeInTheDocument();
    await userEvent.click(within(recommendations).getByRole("button", { name: "Add Slack" }));
    expect(within(recommendations).getByRole("button", { name: "Added Slack" })).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: "Remove connected system Inventory" }));
    expect(within(recommendations).getByRole("button", { name: "Add Inventory" })).toBeEnabled();
    await userEvent.click(screen.getByRole("button", { name: "Connections" }));
    const picker = screen.getByRole("dialog", { name: "Choose a system or data source" });
    expect(within(picker).getByRole("button", { name: /Slack/ })).toBeDisabled();
    expect(within(picker).getByRole("button", { name: /Inventory/ })).toBeEnabled();
  });

  it("finalizes a registered Metabase draft with read tools selected by default", async () => {
    const url = "http://localhost:3133/api/metabase-mcp";
    let packageInput: { agents: Array<{ mcp_servers: unknown[] }> } | undefined;
    server.use(
      http.get("/v1/harnesses", () => HttpResponse.json({ data: [] })),
      http.get("/v1/mcp-registry", () => HttpResponse.json({ data: [{
        id: "mcp_metabase", name: "Metabase", type: "http", url,
        description: "Sample analytics", systems: ["Metabase"], data: ["Orders"],
        visibility: "private", owner_type: "user", owner_id: "maker",
      }] })),
      http.post("/v1/ask_oma/builder/conversations", () => builderResponse({
        name: "Analytics assistant", audience: "Analysts", business_goal: "Explore orders.",
        output_format: "Short answer", rationale: "Use the registered Metabase instance.",
      }, [], [], [{ connection_id: "mcp_metabase", reason: "Read sample analytics." }])),
      http.post("/v1/agent-packages", async ({ request }) => {
        packageInput = await request.json() as typeof packageInput;
        return HttpResponse.json({ id: "pkg_metabase", revision: 1 });
      }),
    );

    renderDialog();
    await userEvent.click(screen.getByRole("button", { name: /start from scratch/i }));
    await userEvent.type(screen.getByLabelText("Ask OMA message"), "Explore orders.");
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    await userEvent.click(await screen.findByRole("button", { name: "Add Metabase" }));
    await userEvent.click(screen.getByRole("button", { name: "Finalize Agent draft" }));

    await waitFor(() => expect(packageInput?.agents[0].mcp_servers).toEqual([
      expect.objectContaining({ name: "metabase", type: "http", url, allowed_tools: [
        "browse_collection", "browse_data", "execute_query", "get_content", "get_parameter_values",
        "glossary", "learn", "run_saved_question", "search",
      ] }),
    ]));
  });

  it("lets a user search and choose a discoverable system when Ask OMA has no recommendation", async () => {
    server.use(
      http.get("/v1/harnesses", () => HttpResponse.json({ data: [] })),
      http.get("/v1/mcp-registry", () => HttpResponse.json({ data: [{
        id: "mcp_inventory", name: "Inventory", type: "http", url: "https://internal.example.test/mcp",
        description: "Inventory operations", systems: ["ERP"], data: ["Stock levels"],
        visibility: "workspace", owner_type: "user", owner_id: "maker",
      }] })),
      http.post("/v1/ask_oma/builder/conversations", () => builderResponse({
        name: "Operations assistant", audience: "Operations", business_goal: "Help with operations.",
        output_format: "Short answer", rationale: "Which system and data do you mean? I cannot recommend one yet.",
      })),
    );

    renderDialog();
    await userEvent.click(screen.getByRole("button", { name: /start from scratch/i }));
    await userEvent.type(screen.getByLabelText("Ask OMA message"), "Help with operations.");
    await userEvent.click(screen.getByRole("button", { name: "Send" }));

    expect(await screen.findByText("Which system and data do you mean? I cannot recommend one yet.")).toBeInTheDocument();
    expect(screen.getByText(/You can still browse and search systems yourself/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Browse systems" }));
    const picker = screen.getByRole("dialog", { name: "Choose a system or data source" });
    await userEvent.type(within(picker).getByRole("textbox", { name: "Search systems and data" }), "stock levels");
    await userEvent.click(within(picker).getByRole("button", { name: /Inventory/ }));
    expect(screen.getByRole("button", { name: "Remove connected system Inventory" })).toBeInTheDocument();
    expect((screen.getByLabelText("Business instructions") as HTMLTextAreaElement).value).toContain("Business goal: Help with operations.");
  });

  it("shows the conversation and requirement summary panels before the first Ask OMA turn", async () => {
    server.use(http.get("/v1/harnesses", () => HttpResponse.json({ data: [] })));
    renderDialog();
    await userEvent.click(screen.getByRole("button", { name: /start from scratch/i }));

    expect(screen.getByLabelText("Ask OMA Builder conversation")).toBeInTheDocument();
    expect(screen.getByLabelText("Requirement summary")).toBeInTheDocument();
    expect(screen.getByText(/confirmed requirements will appear here/i)).toBeInTheDocument();
  });

  it("continues the same Ask OMA Builder conversation for a follow-up requirement", async () => {
    let followUp: Record<string, unknown> | undefined;
    server.use(
      http.get("/v1/harnesses", () => HttpResponse.json({ data: [] })),
      http.post("/v1/ask_oma/builder/conversations", () => builderResponse({
        name: "Past-due monitor", audience: "Collections", business_goal: "Monitor past-due risk.",
        output_format: "Risk and next action.", rationale: "What should trigger escalation?",
      })),
      http.post("/v1/ask_oma/builder/conversations/sess_builder/turns", async ({ request }) => {
        followUp = await request.json() as Record<string, unknown>;
        return builderResponse({
          name: "Past-due monitor", audience: "Collections", business_goal: "Monitor past-due risk.",
          output_format: "Risk, owner, and next action.", rationale: "I recorded the 15% escalation threshold.",
        });
      }),
    );

    renderDialog();
    await userEvent.click(screen.getByRole("button", { name: /start from scratch/i }));
    await userEvent.type(screen.getByLabelText("Ask OMA message"), "Build a past-due monitor.");
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    await userEvent.type(screen.getByLabelText("Ask OMA message"), "Escalate at 15%.");
    await userEvent.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => expect(followUp?.message).toBe("Escalate at 15%."));
    expect(screen.getAllByText("I recorded the 15% escalation threshold.")).not.toHaveLength(0);
  });

  it("renders this turn even when the server returns an empty transcript", async () => {
    server.use(
      http.get("/v1/harnesses", () => HttpResponse.json({ data: [] })),
      http.post("/v1/ask_oma/builder/conversations", () => HttpResponse.json({
        session_id: "sess_builder", reply: "Which aging threshold should trigger review?",
        transcript: [],
        summary: { agent_name: "", business_goal: "Monitor overdue balances.", audience: "", inputs: [], outputs: [], constraints: [], confirmed: [], suggestions: [], open_questions: ["Threshold"], source_notes: [] },
      })),
    );

    renderDialog();
    await userEvent.click(screen.getByRole("button", { name: /start from scratch/i }));
    await userEvent.type(screen.getByLabelText("Ask OMA message"), "Monitor overdue balances.");
    await userEvent.click(screen.getByRole("button", { name: "Send" }));

    expect(await within(screen.getByLabelText("Ask OMA Builder conversation")).findByText("Monitor overdue balances.")).toBeInTheDocument();
    expect(within(screen.getByLabelText("Ask OMA Builder conversation")).getByText("Which aging threshold should trigger review?")).toBeInTheDocument();
    expect(within(screen.getByLabelText("Requirement summary")).getByText("Monitor overdue balances.")).toBeInTheDocument();
  });

  it("shows a submitted Builder message and clears the composer while Ask OMA is still working", async () => {
    let requestStarted = false;
    let releaseResponse!: () => void;
    const responseGate = new Promise<void>((resolve) => { releaseResponse = resolve; });
    server.use(
      http.get("/v1/harnesses", () => HttpResponse.json({ data: [] })),
      http.post("/v1/ask_oma/builder/conversations", async () => {
        requestStarted = true;
        await responseGate;
        return builderResponse({
          name: "Past-due monitor", audience: "Collections", business_goal: "Monitor overdue balances.",
          output_format: "State risk and next action.", rationale: "I recorded the requirement.",
        });
      }),
    );

    renderDialog();
    await userEvent.click(screen.getByRole("button", { name: /start from scratch/i }));
    const message = "Monitor overdue balances.";
    await userEvent.type(screen.getByLabelText("Ask OMA message"), message);
    await userEvent.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => expect(requestStarted).toBe(true));
    expect(screen.getByLabelText("Ask OMA message")).toHaveValue("");
    expect(within(screen.getByLabelText("Ask OMA Builder conversation")).getByText(message)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Working…" })).toBeInTheDocument();

    releaseResponse();
    expect(await screen.findByText("I recorded the requirement.")).toBeInTheDocument();
  });

  it("offers an optional requirement-document upload and includes the uploaded File reference in the Ask OMA draft request", async () => {
    let requestBody: Record<string, unknown> | undefined;
    server.use(
      http.get("/v1/harnesses", () => HttpResponse.json({ data: [] })),
      http.post("/v1/files", () => HttpResponse.json({
        id: "file_requirement",
        filename: "pastdue-requirements.md",
        media_type: "text/markdown",
        size_bytes: 128,
      }, { status: 201 })),
      http.post("/v1/ask_oma/builder/conversations", async ({ request }) => {
        requestBody = await request.json() as Record<string, unknown>;
        return builderResponse({
          name: "Past-due assistant", audience: "Collections", business_goal: "Monitor past due risk.",
          output_format: "State risk and next action.", rationale: "Based on the supplied requirement document.",
        });
      }),
    );

    renderDialog();
    await userEvent.click(screen.getByRole("button", { name: /start from scratch/i }));
    await userEvent.type(screen.getByLabelText("Ask OMA message"), "Build a past-due assistant.");
    const upload = screen.getByLabelText("Attach requirement document");
    await userEvent.upload(upload, new File(["# Past-due requirements"], "pastdue-requirements.md", { type: "text/markdown" }));
    expect(await screen.findByText("pastdue-requirements.md")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(requestBody?.file_ids).toEqual(["file_requirement"]));
    expect(screen.getByText("Build with Ask OMA")).toBeInTheDocument();
  });

  it("accepts a JSON execution trajectory as a Builder attachment", async () => {
    let requestBody: Record<string, unknown> | undefined;
    server.use(
      http.get("/v1/harnesses", () => HttpResponse.json({ data: [] })),
      http.post("/v1/files", ({ request }) => {
        expect(request.headers.get("content-type")).toMatch(/^multipart\/form-data; boundary=/);
        return HttpResponse.json({ id: "file_trajectory", filename: "trajectory.json", media_type: "application/json", size_bytes: 256 }, { status: 201 });
      }),
      http.post("/v1/ask_oma/builder/conversations", async ({ request }) => {
        requestBody = await request.json() as Record<string, unknown>;
        return builderResponse({ name: "Trajectory reviewer", audience: "Operators", business_goal: "Analyze session execution trajectories.", output_format: "Summarize issues and evidence.", rationale: "Based on the uploaded trajectory." });
      }),
    );

    renderDialog();
    await userEvent.click(screen.getByRole("button", { name: /start from scratch/i }));
    await userEvent.type(screen.getByLabelText("Ask OMA message"), "Analyze this Agent session trajectory and identify failures.");
    await userEvent.upload(screen.getByLabelText("Attach requirement document"), new File(['{"events":[{"type":"agent.tool_use"}]}'], "trajectory.json", { type: "application/json" }));
    expect(screen.getByText("trajectory.json")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => expect(requestBody?.file_ids).toEqual(["file_trajectory"]));
    expect(await screen.findByText("Analyze session execution trajectories.")).toBeInTheDocument();
  });

  it("shows an attachment-backed draft directly, without creating a Workflow Run", async () => {
    server.use(
      http.get("/v1/harnesses", () => HttpResponse.json({ data: [] })),
      http.post("/v1/files", () => HttpResponse.json({
        id: "file_requirement", filename: "requirements.docx", media_type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", size_bytes: 512,
      }, { status: 201 })),
      http.post("/v1/ask_oma/builder/conversations", () => builderResponse({
          name: "Past-due monitor", audience: "Collections", business_goal: "Monitor overdue balances.",
          output_format: "State risk and next action.",
        rationale: "Drafted from the extracted document.",
      }, ["requirements.docx: Embedded image omitted."])),
    );

    renderDialog();
    await userEvent.click(screen.getByRole("button", { name: /start from scratch/i }));
    await userEvent.type(screen.getByLabelText("Ask OMA message"), "Build a past-due monitor.");
    await userEvent.upload(screen.getByLabelText("Attach requirement document"), new File(["binary"], "requirements.docx", { type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" }));
    await userEvent.click(screen.getByRole("button", { name: "Send" }));

    expect(await screen.findByText("Drafted from the extracted document.")).toBeInTheDocument();
    expect(screen.getByText("Document limitations")).toBeInTheDocument();
    expect(screen.getByText(/Embedded image omitted/i)).toBeInTheDocument();
  });

  it("validates and explicitly publishes a business Agent package without automatically opening Evaluation", async () => {
    let directAgentCreates = 0;
    server.use(
      http.get("/v1/harnesses", () => HttpResponse.json({ data: [] })),
      http.post("/v1/agent-packages", () => HttpResponse.json({ id: "pkg_created" }, { status: 201 })),
      http.post("/v1/agent-packages/pkg_created/validate", () => HttpResponse.json({ valid: true, issues: [] })),
      http.post("/v1/agent-packages/pkg_created/publish", () => HttpResponse.json({
        agents: [{ key: "primary", agent_id: "agent_created", name: "Sales summary assistant", version: 1 }],
      }, { status: 201 })),
      http.post("/v1/agents", () => { directAgentCreates += 1; return HttpResponse.json({ id: "unexpected" }, { status: 201 }); }),
    );

    renderDialog();
    await userEvent.click(screen.getByRole("button", { name: /start from scratch/i }));
    await userEvent.type(screen.getByLabelText("Ask OMA message"), "Summarize weekly sales results.");
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    await userEvent.click(screen.getByRole("button", { name: "Finalize Agent draft" }));
    expect(await screen.findByText("Agent Package draft is ready")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Publish Agent" }));

    expect(await screen.findByText("Agent published")).toBeInTheDocument();
    expect(directAgentCreates).toBe(0);
    expect(screen.queryByRole("combobox", { name: "Ready Environment for restricted test" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "New session" }));
    expect(screen.getByTestId("location")).toHaveTextContent("/sessions?new=1&agent_id=agent_created");
    expect(screen.getByTestId("location")).not.toHaveTextContent("evaluate=1");
  });

  it("reviews a suggested handoff, pins a historical version, and opens the published coordinator trial", async () => {
    const handoff = {
      role: "Check the numbers", trigger: "After preparing the totals", input: "Send only the synthetic totals",
      expected_output: "Verified totals and assumptions", on_failure: "Mark the totals unverified",
    };
    let submitted: unknown;
    server.use(
      http.get("/v1/harnesses", () => HttpResponse.json({ data: [] })),
      http.get("/v1/agents/agent_reviewer", () => HttpResponse.json({ version: 4 })),
      http.get("/v1/agents/agent_reviewer/versions", () => HttpResponse.json({ data: [{ version: 3 }] })),
      http.post("/v1/ask_oma/builder/conversations", () => HttpResponse.json({
        session_id: "sess_composition", reply: "A reviewer can check the totals.",
        summary: {
          agent_name: "Totals Coordinator", business_goal: "Summarize totals",
          agent_recommendations: [{
            agent_id: "agent_reviewer", name: "Totals Reviewer", version: 4,
            reason: "Checks totals", prerequisites: [], gaps: [], conditions_to_confirm: [], handoff,
          }],
        },
      })),
      http.post("/v1/agent-packages", async ({ request }) => {
        submitted = await request.json();
        return HttpResponse.json({ id: "pkg_composition" }, { status: 201 });
      }),
      http.post("/v1/agent-packages/pkg_composition/validate", () => HttpResponse.json({ valid: true, issues: [] })),
      http.post("/v1/agent-packages/pkg_composition/publish", () => HttpResponse.json({
        agents: [{ key: "primary", agent_id: "agent_coordinator", name: "Totals Coordinator", version: 2 }],
      }, { status: 201 })),
    );
    renderDialog();
    await userEvent.click(screen.getByRole("button", { name: /start from scratch/i }));
    await userEvent.type(screen.getByLabelText("Ask OMA message"), "Prepare and independently review totals.");
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    const useHandoff = await screen.findByRole("button", { name: "Use handoff to Totals Reviewer" });
    for (const text of Object.values(handoff)) expect(screen.getByText(text)).toBeInTheDocument();
    await userEvent.click(useHandoff);
    await screen.findByRole("option", { name: "v3" });
    await userEvent.selectOptions(screen.getByLabelText("Callable Agent version"), "3");

    await userEvent.click(screen.getByRole("button", { name: "Finalize Agent draft" }));
    expect(await screen.findByText("Agent Package draft is ready")).toBeInTheDocument();
    expect(submitted).toMatchObject({
      agents: [{ callable_agent_versions: [{ ...handoff, agent_id: "agent_reviewer", version: 3 }] }],
    });
    await userEvent.click(screen.getByRole("button", { name: "Publish Agent" }));
    await userEvent.click(await screen.findByRole("button", { name: "Try composition · v2" }));
    expect(screen.getByTestId("location")).toHaveTextContent("/sessions?new=1&agent_id=agent_coordinator&agent_version=2&trial=composition");
  });

  it.each([false, true])("shows the legacy callable roster and replaces it only with confirmation %s", async (replace) => {
    let submitted: unknown;
    const legacyAgent = {
      id: "agent_legacy_coordinator", name: "Legacy coordinator", model: "model", system: "Coordinate work.",
      version: 4, created_at: "2026-01-01T00:00:00.000Z",
      multiagent: { type: "coordinator" as const, agents: [{ type: "agent" as const, id: "agent_existing_delegate", version: 1 }] },
    };
    server.use(
      http.get("/v1/harnesses", () => HttpResponse.json({ data: [] })),
      http.post("/v1/agent-packages", async ({ request }) => {
        submitted = await request.json();
        return HttpResponse.json({ id: "pkg_legacy_edit" }, { status: 201 });
      }),
      http.post("/v1/agent-packages/pkg_legacy_edit/validate", () => HttpResponse.json({ valid: true, issues: [] })),
    );
    renderDialog({ editAgent: legacyAgent });
    expect(screen.getByText("agent_existing_delegate")).toBeVisible();
    const replaceRoster = screen.getByRole("button", { name: "Replace existing callable Agents" });
    expect(replaceRoster).toBeVisible();
    if (replace) await userEvent.click(replaceRoster);
    await userEvent.click(screen.getByRole("button", { name: "Finalize update draft" }));
    expect(await screen.findByText("Agent Package draft is ready")).toBeInTheDocument();
    const definition = (submitted as { agents: Array<Record<string, unknown>> }).agents[0];
    if (replace) expect(definition).toHaveProperty("callable_agent_versions", []);
    else expect(definition).not.toHaveProperty("callable_agent_versions");
  });

  it("keeps the published update state when the parent refreshes the edited Agent version", async () => {
    const editAgent: AgentRecord = {
      id: "agent_existing", name: "Existing monitor", model: "model", system: "Monitor risk.",
      version: 4, created_at: "2026-01-01T00:00:00.000Z",
    };
    server.use(
      http.get("/v1/harnesses", () => HttpResponse.json({ data: [] })),
      http.post("/v1/agent-packages", () => HttpResponse.json({ id: "pkg_update" }, { status: 201 })),
      http.post("/v1/agent-packages/pkg_update/validate", () => HttpResponse.json({ valid: true, issues: [] })),
      http.post("/v1/agent-packages/pkg_update/publish", () => HttpResponse.json({
        agents: [{ key: "primary", agent_id: "agent_existing", name: "Existing monitor", version: 5 }],
      }, { status: 201 })),
    );

    renderDialog({ editAgent, updatedEditAgent: { ...editAgent, version: 5 } });
    await userEvent.click(screen.getByRole("button", { name: "Finalize update draft" }));
    await userEvent.click(await screen.findByRole("button", { name: "Publish Agent update" }));

    expect(await screen.findByText("Agent published")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Published" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Finalize update draft" })).not.toBeInTheDocument();
  });

  it("keeps capabilities and connected systems behind the compact draft preview", async () => {
    server.use(
      http.get("/v1/harnesses", () => HttpResponse.json({ data: [] })),
    );

    renderDialog();
    await userEvent.click(screen.getByRole("button", { name: /start from scratch/i }));
    expect(screen.getByText("Skills")).toBeInTheDocument();
    expect(screen.getByText("Connected systems")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Capabilities" }));
    expect(screen.getByRole("dialog", { name: "Choose capabilities" })).toBeInTheDocument();
    expect(screen.getByText("Work with documents")).toBeInTheDocument();
  });

  it("keeps the Builder conversation and requirement summary when modes are switched", async () => {
    server.use(
      http.get("/v1/harnesses", () => HttpResponse.json({ data: [] })),
    );

    renderDialog();
    await userEvent.click(screen.getByRole("button", { name: /start from scratch/i }));
    await userEvent.type(screen.getByLabelText("Ask OMA message"), "Analyze a spreadsheet.");
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText("This creates a reviewable business draft.")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Advanced" }));
    await userEvent.click(screen.getByRole("button", { name: "Business" }));

    expect(screen.getByText("Analyze a spreadsheet.")).toBeInTheDocument();
    expect(screen.getByText("This creates a reviewable business draft.")).toBeInTheDocument();
    expect(screen.getByText("Help the business team complete the requested work.")).toBeInTheDocument();
  });

  it("opens business-friendly capabilities without navigating to Advanced", async () => {
    server.use(http.get("/v1/harnesses", () => HttpResponse.json({ data: [] })));
    renderDialog({
      customSkills: [
        { id: "skill_finance", name: "Expense policy", description: "Guidance on reimbursements" },
        { id: "skill_retired", name: "Old expense policy", description: "Guidance on reimbursements", retired: true },
      ],
    });
    await userEvent.click(screen.getByRole("button", { name: /start from scratch/i }));

    await userEvent.click(screen.getByRole("button", { name: "Capabilities" }));

    const capabilities = within(screen.getByRole("dialog", { name: "Choose capabilities" }));
    expect(screen.queryByText("Anthropic Skills")).not.toBeInTheDocument();

    const search = capabilities.getByRole("searchbox", { name: "Search capabilities" });
    await userEvent.type(search, " REIMBURSEMENTS ");
    expect(capabilities.getByRole("button", { name: /Expense policy/ })).toBeInTheDocument();
    expect(capabilities.queryByRole("button", { name: /Old expense policy/i })).not.toBeInTheDocument();
    expect(capabilities.queryByRole("button", { name: /PDF/ })).not.toBeInTheDocument();
    await userEvent.clear(search);
    await userEvent.type(search, "pdf");
    expect(capabilities.getByRole("button", { name: /PDF/ })).toBeInTheDocument();
    expect(capabilities.queryByRole("button", { name: /Expense policy/ })).not.toBeInTheDocument();
    await userEvent.click(capabilities.getByRole("button", { name: "Done" }));
    await userEvent.click(screen.getByRole("button", { name: "Capabilities" }));
    expect(screen.getByRole("searchbox", { name: "Search capabilities" })).toHaveValue("");
  });

  it("lets a business user remove a connected system from the draft", async () => {
    server.use(http.get("/v1/harnesses", () => HttpResponse.json({ data: [] })));
    renderDialog({
      editAgent: {
        id: "agent_connections",
        name: "Collections assistant",
        model: "gpt-5.6-terra",
        system: "Assist collections.",
        version: 1,
        created_at: "2026-01-01T00:00:00.000Z",
        mcp_servers: [{ name: "open_atlas", type: "http", url: "https://example.test/mcp" }],
      },
    });

    expect(screen.getByText("open_atlas")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Remove connected system open_atlas" }));

    expect(screen.queryByText("open_atlas")).not.toBeInTheDocument();
    expect(screen.getAllByText("None")).not.toHaveLength(0);
  });

  it("finds a connection by its data and adds the mapped MCP server once", async () => {
    server.use(http.get("/v1/harnesses", () => HttpResponse.json({ data: [] })));
    renderDialog();
    await userEvent.click(screen.getByRole("button", { name: /start from scratch/i }));
    await userEvent.click(screen.getByRole("button", { name: "Connections" }));

    const picker = screen.getByRole("dialog", { name: "Choose a system or data source" });
    expect(within(picker).getByText(/Your agent can access only what your organization connects/)).toBeInTheDocument();
    await userEvent.type(within(picker).getByRole("textbox", { name: "Search systems and data" }), "Records");
    expect(within(picker).getByRole("button", { name: /Airtable/ })).toBeInTheDocument();
    expect(within(picker).queryByRole("button", { name: /Slack/ })).not.toBeInTheDocument();
    await userEvent.click(within(picker).getByRole("button", { name: /Airtable/ }));

    expect(screen.getByText("airtable")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Connections" }));
    expect(within(screen.getByRole("dialog", { name: "Choose a system or data source" })).getByRole("button", { name: /Airtable/ })).toBeDisabled();
  });

  it("shows registered custom servers and respects their catalog visibility", async () => {
    server.use(
      http.get("/v1/harnesses", () => HttpResponse.json({ data: [] })),
      http.get("/v1/mcp-registry", () => HttpResponse.json({ data: [{
        id: "mcp_inventory", name: "inventory", type: "sse", url: "https://internal.example.test/sse",
        description: "Inventory operations", systems: ["ERP"], data: ["Stock levels"],
        visibility: "workspace", owner_type: "user", owner_id: "maker",
      }] })),
    );
    renderDialog();
    await userEvent.click(screen.getByRole("button", { name: /start from scratch/i }));
    await userEvent.click(screen.getByRole("button", { name: "Connections" }));

    const picker = screen.getByRole("dialog", { name: "Choose a system or data source" });
    expect(await within(picker).findByRole("region", { name: "Registered connections" })).toHaveTextContent("Stock levels");
    await userEvent.click(within(picker).getByRole("button", { name: /inventory/i }));
    expect(screen.getByText("inventory")).toBeInTheDocument();
  });

  it("shows managed Paperless tools without offering custom registration or credential probing", async () => {
    const url = "https://paperless.oma.internal/paperless_connection/mcp";
    server.use(
      http.get("/v1/harnesses", () => HttpResponse.json({ data: [] })),
      http.get("/v1/mcp-registry", () => HttpResponse.json({ data: [{
        id: "mcp_paperless_connection", name: "Paperless: Finance", type: "http", url,
        description: "Search document metadata", systems: ["Paperless"], data: ["Document metadata"],
        visibility: "private", owner_type: "user", owner_id: "maker",
      }] })),
    );
    renderDialog({ editAgent: {
      id: "agent_paperless", name: "Paperless assistant", model: "claude-sonnet-4-6",
      version: 1, created_at: "2026-01-01T00:00:00.000Z",
      mcp_servers: [{ name: "paperless", type: "http", url }],
    } });
    await userEvent.click(screen.getByRole("button", { name: "Advanced" }));
    await userEvent.click(screen.getByRole("tab", { name: /MCP Servers/ }));
    expect(await screen.findByText(/This Paperless connection is managed by OMA/)).toBeInTheDocument();
    expect(screen.getByText("mcp__paperless__search_documents")).toBeInTheDocument();
    expect(screen.getByText("mcp__paperless__get_document_metadata")).toBeInTheDocument();
    expect(screen.queryByRole("checkbox", { name: "Register paperless in OMA" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Find credentials" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Test & List Tools" })).not.toBeInTheDocument();
  });

  it("registers a custom MCP server as workspace shared by default when saving the Agent", async () => {
    const registrations: Array<Record<string, unknown>> = [];
    server.use(
      http.get("/v1/harnesses", () => HttpResponse.json({ data: [] })),
      http.get("/v1/mcp-registry", () => HttpResponse.json({ data: [] })),
      http.post("/v1/mcp-registry", async ({ request }) => {
        registrations.push(await request.json() as Record<string, unknown>);
        return HttpResponse.json({ id: "mcp_inventory" }, { status: 201 });
      }),
      http.put("/v1/agents/agent_custom_mcp", () => HttpResponse.json({})),
    );
    renderDialog({ editAgent: {
      id: "agent_custom_mcp", name: "Operations assistant", model: "claude-sonnet-4-6",
      version: 1, created_at: "2026-01-01T00:00:00.000Z",
      mcp_servers: [{ name: "inventory", type: "http", url: "https://internal.example.test/mcp" }],
    } });
    await userEvent.click(screen.getByRole("button", { name: "Advanced" }));
    await userEvent.click(screen.getByRole("tab", { name: /MCP Servers/ }));
    expect(screen.getByText(/Add this server to the OMA connection directory when you save/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("checkbox", { name: "Register inventory in OMA" }));
    expect(screen.getByRole("combobox", { name: "Visibility for inventory" })).toHaveValue("workspace");
    expect(screen.getByText("Anyone in this workspace.")).toBeInTheDocument();
    expect(screen.getByText(/Tokens and Vault credentials are not included/)).toBeInTheDocument();
    expect(screen.getByText(/Selecting this server does not grant credentials or data access/)).toBeInTheDocument();
    await userEvent.type(screen.getByRole("textbox", { name: "Purpose for inventory" }), "Track warehouse stock");
    await userEvent.type(screen.getByRole("textbox", { name: "Systems for inventory" }), "ERP");
    await userEvent.type(screen.getByRole("textbox", { name: "Data for inventory" }), "Stock levels");
    await userEvent.click(screen.getByRole("button", { name: "Save business changes" }));
    await waitFor(() => expect(registrations).toHaveLength(1));
    expect(registrations[0]).toMatchObject({
      name: "inventory", visibility: "workspace", systems: ["ERP"], data: ["Stock levels"],
    });
  });

  it("clears the final MCP server when saving an edited Agent", async () => {
    let savedAgent: Record<string, unknown> | undefined;
    server.use(
      http.get("/v1/harnesses", () => HttpResponse.json({ data: [] })),
      http.put("/v1/agents/agent_remove_mcp", async ({ request }) => {
        savedAgent = await request.json() as Record<string, unknown>;
        return HttpResponse.json({});
      }),
    );

    renderDialog({ editAgent: {
      id: "agent_remove_mcp", name: "Existing assistant", model: "claude-sonnet-4-6",
      version: 1, created_at: "2026-01-01T00:00:00.000Z",
      mcp_servers: [{ name: "inventory", type: "http", url: "https://internal.example.test/mcp" }],
    } });
    await userEvent.click(screen.getByRole("button", { name: "Advanced" }));
    await userEvent.click(screen.getByRole("tab", { name: /MCP Servers/ }));
    await userEvent.click(screen.getByRole("button", { name: "Remove MCP server inventory" }));
    await userEvent.click(screen.getByRole("button", { name: "Save business changes" }));

    await waitFor(() => expect(savedAgent?.mcp_servers).toEqual([]));
  });

  it("persists disabling the OMA general sub-agent on an edited Agent", async () => {
    let savedAgent: Record<string, unknown> | undefined;
    server.use(
      http.get("/v1/harnesses", () => HttpResponse.json({ data: [] })),
      http.put("/v1/agents/agent_subagent", async ({ request }) => {
        savedAgent = await request.json() as Record<string, unknown>;
        return HttpResponse.json({});
      }),
    );

    renderDialog({ editAgent: {
      id: "agent_subagent", name: "Existing assistant", model: "claude-sonnet-4-6",
      version: 1, created_at: "2026-01-01T00:00:00.000Z",
      enable_general_subagent: true,
    } });
    await userEvent.click(screen.getByRole("button", { name: "Advanced" }));
    await userEvent.click(screen.getByRole("button", { name: "Form" }));
    await userEvent.click(screen.getByRole("tab", { name: /Multi-Agent/ }));
    await userEvent.click(screen.getByRole("checkbox", { name: /Enable OMA general sub-agent/ }));
    await userEvent.click(screen.getByRole("button", { name: "Save business changes" }));

    await waitFor(() => expect(savedAgent?.enable_general_subagent).toBe(false));
  });

  it("marks deleted custom skills unavailable and removes only those stale references on save", async () => {
    const savedPayloads: Array<Record<string, unknown>> = [];
    server.use(
      http.get("/v1/harnesses", () => HttpResponse.json({ data: [] })),
      http.put("/v1/agents/agent_1", async ({ request }) => {
        savedPayloads.push(await request.json() as Record<string, unknown>);
        return HttpResponse.json({});
      }),
    );

    renderDialog({
      editAgent: {
        id: "agent_1",
        name: "Policy assistant",
        model: "claude-sonnet-4-6",
        system: "Answer policy questions.",
        version: 1,
        created_at: "2026-01-01T00:00:00.000Z",
        skills: [{ type: "custom", skill_id: "skill_deleted", version: "latest" }],
      },
      customSkills: [
        { id: "skill_replacement", name: "Policy playbook", description: "Current policy guidance", latest_version: "3" },
      ],
    });

    expect(screen.getByText("Unavailable skill · skill_deleted")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Capabilities" }));
    await userEvent.click(screen.getByRole("button", { name: /Policy playbook/i }));
    await userEvent.click(screen.getByRole("button", { name: "Done" }));
    await userEvent.click(screen.getByRole("button", { name: "Advanced" }));
    await userEvent.click(screen.getByRole("button", { name: "Save business changes" }));

    expect(savedPayloads).toHaveLength(1);
    expect(savedPayloads[0].skills).toEqual([
      { type: "custom", skill_id: "skill_replacement", version: "3" },
    ]);
  });

  it("clears the skill list when an edited Agent only has unavailable custom skills", async () => {
    let savedPayload: Record<string, unknown> | undefined;
    server.use(
      http.get("/v1/harnesses", () => HttpResponse.json({ data: [] })),
      http.put("/v1/agents/agent_2", async ({ request }) => {
        savedPayload = await request.json() as Record<string, unknown>;
        return HttpResponse.json({});
      }),
    );

    renderDialog({
      editAgent: {
        id: "agent_2",
        name: "Legacy assistant",
        model: "claude-sonnet-4-6",
        system: "Help with legacy policies.",
        version: 1,
        created_at: "2026-01-01T00:00:00.000Z",
        skills: [{ type: "custom", skill_id: "skill_deleted", version: "latest" }],
      },
    });

    await userEvent.click(screen.getByRole("button", { name: "Advanced" }));
    await userEvent.click(screen.getByRole("button", { name: "Save business changes" }));

    await waitFor(() => expect(savedPayload?.skills).toEqual([]));
  });

  it("sends an empty skill list when the last selected Skill is unchecked in Advanced", async () => {
    let savedPayload: Record<string, unknown> | undefined;
    server.use(
      http.get("/v1/harnesses", () => HttpResponse.json({ data: [] })),
      http.put("/v1/agents/agent_skill", async ({ request }) => {
        savedPayload = await request.json() as Record<string, unknown>;
        return HttpResponse.json({});
      }),
    );

    renderDialog({ editAgent: {
      id: "agent_skill", name: "Document assistant", model: "claude-sonnet-4-6",
      system: "Read documents.", version: 1, created_at: "2026-01-01T00:00:00.000Z",
      skills: [{ type: "anthropic", skill_id: "pdf" }],
    } });

    await userEvent.click(screen.getByRole("button", { name: "Advanced" }));
    await userEvent.click(screen.getByRole("tab", { name: /Skills/ }));
    const pdfSkill = screen.getByRole("button", { name: /PDF/ });
    expect(pdfSkill).toHaveClass("border-brand");
    await userEvent.click(pdfSkill);
    expect(pdfSkill).not.toHaveClass("border-brand");
    await userEvent.click(screen.getByRole("button", { name: "Save business changes" }));

    await waitFor(() => expect(savedPayload).toBeDefined());
    expect(savedPayload?.skills).toEqual([]);
  });

  it("shows a legacy prompt skill as selected in the custom Skill picker", async () => {
    let savedPayload: Record<string, unknown> | undefined;
    server.use(
      http.get("/v1/harnesses", () => HttpResponse.json({ data: [] })),
      http.put("/v1/agents/agent_builder_skill", async ({ request }) => {
        savedPayload = await request.json() as Record<string, unknown>;
        return HttpResponse.json({});
      }),
    );
    renderDialog({
      editAgent: {
        id: "agent_builder_skill",
        name: "Builder-created agent",
        model: "claude-sonnet-4-6",
        system: "Use the playbook.",
        version: 1,
        created_at: "2026-01-01T00:00:00.000Z",
        skills: [{ type: "prompt", skill_id: "skill_builder_playbook", version: "3" }],
      },
      customSkills: [
        { id: "skill_builder_playbook", name: "Builder playbook", description: "Published through Builder MCP", retired: true },
      ],
    });

    await userEvent.click(screen.getByRole("button", { name: "Advanced" }));
    await userEvent.click(screen.getByRole("tab", { name: /Skills/ }));

    expect(screen.getByRole("button", { name: /Builder playbook.*Retired/ })).toHaveClass("border-brand");
    const search = screen.getByRole("searchbox", { name: "Search skills" });
    await userEvent.type(search, "skill_builder_playbook");
    expect(screen.getByRole("button", { name: /Builder playbook/ })).toHaveClass("border-brand");
    await userEvent.clear(search);
    await userEvent.type(search, "no match");
    expect(screen.getByText("No matching skills.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Builder playbook/ })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Save business changes" }));
    await waitFor(() => expect(savedPayload?.skills).toEqual([
      { type: "prompt", skill_id: "skill_builder_playbook", version: "3" },
    ]));
  });

  it("saves a changed custom Skill version from the Advanced editor", async () => {
    let savedPayload: Record<string, unknown> | undefined;
    server.use(
      http.get("/v1/harnesses", () => HttpResponse.json({ data: [] })),
      http.get("/v1/skills/skill_playbook", () => HttpResponse.json({ latest_version: "v2" })),
      http.get("/v1/skills/skill_playbook/versions", () => HttpResponse.json({ data: [{ version: "v1" }, { version: "v2" }] })),
      http.put("/v1/agents/agent_playbook", async ({ request }) => {
        savedPayload = await request.json() as Record<string, unknown>;
        return HttpResponse.json({});
      }),
    );
    renderDialog({
      editAgent: {
        id: "agent_playbook", name: "Playbook agent", model: "claude-sonnet-4-6",
        system: "Use the playbook.", version: 1, created_at: "2026-01-01T00:00:00.000Z",
        skills: [{ type: "custom", skill_id: "skill_playbook", version: "v1" }],
      },
      customSkills: [{ id: "skill_playbook", name: "Playbook", description: "Internal guidance", latest_version: "v2" }],
    });
    await userEvent.click(screen.getByRole("button", { name: "Advanced" }));
    await userEvent.click(screen.getByRole("tab", { name: /Skills/ }));
    await userEvent.selectOptions(await screen.findByRole("combobox", { name: "Version for skill_playbook" }), "v2");
    await userEvent.click(screen.getByRole("button", { name: "Save business changes" }));
    await waitFor(() => expect(savedPayload?.skills).toEqual([
      { type: "custom", skill_id: "skill_playbook", version: "v2" },
    ]));
  });

  it("saves a custom Skill version when the Agent also has an unversioned built-in Skill", async () => {
    let savedPayload: Record<string, unknown> | undefined;
    server.use(
      http.get("/v1/harnesses", () => HttpResponse.json({ data: [] })),
      http.get("/v1/skills/skill_playbook", () => HttpResponse.json({ latest_version: "v2" })),
      http.get("/v1/skills/skill_playbook/versions", () => HttpResponse.json({ data: [{ version: "v1" }, { version: "v2" }] })),
      http.put("/v1/agents/agent_mixed", async ({ request }) => {
        savedPayload = await request.json() as Record<string, unknown>;
        return HttpResponse.json({});
      }),
    );
    renderDialog({
      editAgent: {
        id: "agent_mixed", name: "Document playbook", model: "claude-sonnet-4-6",
        system: "Read documents.", version: 1, created_at: "2026-01-01T00:00:00.000Z",
        skills: [
          { type: "anthropic", skill_id: "pdf" },
          { type: "custom", skill_id: "skill_playbook", version: "v1" },
        ],
      },
      customSkills: [{ id: "skill_playbook", name: "Playbook", description: "Internal guidance", latest_version: "v2" }],
    });
    await userEvent.click(screen.getByRole("button", { name: "Advanced" }));
    await userEvent.click(screen.getByRole("tab", { name: /Skills/ }));
    await userEvent.selectOptions(await screen.findByRole("combobox", { name: "Version for skill_playbook" }), "v2");
    await userEvent.click(screen.getByRole("button", { name: "Save business changes" }));
    await waitFor(() => expect(savedPayload?.skills).toEqual([
      { type: "anthropic", skill_id: "builtin_pdf", version: "1" },
      { type: "custom", skill_id: "skill_playbook", version: "v2" },
    ]));
  });

  it("shows a save-blocking version error beside the action while the Skills tab is open", async () => {
    server.use(http.get("/v1/harnesses", () => HttpResponse.json({ data: [] })));
    renderDialog({
      editAgent: {
        id: "agent_legacy", name: "Legacy agent", model: "claude-sonnet-4-6",
        version: 1, created_at: "2026-01-01T00:00:00.000Z",
        skills: [{ type: "custom", skill_id: "skill_legacy" }],
      },
      customSkills: [{ id: "skill_legacy", name: "Legacy playbook", description: "Old guidance", latest_version: "3" }],
    });
    await userEvent.click(screen.getByRole("button", { name: "Advanced" }));
    await userEvent.click(screen.getByRole("tab", { name: /Skills/ }));
    await userEvent.click(screen.getByRole("button", { name: "Save business changes" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Choose a concrete version for each Skill before publishing.");
  });

  it("blocks saving another operator's agent in enforce mode", async () => {
    server.use(
      http.get("/v1/harnesses", () => HttpResponse.json({ data: [] })),
      http.get("/v1/oma/access/self", () => HttpResponse.json({ mode: "enforce", role: "operator", principal: { type: "user", id: "maker" } })),
    );
    renderDialog({ editAgent: { id: "a1", name: "Shared agent", model: "model", version: 1, created_at: "2026-01-01",
      owner: { type: "user", id: "another-maker" }, visibility: "workspace" } });
    expect(await screen.findByRole("button", { name: "Finalize update draft" })).toBeDisabled();
  });

  it("offers private by default and workspace sharing before enforcement", async () => {
    server.use(
      http.get("/v1/harnesses", () => HttpResponse.json({ data: [] })),
      http.get("/v1/oma/access/self", () => HttpResponse.json({ mode: "legacy", role: "operator", principal: { type: "user", id: "maker" } })),
    );
    renderDialog();
    await userEvent.click(screen.getByRole("button", { name: /start from scratch/i }));
    const visibility = await screen.findByRole("combobox", { name: "New agent visibility" });
    expect(visibility).toHaveValue("private");
    expect(screen.getByText(/Workspace admins can change sharing later/)).toBeInTheDocument();
    await userEvent.selectOptions(visibility, "workspace");
    expect(visibility).toHaveValue("workspace");
  });
});
