import { describe, expect, it, vi } from "vitest";
import { AskOmaDocumentBuilderService } from "../src/lib/ask-oma-document-builder-service.js";

const environment = { id: "env-isolated", runtime: "opensandbox", sandbox_template: null } as never;
const principal = { type: "user" as const, id: "user-1" };

function service() {
  const sessions = {
    create: vi.fn(async () => ({ session: { id: "sess_builder" } })),
    addResource: vi.fn(async () => ({ id: "res_file" })),
    archive: vi.fn(async () => ({})),
  };
  const router = {
    init: vi.fn(async () => undefined),
    appendEvent: vi.fn(async () => ({ status: 202, body: "" })),
    getEvents: vi.fn(async () => ({ data: [{
      type: "agent.message",
      content: [{ type: "text", text: JSON.stringify({
        name: "Past-due monitor", audience: "Collections", business_goal: "Monitor overdue balances.", output_format: "State risk and next action.", rationale: "Based on the mounted requirement.",
      }) }],
    }], has_more: false })),
  };
  const cloneSessionFile = vi.fn(async () => ({ fileId: "file_clone", filename: "requirements.md", mediaType: "text/markdown" }));
  const enqueueSession = vi.fn(async () => undefined);
  return {
    sessions, router, cloneSessionFile, enqueueSession,
    instance: new AskOmaDocumentBuilderService({
      sessions: sessions as never,
      router: router as never,
      resolveModelId: async () => "model",
      cloneSessionFile,
      enqueueSession,
      pause: async () => undefined,
    }),
  };
}

describe("AskOmaDocumentBuilderService", () => {
  it("uses one mounted-file Session to return the editable Builder draft", async () => {
    const test = service();
    const result = await test.instance.draft({
      tenantId: "tenant-1", fileId: "file_source", filename: "requirements.md", mediaType: "text/markdown",
      environmentId: "env-isolated", environmentSnapshot: environment,
      brief: { request: "Build a past-due monitor." }, createdBy: principal,
    });

    expect(result).toMatchObject({
      session_id: "sess_builder",
      draft: { name: "Past-due monitor", audience: "Collections", business_goal: "Monitor overdue balances." },
      limitations: [],
    });
    expect(test.sessions.create).toHaveBeenCalledOnce();
    expect(test.router.init).toHaveBeenCalledWith("sess_builder", expect.objectContaining({
      agentSnapshot: expect.objectContaining({
        tools: [expect.objectContaining({
          default_config: expect.objectContaining({ enabled: false }),
          configs: expect.arrayContaining([
            expect.objectContaining({ name: "read", enabled: true }),
            expect.objectContaining({ name: "write", enabled: false }),
            expect.objectContaining({ name: "edit", enabled: false }),
          ]),
        })],
      }),
    }));
    expect(test.cloneSessionFile).toHaveBeenCalledWith({ tenantId: "tenant-1", sessionId: "sess_builder", sourceFileId: "file_source" });
    expect(test.sessions.addResource).toHaveBeenCalledWith(expect.objectContaining({ resource: { type: "file", file_id: "file_clone" } }));
    expect(test.router.appendEvent).toHaveBeenCalledWith("sess_builder", expect.objectContaining({
      content: [expect.objectContaining({ type: "text", text: expect.not.stringContaining("file_source") })],
    }));
    expect(test.enqueueSession).toHaveBeenCalledWith({ tenantId: "tenant-1", environmentId: "env-isolated", sessionId: "sess_builder" });
  });
});
