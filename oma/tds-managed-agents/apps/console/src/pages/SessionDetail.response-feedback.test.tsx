import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, expect, it, vi } from "vitest";
import type { SessionResponseFeedback } from "@open-managed-agents/api-types";
import { server } from "../mocks/server";
import { SessionDetail } from "./SessionDetail";

afterEach(() => vi.unstubAllGlobals());

it.each([false, true])("submits and reloads feedback on the Session detail (read_only=%s)", async (readOnly) => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  const root = "/v1/sessions/sess_feedback";
  const ts = new Date().toISOString();
  const events = [
    { seq: 1, ts, data: { type: "agent.message", content: [{ type: "text", text: "While waiting" }] } },
    { seq: 2, ts, data: { type: "session.status_idle", stop_reason: { type: "requires_action" } } },
    { seq: 3, ts, data: { type: "agent.message", content: [{ type: "text", text: "Completed report" }] } },
    { seq: 4, ts, data: { type: "session.status_idle", stop_reason: { type: "end_turn" } } },
  ];
  let feedback: SessionResponseFeedback | null = null;
  server.use(
    http.get("/v1/oma/access/self", () => HttpResponse.json({ role: "member", principal: { type: "user", id: "reader" } })),
    ...["/v1/files", "/v1/harnesses", "/v1/paperless-connections/available",
      ...["branches", "resources", "file-quota", "outputs", "pending", "threads", "trajectory"].map((path) => root + "/" + path),
    ].map((path) => http.get(path, () => HttpResponse.json({ data: [] }))),
    http.get(root, () => HttpResponse.json({ title: "Feedback test", read_only: readOnly })),
    http.get(root + "/events", () => HttpResponse.json({ data: events })),
    http.get(root + "/events/stream", () => new HttpResponse("", { headers: { "Content-Type": "text/event-stream" } })),
    http.get(root + "/response-feedback", () => HttpResponse.json({ responses: [{ response_seq: 3, feedback }] })),
    http.put(root + "/response-feedback/3", async ({ request }) => {
      const input = await request.json() as Pick<SessionResponseFeedback, "rating"> & { reason?: string };
      feedback = {
        session_id: "sess_feedback",
        response_seq: 3,
        agent_id: "agent_fixture",
        agent_version: 2,
        author: { type: "user", id: "reader" },
        rating: input.rating,
        reason: input.reason ?? feedback?.reason ?? null,
        created_at: ts,
        updated_at: ts,
      };
      return HttpResponse.json(feedback);
    }),
  );
  const renderSession = () => render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={["/sessions/sess_feedback"]}>
        <Routes><Route path="/sessions/:id" element={<SessionDetail />} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  const user = userEvent.setup();
  const page = renderSession();
  const actions = await screen.findByRole("group", { name: "Response feedback" });
  expect(screen.getAllByRole("group", { name: "Response feedback" })).toHaveLength(1);
  await user.click(within(actions).getByRole("button", { name: "Unhelpful response" }));
  await within(actions).findByRole("button", { name: "Unhelpful response", pressed: true });
  await user.click(within(actions).getByRole("button", { name: "Add feedback reason" }));
  await user.type(screen.getByRole("textbox", { name: "Feedback reason" }), "Missing the totals");
  await user.click(screen.getByRole("button", { name: "Save reason" }));
  await within(actions).findByRole("button", { name: "Edit feedback reason" });

  page.unmount();
  renderSession();
  const reloaded = await screen.findByRole("group", { name: "Response feedback" });
  expect(within(reloaded).getByRole("button", { name: "Unhelpful response", pressed: true })).toBeVisible();
  await user.click(within(reloaded).getByRole("button", { name: "Edit feedback reason" }));
  expect(screen.getByRole("textbox", { name: "Feedback reason" })).toHaveValue("Missing the totals");
});
