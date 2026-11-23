import type { Client } from "../client.js";
import { BuilderEvidenceResource } from "./builder-evidence.js";
import type {
  AskOmaBuilderAgentDraftPreview,
  AskOmaBuilderConversation,
  AskOmaBuilderTurnInput,
  AskOmaBuilderTurnResult,
  StartAskOmaBuilderConversationInput,
} from "../generated/ask-oma-builder.js";

const BUILDER = "/v1/ask_oma/builder";
const CONVERSATIONS = `${BUILDER}/conversations`;

/** Business Builder conversations, Agent draft previews, and Session evidence discussions. */
export class AskOmaBuilderResource {
  readonly evidence: BuilderEvidenceResource;

  constructor(private readonly client: Client) {
    this.evidence = new BuilderEvidenceResource(client);
  }

  /** Preview reusable text and dependency setup for one concrete Agent version. */
  async previewAgentDraft(agentId: string, version: number): Promise<AskOmaBuilderAgentDraftPreview> {
    return this.client.request("GET", `${BUILDER}/agents/${encodeURIComponent(agentId)}/versions/${version}/draft-preview`);
  }

  async startConversation(input: StartAskOmaBuilderConversationInput): Promise<AskOmaBuilderTurnResult> {
    return this.client.request("POST", CONVERSATIONS, { body: input });
  }

  async retrieveConversation(id: string): Promise<AskOmaBuilderConversation> {
    return this.client.request("GET", `${CONVERSATIONS}/${encodeURIComponent(id)}`);
  }

  async continueConversation(id: string, input: AskOmaBuilderTurnInput): Promise<AskOmaBuilderTurnResult> {
    return this.client.request("POST", `${CONVERSATIONS}/${encodeURIComponent(id)}/turns`, { body: input });
  }
}
