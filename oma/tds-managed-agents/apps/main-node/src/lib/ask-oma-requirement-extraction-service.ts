import type { SessionService } from "@open-managed-agents/sessions-store";
import type { SessionRouter } from "@open-managed-agents/session-runtime";
import type { AgentConfig, EnvironmentConfig, SessionEvent } from "@open-managed-agents/shared";
import { createAskOmaRequirementExtractionAgent } from "./ask-oma-diagnostic-agent.js";

export interface AskOmaRequirementExtractionPrincipal {
  type: "user" | "api_key" | "service" | "system";
  id: string;
}

export interface AskOmaRequirementExtractionResult {
  extracted_text: string;
  limitations: string[];
  session_id: string;
}

type SessionOperations = Pick<SessionService, "create" | "addResource" | "archive">;
type RouterOperations = Pick<SessionRouter, "init" | "appendEvent" | "getEvents">;

/**
 * Extracts a requirement document through an isolated sandbox Session.
 *
 * The input file is cloned and attached as a normal Session resource, so the
 * ordinary file mounter exposes it to the sandbox. It is deliberately never
 * placed in an AI SDK `file` content part.
 */
export class AskOmaRequirementExtractionService {
  constructor(private readonly deps: {
    sessions: SessionOperations;
    router: RouterOperations;
    resolveModelId: (tenantId: string) => Promise<string>;
    cloneSessionFile: (input: {
      tenantId: string;
      sessionId: string;
      sourceFileId: string;
    }) => Promise<{ fileId: string; filename: string; mediaType: string } | null>;
    enqueueSession: (input: { tenantId: string; environmentId: string; sessionId: string }) => Promise<void>;
    waitMs?: number;
    pause?: (milliseconds: number) => Promise<void>;
  }) {}

  async extract(input: {
    tenantId: string;
    fileId: string;
    filename: string;
    mediaType: string;
    environmentId: string;
    environmentSnapshot: EnvironmentConfig;
    createdBy: AskOmaRequirementExtractionPrincipal;
    onSessionCreated?: (sessionId: string) => Promise<void>;
  }): Promise<AskOmaRequirementExtractionResult> {
    const modelId = await this.deps.resolveModelId(input.tenantId);
    const created = await this.deps.sessions.create({
      tenantId: input.tenantId,
      agentId: "agent_internal_ask_oma_requirement_extractor",
      environmentId: input.environmentId,
      title: "Ask OMA requirement document extraction",
      agentSnapshot: createAskOmaRequirementExtractionAgent({ modelId }),
      environmentSnapshot: input.environmentSnapshot,
      metadata: {
        internal: true,
        ask_oma_requirement_extraction: true,
        source_filename: input.filename,
        source_media_type: input.mediaType,
      },
      createdBy: input.createdBy,
    });
    await input.onSessionCreated?.(created.session.id);

    const cloned = await this.deps.cloneSessionFile({
      tenantId: input.tenantId,
      sessionId: created.session.id,
      sourceFileId: input.fileId,
    });
    if (!cloned) {
      await this.deps.sessions.archive({ tenantId: input.tenantId, sessionId: created.session.id }).catch(() => undefined);
      return {
        extracted_text: "",
        limitations: [`The uploaded requirement document (${input.filename}) could not be mounted in the isolated sandbox.`],
        session_id: created.session.id,
      };
    }

    // Add the cloned file only after the Session exists. The file mounter owns
    // the concrete runtime path and publishes its attachment manifest, so this
    // code never assumes /sandbox, /mnt, or another provider-specific path.
    await this.deps.sessions.addResource({
      tenantId: input.tenantId,
      sessionId: created.session.id,
      resource: { type: "file", file_id: cloned.fileId },
    });

    const agentSnapshot = createAskOmaRequirementExtractionAgent({ modelId });
    await this.deps.router.init(created.session.id, {
      tenantId: input.tenantId,
      agentId: agentSnapshot.id,
      environmentId: input.environmentId,
      title: "Ask OMA requirement document extraction",
      agentSnapshot,
      environmentSnapshot: input.environmentSnapshot,
      vaultIds: [],
      createdBy: input.createdBy,
    });
    await this.deps.router.appendEvent(created.session.id, {
      type: "user.message",
      content: [{
        type: "text",
        text: JSON.stringify({
          kind: "oma.ask_oma_requirement_extraction.v1",
          document: { filename: cloned.filename, media_type: cloned.mediaType },
          task: "Extract the business requirements, goals, constraints, data sources, required actions, approvals, and desired output. Use the attachment manifest to locate the mounted document. Do not inspect unrelated workspace files.",
        }),
      }],
    } as SessionEvent);
    await this.deps.enqueueSession({ tenantId: input.tenantId, environmentId: input.environmentId, sessionId: created.session.id });

    return { ...(await this.waitForResult(created.session.id)), session_id: created.session.id };
  }

  private async waitForResult(sessionId: string): Promise<Omit<AskOmaRequirementExtractionResult, "session_id">> {
    const deadline = Date.now() + (this.deps.waitMs ?? 120_000);
    while (Date.now() < deadline) {
      const page = await this.deps.router.getEvents(sessionId, { limit: 2_000 });
      const events = page.data as unknown as SessionEvent[];
      const message = [...events].reverse().find((event): event is Extract<SessionEvent, { type: "agent.message" }> => event.type === "agent.message");
      if (message) {
        const text = message.content.map((block) => block.type === "text" ? block.text : "").join("\n").trim();
        return parseExtractionResult(text);
      }
      const failure = [...events].reverse().find((event) => event.type === "session.error") as { error?: { message?: unknown } } | undefined;
      if (failure) {
        return {
          extracted_text: "",
          limitations: [typeof failure.error?.message === "string"
            ? `The isolated extraction Session failed: ${failure.error.message}`
            : "The isolated extraction Session failed before it returned text."],
        };
      }
      await (this.deps.pause?.(100) ?? new Promise<void>((resolve) => setTimeout(resolve, 100)));
    }
    return {
      extracted_text: "",
      limitations: ["The isolated extraction Session did not finish within the response window. Check Ask OMA History and retry when the sandbox worker is available."],
    };
  }
}

function parseExtractionResult(text: string): Omit<AskOmaRequirementExtractionResult, "session_id"> {
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>;
    const extracted = typeof parsed.extracted_text === "string" ? parsed.extracted_text.slice(0, 16_000) : "";
    const limitations = Array.isArray(parsed.limitations)
      ? parsed.limitations.filter((value): value is string => typeof value === "string").slice(0, 10)
      : [];
    if (extracted) return { extracted_text: extracted, limitations };
  } catch {
    // Do not surface arbitrary model output as requirement content. A malformed
    // structured response is a visible limitation, not a permission to guess.
  }
  return {
    extracted_text: "",
    limitations: ["The isolated extractor returned an invalid structured response. No requirement text was used to draft the Agent."],
  };
}
