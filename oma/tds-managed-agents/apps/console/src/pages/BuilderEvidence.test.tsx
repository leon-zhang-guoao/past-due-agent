import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { MemoryRouter, Route, Routes } from "react-router";
import { expect, it } from "vitest";
import type { BuilderEvidenceDiscussion, BuilderEvidencePreview, BuilderImprovement, BuilderImprovementRetest } from "@open-managed-agents/api-types";
import { server } from "../mocks/server";
import { BuilderEvidenceDetail, BuilderEvidenceSubmission } from "./BuilderEvidence";

const endpoint = "/v1/oma/ask_oma/builder/evidence";
const preview: BuilderEvidencePreview = {
  session_id: "sess_release", response_seq: 21, agent_id: "agent_release", agent_version: 2, environment_id: "env_test",
  response: { status: "available", text: "Six releases are ready.", truncated: true },
  trajectory: [{ seq: 18, type: "agent.tool_use", text: "inspect_releases", truncated: false }],
  artifacts: [{ id: "artifact-" + "1".repeat(64), status: "available", filename: "releases.csv", size_bytes: 56 }],
  feedback: { rating: "unhelpful", reason: "The report omits totals." },
  limitations: ["An earlier trajectory excerpt was omitted."],
};
const discussion: BuilderEvidenceDiscussion = {
  id: "discussion-1", agent_id: preview.agent_id, reason: "Check the totals", created_at: "2026-10-20T10:00:00Z",
  claimed_by: null, can_claim: false, can_discuss: true, unavailable_reason: null,
  evidence: { ...preview, artifacts: [], feedback: null },
};

function openPage(path: string) {
  render(<MemoryRouter initialEntries={[path]}>
    <Routes>
      <Route path="/agents/evidence/new" element={<BuilderEvidenceSubmission />} />
      <Route path="/agents/evidence/:discussionId" element={<BuilderEvidenceDetail />} />
    </Routes>
  </MemoryRouter>);
}

it("previews evidence, submits only the chosen references, and opens a Builder discussion", async () => {
  server.use(
    http.post(endpoint + "/preview", async ({ request }) => {
      expect(await request.json()).toEqual({ session_id: "sess_release", response_seq: 21 });
      return HttpResponse.json(preview);
    }),
    http.post(endpoint + "/discussions", async ({ request }) => {
      expect(await request.json()).toEqual({
        session_id: "sess_release", response_seq: 21, reason: "Check the totals",
        include_response: true, trace_seqs: [18], artifact_ids: [], include_feedback: false,
      });
      return HttpResponse.json(discussion, { status: 201 });
    }),
    http.get(endpoint + "/discussions/discussion-1", () => HttpResponse.json(discussion)),
    http.post(endpoint + "/discussions/discussion-1/turns", async ({ request }) => {
      expect(await request.json()).toEqual({ message: "Check the totals" });
      return HttpResponse.json({ reply: "The selected reply does not provide a total.", limitations: [] });
    }),
  );
  const user = userEvent.setup();
  openPage("/agents/evidence/new?session_id=sess_release&response_seq=21");
  expect(await screen.findByText("Excerpt truncated.")).toBeVisible();
  expect(screen.getByRole("checkbox", { name: "Include my feedback" })).not.toBeChecked();
  await user.click(screen.getByText("Include execution logs (optional)"));
  await user.click(screen.getByRole("checkbox", { name: "Include execution logs for this reply" }));
  await user.type(screen.getByRole("textbox", { name: "What should Builder look into?" }), "Check the totals");
  await user.click(screen.getByRole("button", { name: "Submit and open discussion" }));
  expect(await screen.findByRole("heading", { name: "Builder evidence discussion" })).toBeVisible();
  expect(await screen.findByText("Awaiting maintainer review.")).toBeVisible();
  expect(screen.queryByText("releases.csv")).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Ask Builder" }));
  expect(await screen.findByText("The selected reply does not provide a total.")).toBeVisible();
});

it("lets a maintainer take over, then hides processing if access changes", async () => {
  let revoked = false;
  const path = endpoint + "/discussions/discussion-1";
  server.use(
    http.get(path, () => HttpResponse.json(revoked
      ? { ...discussion, evidence: null, can_claim: false, can_discuss: false, unavailable_reason: "Source access changed." }
      : { ...discussion, can_claim: true, can_discuss: false })),
    http.put(path + "/claim", () => HttpResponse.json({
      ...discussion, claimed_by: { type: "user", id: "maintainer" },
    })),
    http.get(path + "/improvement", () => HttpResponse.json({ error: "For maintainers only" }, { status: 404 })),
    http.post(path + "/turns", () => {
      revoked = true;
      return HttpResponse.json({ error: "Builder discussion is unavailable for processing" }, { status: 404 });
    }),
  );
  const user = userEvent.setup();
  openPage("/agents/evidence/discussion-1");
  await user.click(await screen.findByRole("button", { name: "Take over discussion" }));
  expect(await screen.findByText("A maintainer has taken over.")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Ask Builder" }));
  expect(await screen.findByText("Source access changed.")).toBeVisible();
  expect(screen.queryByText("Six releases are ready.")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Ask Builder" })).not.toBeInTheDocument();
});

it("compares the historical Agent and requires explicit review before publishing candidate instructions", async () => {
  const path = endpoint + "/discussions/discussion-1";
  const improvement = path + "/improvement";
  const draft = {
    attribution: "Reply #21 is missing totals.",
    evidence_gaps: "The total was not recorded.",
    system: "Report verified totals.",
    retest_prompt: "Summarize 3 releases in June and 4 in July.",
    retest_criteria: "Report a total of 7.",
    requires_runtime: false,
  };
  const record: BuilderImprovement = {
    source: { session_id: preview.session_id, response_seq: preview.response_seq },
    agent_id: "agent_release", original_version: 2, original_system: "Summarize releases.",
    active_version: 3, active_system: "Summarize weekly releases.",
    changed_fields: ["system"], limitations: ["The trial covers one text turn."],
    proposal: null, proposal_evidence_changed: false,
  };
  const result: BuilderImprovementRetest = {
    id: "result-1", status: "review_required", reply: "There are 7 releases.", detail: null, created_at: discussion.created_at,
  };
  server.use(
    http.get(path, () => HttpResponse.json({ ...discussion, claimed_by: { type: "user", id: "maintainer" } })),
    http.get(improvement, () => HttpResponse.json(record)),
    http.post(improvement + "/suggest", async ({ request }) => {
      expect(await request.json()).toEqual({ target_version: 2, expected_active_version: 3 });
      return HttpResponse.json(draft);
    }),
    http.post(improvement, async ({ request }) => {
      expect(await request.json()).toEqual({ ...draft, target_version: 2, expected_active_version: 3 });
      record.proposal = {
        ...draft, target_version: 2, expected_active_version: 3, id: "candidate-1",
        status: "pending", accepted_retest_id: null, published_version: null, retests: [], created_at: discussion.created_at,
      };
      return HttpResponse.json(record, { status: 201 });
    }),
    http.post(improvement + "/candidate-1/retests", () => {
      record.proposal!.retests = [result];
      return HttpResponse.json(result, { status: 201 });
    }),
    http.post(improvement + "/candidate-1/decision", async ({ request }) => {
      expect(await request.json()).toEqual({ decision: "publish", confirmed: true, retest_id: result.id });
      record.active_version = 4;
      record.proposal = { ...record.proposal!, status: "published", published_version: 4, accepted_retest_id: result.id };
      return HttpResponse.json(record);
    }),
  );

  const user = userEvent.setup();
  openPage("/agents/evidence/discussion-1");
  expect(await screen.findByText("Original v2 · Active v3")).toBeVisible();
  expect(screen.getByText("Summarize releases.")).toBeVisible();
  expect(screen.getByText("Summarize weekly releases.")).toBeVisible();
  const suggest = screen.getByRole("button", { name: "Suggest changes from evidence" });
  expect(suggest).toBeDisabled();
  await user.selectOptions(screen.getByRole("combobox", { name: "Start from instructions in" }), "2");
  await user.click(suggest);
  expect(await screen.findByDisplayValue("Report verified totals.")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Save Candidate for retest" }));
  await user.click(await screen.findByRole("button", { name: "Retest Candidate" }));
  expect(await screen.findByText("There are 7 releases.")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Publish new version" })).not.toBeInTheDocument();
  await user.click(screen.getByRole("radio", { name: "This reply meets the retest criteria" }));
  expect(screen.getByRole("button", { name: "Publish new version" })).toBeDisabled();
  await user.click(screen.getByRole("checkbox", { name: "Publish these instructions for future Sessions" }));
  await user.click(screen.getByRole("button", { name: "Publish new version" }));
  expect(await screen.findByText("Published version 4.")).toBeVisible();
});
