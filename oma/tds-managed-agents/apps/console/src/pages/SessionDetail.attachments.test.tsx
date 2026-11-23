import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PromptInput } from "../components/ai-elements/prompt-input";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { Toaster } from "sonner";
import { server } from "../mocks/server";
import { SessionDetail, SESSION_MESSAGE_FILE_ACCEPT } from "./SessionDetail";

describe("Session Detail message attachments", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("shows a workspace file in the composer and in the sent message", async () => {
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    const file = { id: "file_workspace", filename: "workspace-notes.txt", media_type: "text/plain", size_bytes: 10 };
    let resources: unknown[] = [];
    let events: unknown[] = [];
    const addResource = vi.fn();
    server.use(
      http.get("/v1/oma/access/self", () => HttpResponse.json({ role: "member", principal: { type: "user", id: "test_user" } })),
      http.get("/v1/files", () => HttpResponse.json({ data: [file] })),
      http.get("/v1/sessions/sess_test", () => HttpResponse.json({ title: "Attachment test" })),
      http.get("/v1/sessions/sess_test/resources", () => HttpResponse.json({ data: resources })),
      http.post("/v1/sessions/sess_test/resources", async ({ request }) => {
        const resource = { id: "res_file", ...await request.json() as object };
        addResource(resource);
        resources = [resource];
        return HttpResponse.json(resource, { status: 201 });
      }),
      http.get("/v1/sessions/sess_test/events", () => HttpResponse.json({ data: events })),
      http.get("/v1/sessions/sess_test/events/stream", () => new HttpResponse("", { headers: { "Content-Type": "text/event-stream" } })),
      http.post("/v1/sessions/sess_test/events", async ({ request }) => {
        const body = await request.json() as { events: object[] };
        events = body.events.map((data, index) => ({ seq: index + 1, ts: new Date().toISOString(), data }));
        return HttpResponse.json({});
      }),
      http.get("/v1/sessions/sess_test/trajectory", () => HttpResponse.json({ outcome: "running" })),
      http.get("/v1/sessions/sess_test/threads", () => HttpResponse.json({ data: [] })),
      http.get("/v1/sessions/sess_test/pending", () => HttpResponse.json({ data: [] })),
      http.get("/v1/harnesses", () => HttpResponse.json({ data: [] })),
      http.get("/v1/paperless-connections/available", () => HttpResponse.json({ data: [] })),
    );

    const renderSession = () => render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter initialEntries={["/sessions/sess_test"]}>
          <Toaster />
          <Routes><Route path="/sessions/:id" element={<SessionDetail />} /></Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const user = userEvent.setup();
    const page = renderSession();
    await user.click(await screen.findByRole("button", { name: "Add attachment" }));
    await user.click(await screen.findByRole("menuitem", { name: "Add workspace file" }));
    await user.click(await screen.findByRole("button", { name: "Add" }));
    await screen.findByRole("button", { name: "Added" });
    await user.click(screen.getByRole("button", { name: "Done" }));

    const removeLabel = `Remove ${file.filename} from message`;
    expect(await screen.findByText(`Added "${file.filename}" to this session`)).toBeVisible();
    await user.click(await screen.findByRole("button", { name: removeLabel }));
    expect(screen.queryByRole("button", { name: removeLabel })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Add attachment" }));
    await user.click(await screen.findByRole("menuitem", { name: "Add workspace file" }));
    await user.click(await screen.findByRole("button", { name: "Use in next message" }));
    await user.click(screen.getByRole("button", { name: "Done" }));

    const remove = await screen.findByRole("button", { name: removeLabel });
    expect(remove).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Submit" }));
    await waitFor(() => expect(events).toEqual([
      expect.objectContaining({ data: expect.objectContaining({
        content: [expect.objectContaining({ type: "text" })],
        metadata: { presentation: expect.objectContaining({
          attachments: [expect.objectContaining({ file_id: file.id, filename: file.filename })],
        }) },
      }) }),
    ]));
    expect(addResource).toHaveBeenCalledOnce();
    await waitFor(() => expect(remove).not.toBeInTheDocument());

    page.unmount();
    renderSession();
    expect(await screen.findByRole("list", { name: "Message attachments" })).toHaveTextContent(file.filename);
  });

  it.each([
    ["site.zip", "application/zip"],
    ["index.html", "text/html"],
    ["slides.pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation"],
    ["slides.pptx", ""],
    ["notes.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
  ])("accepts %s with MIME type %s", async (name, type) => {
    const onSubmit = vi.fn();
    const onError = vi.fn();
    const createObjectURL = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:attachment");
    const revokeObjectURL = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    try {
      const { container } = render(
        <PromptInput accept={SESSION_MESSAGE_FILE_ACCEPT} onSubmit={onSubmit} onError={onError} />,
      );
      const file = new File(["content"], name, { type });
      fireEvent.change(screen.getByLabelText("Upload files"), { target: { files: [file] } });
      fireEvent.submit(container.querySelector("form")!);

      await waitFor(() => expect(onSubmit).toHaveBeenCalledOnce());
      expect(onSubmit.mock.calls[0][0].files[0].originalFile).toBe(file);
      expect(onError).not.toHaveBeenCalled();
    } finally {
      createObjectURL.mockRestore();
      revokeObjectURL.mockRestore();
    }
  });

  it("still rejects unsupported executable files", () => {
    const onError = vi.fn();
    render(<PromptInput accept={SESSION_MESSAGE_FILE_ACCEPT} onSubmit={vi.fn()} onError={onError} />);
    fireEvent.change(screen.getByLabelText("Upload files"), {
      target: { files: [new File(["content"], "program.exe", { type: "application/octet-stream" })] },
    });
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ code: "accept" }));
  });

  it("branches from a selected response and navigates between the branch and source", async () => {
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    const branchId = "sess_branch";
    const chosenArtifact = `artifact-${"a".repeat(64)}`;
    const secondArtifact = `artifact-${"b".repeat(64)}`;
    let sourceEvents = [{ type: "agent.message", seq: 4, ts: Date.now(), content: [{ type: "text", text: "branch me" }] }];
    let sandboxRecords: unknown[] = [{ id: "sandbox_live", name: "live", session_id: "sess_test", status: "running", provider: "opensandbox", image: "python", generation: 1, created_at: new Date().toISOString() }];
    let branchRequest: unknown;
    let iterationBaselineRequest: unknown;
    let savedArtifactsRequested = false;
    server.use(
      http.get("/v1/oma/access/self", () => HttpResponse.json({ role: "admin", mode: "enforce", principal: { type: "user", id: "test_user" } })),
      http.get("/v1/files", () => HttpResponse.json({ data: [] })),
      http.get("/v1/sessions/:sessionId", ({ params }) => HttpResponse.json({
        id: params.sessionId, title: "Branch UI test", status: "idle", environment_id: "env",
        metadata: params.sessionId === branchId ? { branch: { source_session_id: "sess_test", source_response_seq: 4 } } : {},
      })),
      http.get("/v1/sessions/:sessionId/resources", () => HttpResponse.json({ data: [] })),
      http.get("/v1/sessions/:sessionId/file-quota", () => HttpResponse.json({ files_count: 0, total_bytes: 0 })),
      http.get("/v1/sessions/:sessionId/events", () => HttpResponse.json({ data: sourceEvents })),
      http.get("/v1/sessions/:sessionId/events/stream", () => new HttpResponse("", { headers: { "Content-Type": "text/event-stream" } })),
      http.get("/v1/sandboxes", () => HttpResponse.json({ data: sandboxRecords })),
      http.post("/v1/sessions/:sessionId/branches", async ({ request }) => {
        branchRequest = await request.json();
        return HttpResponse.json({ id: branchId, metadata: { branch: { source_session_id: "sess_test", source_response_seq: 4 } } }, { status: 201 });
      }),
      http.put("/v1/sessions/:sessionId/iteration-baseline", async ({ request }) => {
        iterationBaselineRequest = await request.json();
        return HttpResponse.json({ session_id: "sess_test", baseline: { baseline_id: "baseline-1", artifact_id: chosenArtifact } });
      }),
      http.get("/v1/artifacts", () => { savedArtifactsRequested = true; return HttpResponse.json({ data: [
        { id: `art_${"c".repeat(64)}`, filename: "saved-site.zip", source_session_title: "Other source", source_session_id: "sess_other" },
      ] }); }),
      http.get("/v1/sessions/:sessionId/trajectory", () => HttpResponse.json({ outcome: "running" })),
      http.get("/v1/sessions/:sessionId/threads", () => HttpResponse.json({ data: [] })),
      http.get("/v1/sessions/:sessionId/pending", () => HttpResponse.json({ data: [] })),
      http.get("/v1/sessions/:sessionId/outputs", () => HttpResponse.json({ data: [],
        artifacts: [
          { id: chosenArtifact, filename: "project.zip", size_bytes: 24, sha256: "b".repeat(64), kind: "bundle" },
          { id: secondArtifact, filename: "notes.txt", size_bytes: 10, sha256: "e".repeat(64), kind: "file" },
        ],
        deliveries: [
          { response_seq: 4, path: "project.zip", artifact_id: chosenArtifact, declared: true, sandbox_available: true },
          { response_seq: 2, path: "notes.txt", artifact_id: secondArtifact, declared: true, sandbox_available: true },
        ] })),
      http.get("/v1/sessions/:sessionId/branches", ({ params }) => HttpResponse.json({ data: params.sessionId === "sess_test"
        ? [{ id: branchId, source_response_seq: 4 }] : [] })),
      http.get("/v1/harnesses", () => HttpResponse.json({ data: [] })),
      http.get("/v1/paperless-connections/available", () => HttpResponse.json({ data: [] })),
    );
    function CurrentPath() { return <output aria-label="Current path">{useLocation().pathname}</output>; }
    const renderPage = () => render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter initialEntries={["/sessions/sess_test"]}>
          <Toaster /><CurrentPath />
          <Routes><Route path="/sessions/:id" element={<SessionDetail />} /></Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    let page = renderPage();
    expect(await screen.findByRole("button", { name: "Use for next turn" })).toBeDisabled();
    page.unmount();
    sandboxRecords = [];
    page = renderPage();
    await userEvent.click(await screen.findByRole("button", { name: "Branch from this response" }));
    const branchPicker = await screen.findByRole("dialog", { name: "Create Session Branch" });
    expect(branchPicker.parentElement?.parentElement).toBe(document.body);
    expect(branchPicker).toHaveClass("w-[min(42rem,calc(100vw-2rem))]");
    expect(branchPicker.querySelector("select")).toHaveClass("h-64");
    expect(screen.queryByRole("option", { name: /Saved:/ })).not.toBeInTheDocument();
    expect(savedArtifactsRequested).toBe(false);
    await userEvent.selectOptions(await screen.findByLabelText("Starting output"), [chosenArtifact, secondArtifact]);
    expect(screen.getByText("Baseline: project.zip, notes.txt")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Create Session Branch" }));
    await waitFor(() => expect(branchRequest).toEqual({ response_seq: 4, artifact_ids: [chosenArtifact, secondArtifact] }));
    expect(await screen.findByLabelText("Current path")).toHaveTextContent(`/sessions/${branchId}`);
    const sourceLink = await screen.findByRole("link", { name: "Source response #4" });
    expect(sourceLink).toHaveAttribute("href", "/sessions/sess_test");
    await userEvent.click(sourceLink);
    expect(await screen.findByLabelText("Current path")).toHaveTextContent("/sessions/sess_test");
    expect(await screen.findByRole("link", { name: "Branch from response #4" })).toHaveAttribute("href", `/sessions/${branchId}`);
    await userEvent.click(await screen.findByRole("button", { name: "Use for next turn" }));
    await waitFor(() => expect(iterationBaselineRequest).toEqual({ artifact_id: chosenArtifact }));
    page.unmount();
  });
});
