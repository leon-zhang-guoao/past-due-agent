import type { Client } from "../client.js";
import type { BuilderImprovement, BuilderImprovementDecision, BuilderImprovementProposalDraft, BuilderImprovementRetest,
  BuilderImprovementTarget, CreateBuilderImprovementProposalInput, BuilderEvidenceDiscussion, BuilderEvidenceDiscussionList, BuilderEvidencePreview, BuilderEvidenceSource, BuilderEvidenceSubmissionInput, BuilderEvidenceTurn, BuilderEvidenceTurnInput } from "../generated/api-types.js";

const endpoint = "/v1/oma/ask_oma/builder/evidence";

/** Preview authorized production Session evidence for an Ask OMA Builder discussion. */
export class BuilderEvidenceResource {
  constructor(private readonly client: Client) {}

  preview(input: BuilderEvidenceSource): Promise<BuilderEvidencePreview> {
    return this.client.request("POST", endpoint + "/preview", { body: input });
  }

  submit(input: BuilderEvidenceSubmissionInput): Promise<BuilderEvidenceDiscussion> {
    return this.client.request("POST", endpoint + "/discussions", { body: input });
  }

  list(params: { agent_id: string; after_id?: string }): Promise<BuilderEvidenceDiscussionList> {
    return this.client.request("GET", endpoint + "/discussions", { query: params });
  }

  claim(id: string): Promise<BuilderEvidenceDiscussion> {
    return this.client.request("PUT", endpoint + "/discussions/" + encodeURIComponent(id) + "/claim");
  }

  discuss(id: string, input: BuilderEvidenceTurnInput): Promise<BuilderEvidenceTurn> {
    return this.client.request("POST", endpoint + "/discussions/" + encodeURIComponent(id) + "/turns", { body: input });
  }

  retrieve(id: string): Promise<BuilderEvidenceDiscussion> {
    return this.client.request("GET", endpoint + "/discussions/" + encodeURIComponent(id));
  }
  retrieveImprovement(id: string): Promise<BuilderImprovement> {
    return this.client.request("GET", this.improvementPath(id));
  }

  suggestImprovement(id: string, input: BuilderImprovementTarget): Promise<BuilderImprovementProposalDraft> {
    return this.client.request("POST", this.improvementPath(id) + "/suggest", { body: input });
  }

  createImprovement(id: string, input: CreateBuilderImprovementProposalInput): Promise<BuilderImprovement> {
    return this.client.request("POST", this.improvementPath(id), { body: input });
  }

  retestImprovement(id: string, proposalId: string): Promise<BuilderImprovementRetest> {
    return this.client.request("POST", this.improvementPath(id) + "/" + encodeURIComponent(proposalId) + "/retests");
  }

  decideImprovement(id: string, proposalId: string, input: BuilderImprovementDecision): Promise<BuilderImprovement> {
    return this.client.request("POST", this.improvementPath(id) + "/" + encodeURIComponent(proposalId) + "/decision", { body: input });
  }

  private improvementPath(id: string): string {
    return endpoint + "/discussions/" + encodeURIComponent(id) + "/improvement";
  }

}
