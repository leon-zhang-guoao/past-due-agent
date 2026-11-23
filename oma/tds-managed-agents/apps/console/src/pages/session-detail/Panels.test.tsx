import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";

const api = vi.hoisted(() => vi.fn());
vi.mock("../../lib/api", () => ({ useApi: () => ({ api }) }));

import { FilesPanel } from "./Panels";

describe("Session outputs panel", () => {
  it("creates a Paperless publication from a selected complete artifact and shows its task", async () => {
    const artifact = { id: `artifact-${"b".repeat(64)}`, relative_path: "report.pdf", filename: "report.pdf", size_bytes: 7,
      sha256: "a".repeat(64), sandbox_generation: 1, collection_status: "complete" };
    const publication = { id: "publication-1", artifact_id: artifact.id, status: "pending", task_id: "12345678-1234-4234-8234-123456789abc",
      document_id: null, document_url: null, error: null };
    api.mockImplementation(async (path: string, init?: RequestInit) => {
      if (path === "/v1/paperless-connections/available") return { data: [{ id: "paperless-a", name: "Archive" }] };
      if (path.endsWith("/outputs/publications") && init?.method === "POST") {
        expect(JSON.parse(String(init.body))).toEqual({ artifact_id: artifact.id, connection_id: "paperless-a", mode: "create",
          title: "Report", tags: [2, 3], document_type: 4, custom_fields: { "5": "invoice" } });
        return publication;
      }
      if (path.endsWith("/outputs/publications")) return { data: [] };
      if (path.endsWith("/outputs")) return { data: [], artifacts: [artifact], session_outputs: { mode: "collectable", path: "/sandbox/outputs" } };
      if (path.endsWith(`/outputs/publications/${publication.id}`)) return publication;
      throw new Error(`Unexpected API path ${path}`);
    });
    render(<MemoryRouter><FilesPanel sessionId="session-1" onClose={() => {}} /></MemoryRouter>);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Publish to Paperless…" }));
    expect(screen.getByText("Create Paperless document")).toBeTruthy();
    await user.clear(screen.getByRole("textbox", { name: "Document title" }));
    await user.type(screen.getByRole("textbox", { name: "Document title" }), "Report");
    await user.type(screen.getByRole("textbox", { name: "Tag IDs" }), "2, 3");
    await user.type(screen.getByRole("textbox", { name: "Document type ID" }), "4");
    fireEvent.change(screen.getByRole("textbox", { name: "Custom fields" }), { target: { value: '{"5":"invoice"}' } });
    await user.click(screen.getByRole("button", { name: "Publish" }));
    expect(await screen.findByText(/pending · task 12345678/)).toBeTruthy();
  });
  it("reconciles an uncertain upload even when no task UUID was returned", async () => {
    const publication = { id: "publication-uncertain", artifact_id: "artifact-a", status: "reconciling", task_id: null,
      document_id: null, document_url: null, error: "Upload outcome uncertain" };
    api.mockImplementation(async (path: string) => {
      if (path.endsWith("/outputs/publications")) return { data: [publication] };
      if (path.endsWith("/outputs/publications/publication-uncertain")) return { ...publication, status: "succeeded", error: null,
        document_id: 42, document_url: "https://paperless.example.test/documents/42/details" };
      if (path.endsWith("/outputs")) return { data: [], artifacts: [] };
      if (path === "/v1/paperless-connections/available") return { data: [] };
      throw new Error(`Unexpected API path ${path}`);
    });
    render(<MemoryRouter><FilesPanel sessionId="session-1" onClose={() => {}} /></MemoryRouter>);
    await userEvent.setup().click(await screen.findByRole("button", { name: "Reconcile with Paperless" }));
    expect(await screen.findByRole("link", { name: "Document 42" })).toBeTruthy();
  });
  beforeEach(() => { api.mockReset(); });
  it("collects a declared relative path and presents the completed binary artifact", async () => {
    const artifact = {
      id: `artifact-${"a".repeat(64)}`, relative_path: "report.bin", filename: "report.bin",
      size_bytes: 4, sha256: "f23e2d13036d3970e6c634723e8cbe8fa5e21ec59880ff42f1bc9101eb34788e",
      sandbox_generation: 1, collection_status: "complete",
    };
    let listed = 0;
    api.mockImplementation(async (path: string, init?: RequestInit) => {
      if (path.endsWith("/save") && init?.method === "POST") return { id: "art_123" };
      if (path.endsWith("/outputs/collect")) {
        expect(init?.method).toBe("POST");
        expect(JSON.parse(String(init?.body))).toEqual({ relative_path: "report.bin" });
        return artifact;
      }
      if (path.endsWith("/outputs")) {
        return { data: [], artifacts: listed++ === 0 ? [] : [artifact], session_outputs: { mode: "collectable", path: "/sandbox/outputs" } };
      }
      if (path.endsWith("/outputs/publications")) return { data: [] };
      throw new Error(`Unexpected API path ${path}`);
    });
    render(<MemoryRouter><FilesPanel sessionId="session-1" onClose={() => {}} /></MemoryRouter>);
    const user = userEvent.setup();
    await user.type(await screen.findByRole("textbox", { name: "Output path" }), "report.bin");
    await user.click(screen.getByRole("button", { name: "Collect" }));
    const link = await screen.findByRole("link", { name: "report.bin" });
    expect(link.getAttribute("href")).toBe(`/v1/sessions/session-1/outputs/artifacts/${artifact.id}`);
    expect(screen.getByText(/SHA-256 f23e2d13/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Save to Artifacts" }));
    expect(await screen.findByRole("link", { name: "Saved to Artifacts" })).toBeTruthy();
  });

  it("collects a declared Bundle and displays one ZIP download", async () => {
    const artifact = { id: "artifact-bundle", kind: "bundle", filename: "site.zip", relative_path: "site.zip",
      size_bytes: 400, sha256: "a".repeat(64), sandbox_generation: 1, collection_status: "complete" };
    const declaration = { response_seq: 17, path: "site.zip", kind: "bundle", sandbox_available: true, declared: true };
    let collected = false;
    api.mockImplementation(async (path: string, init?: RequestInit) => {
      if (path.endsWith("/outputs/collect")) {
        expect(JSON.parse(String(init?.body))).toEqual({ relative_path: "site.zip", scope: "workspace", response_seq: 17 });
        collected = true;
        return artifact;
      }
      if (path.endsWith("/outputs")) return {
        data: [], artifacts: collected ? [artifact] : [],
        deliveries: [collected ? { ...declaration, artifact_id: artifact.id } : declaration],
        session_outputs: { mode: "collectable", path: "/sandbox/outputs", workspace_path: "/sandbox" },
      };
      return { data: [] };
    });
    render(<MemoryRouter><FilesPanel sessionId="session-1" responseSeq={17} onClose={() => {}} /></MemoryRouter>);
    await userEvent.setup().click(await screen.findByRole("button", { name: "Collect site.zip" }));
    const zip = await screen.findByRole("link", { name: "site.zip" });
    expect(zip.getAttribute("download")).toBe("site.zip");
    expect(screen.getByText(/Bundle · 400 B/)).toBeTruthy();
    expect(screen.getAllByRole("link")).toHaveLength(1);
  });

  it("shows a partial directory report and retries all files", async () => {
    const report = {
      status: "partial", reason: "manual", attempt: 1, observed_ms: 1250,
      sandbox_unavailable: false, discovered_count: 2, discovered_bytes: 6,
      collected_count: 1, collected_bytes: 4,
      limits: { max_files: 10, max_file_bytes: 4, max_total_bytes: 20, timeout_ms: 5000, retries: 1 },
      files: [{ relative_path: "lost.bin", status: "failed", attempts: 2, error: "transfer interrupted" }],
    };
    api.mockImplementation(async (path: string, init?: RequestInit) => {
      if (path.endsWith("/collect-directory")) {
        expect(init?.method).toBe("POST");
        expect(JSON.parse(String(init?.body))).toEqual({});
        return report;
      }
      if (path.endsWith("/outputs")) return { data: [], artifacts: [], collection: report, session_outputs: { mode: "collectable", path: "/sandbox/outputs" } };
      throw new Error(`Unexpected API path ${path}`);
    });
    render(<MemoryRouter><FilesPanel sessionId="session-1" onClose={() => {}} /></MemoryRouter>);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Retry all" }));
    expect(api).toHaveBeenCalledWith("/v1/sessions/session-1/outputs/collect-directory", expect.objectContaining({ method: "POST", body: "{}" }));
    expect(screen.getByText(/lost.bin: failed/)).toBeTruthy();
  });

  it("collects a changed file for the selected reply without entering its path", async () => {
    const path = "session/outputs/report.docx";
    const candidate = { response_seq: 17, path, size_bytes: 4, sandbox_available: true, declared: false };
    const artifact = { id: `artifact-${"c".repeat(64)}`, relative_path: path, filename: "report.docx",
      size_bytes: 4, sha256: "a".repeat(64), sandbox_generation: 1, collection_status: "complete" };
    let collected = false;
    api.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/outputs/collect")) {
        expect(JSON.parse(String(init?.body))).toEqual({ relative_path: path, scope: "workspace", response_seq: 17 });
        collected = true;
        return artifact;
      }
      if (url.endsWith("/outputs")) return {
        data: [], artifacts: collected ? [artifact] : [],
        deliveries: [collected ? { ...candidate, artifact_id: artifact.id } : candidate],
        session_outputs: { mode: "collectable", path: "/sandbox/outputs", workspace_path: "/sandbox" },
      };
      return { data: [] };
    });
    render(<MemoryRouter><FilesPanel sessionId="session-1" responseSeq={17} onClose={() => {}} /></MemoryRouter>);
    expect(await screen.findByText(path)).toBeTruthy();
    await userEvent.setup().click(screen.getByRole("button", { name: `Collect ${path}` }));
    expect((await screen.findByRole("link", { name: path })).getAttribute("href"))
      .toBe(`/v1/sessions/session-1/outputs/artifacts/${artifact.id}`);
  });
});
