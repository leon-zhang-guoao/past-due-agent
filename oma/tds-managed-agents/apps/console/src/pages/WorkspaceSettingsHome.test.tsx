import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";
import { server } from "../mocks/server";
import { WorkspaceSettingsHome } from "./WorkspaceSettingsHome";

function renderPage() {
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter><WorkspaceSettingsHome /></MemoryRouter>
  </QueryClientProvider>);
}

describe("Workspace Settings home", () => {
  it("shows workspace readiness and runs preflight from settings", async () => {
    let preflightRuns = 0;
    server.use(
      http.get("/v1/oma/workspace/readiness", () => HttpResponse.json({
        status: "ready",
        checks: {
          model: { status: "ready", model_id: "test-model" },
          environment: { status: "ready", name: "Sandbox", source: "workspace" },
          execution: { status: "ready", requires_worker: false, online_workers: 0, compatible_workers: 0 },
          api_access: { status: "ready", required: false },
          preflight: { status: "not_run" },
        },
        blockers: [],
      })),
      http.post("/v1/oma/workspace/preflight", () => {
        preflightRuns += 1;
        return HttpResponse.json({ status: "passed", checks: { model: { status: "passed", detail: "Model reachable" }, sandbox: { status: "passed", detail: "Sandbox ready" } } });
      }),
    );
    renderPage();
    expect(await screen.findByRole("heading", { name: "Workspace readiness" })).toBeInTheDocument();
    expect(screen.getByText("test-model")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Run preflight" }));
    expect(await screen.findByText(/Preflight passed/)).toBeInTheDocument();
    expect(preflightRuns).toBe(1);
  });
});
