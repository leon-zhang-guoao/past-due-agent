import { describe, expect, it, vi } from "vitest";
import { AskOmaRequirementExtractionService } from "../src/lib/ask-oma-requirement-extraction-service.js";

const environment = { id: "env-isolated", runtime: "opensandbox", sandbox_template: null } as never;
const principal = { type: "user" as const, id: "user-1" };

function service(overrides: Record<string, unknown> = {}) {
  const sessions = {
    create: vi.fn(async () => ({ session: { id: "sess_extract" } })),
    addResource: vi.fn(async () => ({ id: "res_file" })),
    archive: vi.fn(async () => ({})),
  };
  const router = {
    init: vi.fn(async () => undefined),
    appendEvent: vi.fn(async () => ({ status: 202, body: "" })),
    getEvents: vi.fn(async () => ({ data: [{
      type: "agent.message",
      content: [{ type: "text", text: JSON.stringify({ extracted_text: "Build a past-due monitor.", limitations: [] }) }],
    }], has_more: false })),
  };
  const cloneSessionFile = vi.fn(async () => ({ fileId: "file_clone", filename: "brief.docx", mediaType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" }));
  const enqueueSession = vi.fn(async () => undefined);
  return {
    sessions, router, cloneSessionFile, enqueueSession,
    instance: new AskOmaRequirementExtractionService({
      sessions: sessions as never,
      router: router as never,
      resolveModelId: async () => "model",
      cloneSessionFile,
      enqueueSession,
      pause: async () => undefined,
      ...overrides,
    }),
  };
}

describe("AskOmaRequirementExtractionService", () => {
  it("mounts a cloned file in an isolated session instead of sending a native file part", async () => {
    const test = service();
    const onSessionCreated = vi.fn(async () => undefined);
    const result = await test.instance.extract({
      tenantId: "tenant-1", fileId: "file_source", filename: "brief.docx",
      mediaType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      environmentId: "env-isolated", environmentSnapshot: environment, createdBy: principal, onSessionCreated,
    });

    expect(result).toEqual({ extracted_text: "Build a past-due monitor.", limitations: [], session_id: "sess_extract" });
    expect(test.cloneSessionFile).toHaveBeenCalledWith({ tenantId: "tenant-1", sessionId: "sess_extract", sourceFileId: "file_source" });
    expect(onSessionCreated).toHaveBeenCalledWith("sess_extract");
    expect(test.sessions.addResource).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: "sess_extract", resource: { type: "file", file_id: "file_clone" },
    }));
    expect(test.router.init).toHaveBeenCalledWith("sess_extract", expect.objectContaining({
      agentSnapshot: expect.objectContaining({
        skills: expect.arrayContaining([
          expect.objectContaining({ skill_id: "builtin_pdf", type: "anthropic" }),
          expect.objectContaining({ skill_id: "builtin_docx", type: "anthropic" }),
          expect.objectContaining({ skill_id: "builtin_xlsx", type: "anthropic" }),
          expect.objectContaining({ skill_id: "builtin_pptx", type: "anthropic" }),
        ]),
      }),
    }));
    expect(test.router.appendEvent).toHaveBeenCalledWith("sess_extract", expect.objectContaining({
      type: "user.message",
      content: [expect.objectContaining({ type: "text", text: expect.not.stringContaining("file_source") })],
    }));
    expect(test.enqueueSession).toHaveBeenCalledWith({ tenantId: "tenant-1", environmentId: "env-isolated", sessionId: "sess_extract" });
  });

  it("returns a visible limitation when the source document cannot be mounted", async () => {
    const test = service({ cloneSessionFile: vi.fn(async () => null) });
    const result = await test.instance.extract({
      tenantId: "tenant-1", fileId: "file_source", filename: "brief.pdf", mediaType: "application/pdf",
      environmentId: "env-isolated", environmentSnapshot: environment, createdBy: principal,
    });

    expect(result.extracted_text).toBe("");
    expect(result.limitations[0]).toContain("could not be mounted");
    expect(test.router.init).not.toHaveBeenCalled();
    expect(test.enqueueSession).not.toHaveBeenCalled();
  });
});
