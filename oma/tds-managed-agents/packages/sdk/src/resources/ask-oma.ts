import type { Client } from "../client.js";
import type { AskOmaReadInput, AskOmaReadResponse, AskOmaRouteInput, AskOmaRouteResponse } from "../generated/ask-oma.js";

/** Ask OMA capability routing and public platform knowledge answers. */
export class AskOmaResource {
  constructor(private readonly client: Client) {}

  /** Classify a request for workspace resource discovery or OMA knowledge. */
  async route(input: AskOmaRouteInput): Promise<AskOmaRouteResponse> {
    return this.client.request("POST", "/v1/ask_oma/route", { body: input });
  }

  /** Ask a public OMA platform question after routing it to oma_knowledge. */
  async read(input: AskOmaReadInput): Promise<AskOmaReadResponse> {
    return this.client.request("POST", "/v1/ask_oma/read", { body: input });
  }
}
