import type { SessionService } from "@open-managed-agents/sessions-store";
import type { SessionRouter } from "@open-managed-agents/session-runtime";
import type { EnvironmentConfig, SessionEvent } from "@open-managed-agents/shared";
import { createAskOmaDocumentBuilderAgent } from "./ask-oma-diagnostic-agent.js";
import type { AskOmaRequirementExtractionPrincipal } from "./ask-oma-requirement-extraction-service.js";

type SessionOperations = Pick<SessionService, "create" | "addResource" | "archive">;
type RouterOperations = Pick<SessionRouter, "init" | "appendEvent" | "getEvents">;
const DRAFT_FIELDS = ["name", "audience", "business_goal", "output_format", "rationale"] as const;

/** A bounded, one-Session document-to-Builder-draft execution path. */
export class AskOmaDocumentBuilderService {
  constructor(private readonly deps: {
    sessions: SessionOperations;
    router: RouterOperations;
    resolveModelId: (tenantId: string) => Promise<string>;
    cloneSessionFile: (input: { tenantId: string; sessionId: string; sourceFileId: string }) => Promise<{ fileId: string; filename: string; mediaType: string } | null>;
    enqueueSession: (input: { tenantId: string; environmentId: string; sessionId: string }) => Promise<void>;
    waitMs?: number;
    pause?: (milliseconds: number) => Promise<void>;
  }) {}

  async draft(input: {
    tenantId: string;
    fileId: string;
    filename: string;
    mediaType: string;
    environmentId: string;
    environmentSnapshot: EnvironmentConfig;
    brief: Record<string, unknown>;
    createdBy: AskOmaRequirementExtractionPrincipal;
  }): Promise<{ draft: Record<string, string>; limitations: string[]; session_id: string }> {
    const modelId = await this.deps.resolveModelId(input.tenantId);
    const agentSnapshot = createAskOmaDocumentBuilderAgent({ modelId });
    const created = await this.deps.sessions.create({
      tenantId: input.tenantId,
      agentId: agentSnapshot.id,
      environmentId: input.environmentId,
      title: "Ask OMA requirement document draft",
      agentSnapshot,
      environmentSnapshot: input.environmentSnapshot,
      metadata: { internal: true, ask_oma_builder: true, ask_oma_document_builder: true, source_filename: input.filename, source_media_type: input.mediaType },
      createdBy: input.createdBy,
    });
    const cloned = await this.deps.cloneSessionFile({ tenantId: input.tenantId, sessionId: created.session.id, sourceFileId: input.fileId });
    if (!cloned) {
      await this.deps.sessions.archive({ tenantId: input.tenantId, sessionId: created.session.id }).catch(() => undefined);
      throw new Error(`The uploaded requirement document (${input.filename}) could not be mounted in the isolated sandbox.`);
    }
    await this.deps.sessions.addResource({ tenantId: input.tenantId, sessionId: created.session.id, resource: { type: "file", file_id: cloned.fileId } });
    await this.deps.router.init(created.session.id, {
      tenantId: input.tenantId,
      agentId: agentSnapshot.id,
      environmentId: input.environmentId,
      title: created.session.title,
      agentSnapshot,
      environmentSnapshot: input.environmentSnapshot,
      vaultIds: [],
      createdBy: input.createdBy,
    });
    await this.deps.router.appendEvent(created.session.id, {
      type: "user.message",
      content: [{ type: "text", text: JSON.stringify({
        kind: "oma.ask_oma_document_builder.v1",
        document: { filename: cloned.filename, media_type: cloned.mediaType },
        brief: input.brief,
        task: "Read the mounted document through the attachment manifest, then return the editable Agent draft.",
      }) }],
    } as SessionEvent);
    await this.deps.enqueueSession({ tenantId: input.tenantId, environmentId: input.environmentId, sessionId: created.session.id });
    return { ...(await this.waitForDraft(created.session.id)), session_id: created.session.id };
  }

  private async waitForDraft(sessionId: string): Promise<{ draft: Record<string, string>; limitations: string[] }> {
    const deadline = Date.now() + (this.deps.waitMs ?? 120_000);
    while (Date.now() < deadline) {
      const events = (await this.deps.router.getEvents(sessionId, { limit: 2_000 })).data as unknown as SessionEvent[];
      const message = [...events].reverse().find((event): event is Extract<SessionEvent, { type: "agent.message" }> => event.type === "agent.message");
      if (message) {
        const text = message.content.map((block) => block.type === "text" ? block.text : "").join("\n").trim();
        try {
          const parsed = JSON.parse(text) as Record<string, unknown>;
          return { draft: Object.fromEntries(DRAFT_FIELDS.map((field) => [field, typeof parsed[field] === "string" ? parsed[field] : ""])), limitations: [] };
        } catch {
          throw new Error("Ask OMA returned an invalid Builder draft. No Agent was created; please retry.");
        }
      }
      const failure = [...events].reverse().find((event) => event.type === "session.error") as { error?: { message?: unknown } } | undefined;
      if (failure) throw new Error(typeof failure.error?.message === "string" ? failure.error.message : "The isolated Builder Session failed before it returned a draft.");
      await (this.deps.pause?.(100) ?? new Promise<void>((resolve) => setTimeout(resolve, 100)));
    }
    throw new Error("Ask OMA did not finish the document draft within the response window. Retry after the sandbox worker is available.");
  }
}
