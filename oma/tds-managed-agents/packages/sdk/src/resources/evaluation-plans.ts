import type { Client } from "../client.js";
import type { EvaluationPlan, EvaluationPlanRevision, EvaluationPlanValidation } from "../types.js";

export interface CreateEvaluationPlanInput {
  name: string; description?: string; purpose?: string; based_on_plan_id?: string;
  scope?: "platform_conformance" | "deployment_diagnostic"; tags?: string[];
}
export interface CreateEvaluationPlanRevisionInput {
  expected_revision: number; purpose?: string; coverage?: unknown[]; cases?: unknown[];
  governance?: EvaluationPlanRevision["governance"];
}
export class EvaluationPlansResource {
  constructor(private readonly client: Client) {}
  async list(opts: { include_archived?: boolean } = {}): Promise<{ data: EvaluationPlan[] }> {
    return this.client.request("GET", "/v1/evaluation-plans", { query: opts });
  }
  async create(input: CreateEvaluationPlanInput): Promise<EvaluationPlan> {
    return this.client.request("POST", "/v1/evaluation-plans", { body: input });
  }
  async retrieve(id: string): Promise<EvaluationPlan & { revision: EvaluationPlanRevision; revisions: EvaluationPlanRevision[] }> {
    return this.client.request("GET", `/v1/evaluation-plans/${id}`);
  }
  async createRevision(id: string, input: CreateEvaluationPlanRevisionInput): Promise<EvaluationPlanRevision> {
    return this.client.request("POST", `/v1/evaluation-plans/${id}/revisions`, { body: input });
  }
  async publishRevision(id: string, revision: number): Promise<EvaluationPlan> {
    return this.client.request("POST", `/v1/evaluation-plans/${id}/revisions/${revision}/publish`);
  }
  async validateRevision(id: string, revision: number): Promise<EvaluationPlanValidation> {
    return this.client.request("GET", `/v1/evaluation-plans/${id}/revisions/${revision}/validate`);
  }
  async archive(id: string): Promise<EvaluationPlan> {
    return this.client.request("POST", `/v1/evaluation-plans/${id}/archive`);
  }
}
