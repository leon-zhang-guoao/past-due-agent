import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { useState } from "react";
import { MemoryRouter, Outlet, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { server } from "../mocks/server";
import { SkillsList } from "./SkillsList";

function PageShell() {
  const [pageHeaderSlot, setPageHeaderSlot] = useState<HTMLDivElement | null>(null);
  return <><div ref={setPageHeaderSlot} /><Outlet context={{ pageHeaderSlot }} /></>;
}

describe("Skills catalog tags", () => {
  const scrollIntoView = HTMLElement.prototype.scrollIntoView;
  beforeEach(() => {
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    HTMLElement.prototype.scrollIntoView = vi.fn();
  });
  afterEach(() => {
    HTMLElement.prototype.scrollIntoView = scrollIntoView;
    vi.unstubAllGlobals();
  });

  it("opens visible references from detail and a blocked deletion, and supports retirement", async () => {
    const owner = { type: "user", id: "member" };
    const skill = {
      id: "skill-reports", name: "reports", display_title: "Report builder", source: "custom",
      owner, visibility: "private", created_at: "2026-01-01T00:00:00Z", latest_version: "2",
    };
    let retired = false;
    let referencesVisible = true;
    vi.spyOn(window, "confirm").mockReturnValue(true);
    server.use(
      http.get("/v1/oma/access/self", () => HttpResponse.json({ mode: "enforce", role: "member", principal: owner })),
      http.get("/v1/skills", () => HttpResponse.json({ data: [{ ...skill, retired }] })),
      http.get("/v1/skills/skill-reports/versions", () => HttpResponse.json({ data: [] })),
      http.get("/v1/skills/skill-reports/versions/2", () => HttpResponse.json({ version: "2", files: [] })),
      http.get("/v1/skills/skill-reports/references", () => HttpResponse.json({
        data: referencesVisible ? [
          { kind: "agent", id: "agent_1", name: "Reporting Agent", agent_version: 3, skill_version: "2", current: false, archived: false },
          { kind: "session", id: "session_1", name: "Monthly report", agent_version: 3, skill_version: "2", status: "idle", archived: true },
        ] : [],
        next_offset: null,
      })),
      http.put("/v1/skills/skill-reports/retirement", async ({ request }) => {
        ({ retired } = await request.json() as { retired: boolean });
        return HttpResponse.json({ retired });
      }),
      http.delete("/v1/skills/skill-reports", () => HttpResponse.json({
        code: "skill_retained", error: "Skill is retained for pinned Agent or Session configurations",
      }, { status: 409 })),
    );
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter initialEntries={["/skills"]}>
          <Routes>
            <Route element={<PageShell />}><Route path="/skills" element={<SkillsList />} /></Route>
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const user = userEvent.setup();
    await user.click(await screen.findByText("Report builder"));
    await user.click(screen.getByRole("button", { name: "View references" }));
    const dialog = within(screen.getByRole("dialog", { name: "References to Report builder" }));
    expect(await dialog.findByRole("link", { name: "Reporting Agent" }))
      .toHaveAttribute("href", "/agents/agent_1?skill_reference_version=3");
    expect(dialog.getByRole("link", { name: "Monthly report" })).toHaveAttribute("href", "/sessions/session_1");
    expect(dialog.getByText(/Historical version/)).toBeInTheDocument();
    await user.keyboard("{Escape}");

    await user.click(screen.getByRole("button", { name: "Retire skill" }));
    expect(await screen.findByRole("button", { name: "Restore skill" })).toBeInTheDocument();
    expect(retired).toBe(true);
    await user.click(screen.getByRole("button", { name: "Restore skill" }));
    await screen.findByRole("button", { name: "Retire skill" });
    expect(retired).toBe(false);
    await user.keyboard("{Escape}");

    referencesVisible = false;
    await user.click(screen.getByRole("button", { name: "Actions for Report builder" }));
    await user.click(screen.getByRole("menuitem", { name: "Delete" }));
    expect(await screen.findByText(/No references are visible/)).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Reporting Agent" })).not.toBeInTheDocument();
    vi.mocked(window.confirm).mockRestore();
  });

  it("edits tags and combines tag, source and search filters", async () => {
    const owner = { type: "user", id: "member" };
    const common = { owner, visibility: "private", created_at: "2026-01-01T00:00:00Z", latest_version: "1" };
    let tags: string[] = [];
    server.use(
      http.get("/v1/oma/access/self", () => HttpResponse.json({ mode: "enforce", role: "member", principal: owner })),
      http.get("/v1/skills", ({ request }) => {
        const source = new URL(request.url).searchParams.get("source");
        const data = [
          { ...common, id: "skill-reports", name: "reports", display_title: "Report builder", source: "custom", tags },
          { ...common, id: "skill-legacy", name: "legacy", display_title: "Legacy notes", source: "custom" },
          { ...common, id: "builtin_xlsx", name: "xlsx", display_title: "Excel processing", source: "anthropic", tags: ["Analysis"] },
        ];
        return HttpResponse.json({ data: source ? data.filter((skill) => skill.source === source) : data });
      }),
      http.get("/v1/skills/skill-reports/versions", () => HttpResponse.json({ data: [] })),
      http.get("/v1/skills/skill-reports/versions/1", () => HttpResponse.json({ version: "1", files: [] })),
      http.patch("/v1/skills/skill-reports/tags", async ({ request }) => {
        ({ tags } = await request.json() as { tags: string[] });
        return HttpResponse.json({ tags });
      }),
    );
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter initialEntries={["/skills"]}>
          <Routes>
            <Route element={<PageShell />}><Route path="/skills" element={<SkillsList />} /></Route>
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const user = userEvent.setup();
    await user.click(await screen.findByText("Report builder"));
    await user.click(await screen.findByRole("button", { name: "Edit tags" }));
    await user.click(screen.getByRole("button", { name: "+ Engineering" }));
    await user.type(screen.getByRole("combobox", { name: "Tag name" }), "Reporting");
    await user.click(screen.getByRole("button", { name: "Save tags" }));
    await waitFor(() => expect(tags).toEqual(["Engineering", "Reporting"]));
    await screen.findByRole("button", { name: "Edit tags" });
    await user.keyboard("{Escape}");
    expect(await screen.findByText("Reporting")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Tags" }));
    await user.click(screen.getByRole("option", { name: "Engineering" }));
    expect(screen.queryByText("Excel processing")).not.toBeInTheDocument();
    expect(screen.queryByText("Legacy notes")).not.toBeInTheDocument();
    await user.click(screen.getByRole("option", { name: "Analysis" }));
    await user.keyboard("{Escape}");
    expect(screen.getByText("Report builder")).toBeInTheDocument();
    expect(screen.getByText("Excel processing")).toBeInTheDocument();

    await user.click(screen.getByText("Source", { selector: "button[aria-haspopup='dialog'] > span" }));
    await user.click(screen.getByRole("option", { name: "Custom" }));
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByText("Excel processing")).not.toBeInTheDocument());
    expect(screen.getByText("Report builder")).toBeInTheDocument();
    await user.type(screen.getByRole("searchbox"), "legacy");
    expect(screen.getByText("No matching skills")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Clear Tags filter" }));
    expect(screen.getByText("Legacy notes")).toBeInTheDocument();
    await user.clear(screen.getByRole("searchbox"));
    await user.click(screen.getByRole("button", { name: "Tags" }));
    await user.click(screen.getByRole("option", { name: "Untagged" }));
    expect(screen.getByText("Legacy notes")).toBeInTheDocument();
    expect(screen.queryByText("Report builder")).not.toBeInTheDocument();
  });
});
