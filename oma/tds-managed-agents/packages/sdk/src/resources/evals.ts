import type { Client } from "../client.js";
import type { AssuranceReportV1 } from "../generated/evals.js";
import type {
  CleanupEvalRunResponse, CreateEvalRunInput, EvalBatchReport, EvalLaunchContext,
  EvalRunCreated, EvalRunListItem, EvalRunRecord, EvalScanFinding, EvalScanInput,
  LaunchEvalInput, ListEvalRunsOptions, ReviewEvalRunInput, ReviewEvalRunResponse,
  TerminateEvalRunResponse,
} from "../eval-types.js";

/** Experimental Evaluation Runs. Workspace entitlement and resource permissions
 * still apply. Worker-only projection operations are deliberately excluded.
 */
export class EvalsResource {
  constructor(private readonly client: Client) {}
  async launchContext(input: { agent_id: string; environment_id: string }): Promise<EvalLaunchContext> {
    return this.client.request("GET", "/v1/evals/launch-context", { query: input });
  }
  async launch(input: LaunchEvalInput): Promise<EvalRunCreated> {
    return this.client.request("POST", "/v1/evals/launch", { body: input });
  }
  /** Launch caller-owned tasks; guided published Plan launches use launch(). */
  async create(input: CreateEvalRunInput): Promise<EvalRunCreated> {
    return this.client.request("POST", "/v1/evals/runs", { body: input });
  }
  async list(opts: ListEvalRunsOptions = {}): Promise<{ data: EvalRunListItem[] }> {
    return this.client.request("GET", "/v1/evals/runs", { query: { ...opts } });
  }
  /** Detail includes the recorded assurance_report when available. */
  async retrieve(id: string): Promise<EvalRunRecord> {
    return this.client.request("GET", `/v1/evals/runs/${encodeURIComponent(id)}`);
  }
  async report(input: { run_ids: string[] }): Promise<EvalBatchReport> {
    return this.client.request("POST", "/v1/evals/batches/report", { body: input });
  }
  /** Interrupt active trial Sessions and retain evidence for diagnosis. */
  async terminate(id: string): Promise<TerminateEvalRunResponse> {
    return this.client.request("POST", `/v1/evals/runs/${encodeURIComponent(id)}/terminate`);
  }
  /** Deletes trial Sessions by default. Set delete_sessions:false to retain them. */
  async delete(id: string, opts: { delete_sessions?: boolean } = {}): Promise<{ type: "eval_run_deleted"; id: string; deleted_sessions: number }> {
    return this.client.request("DELETE", `/v1/evals/runs/${encodeURIComponent(id)}`, { query: opts });
  }
  async scan(id: string, input: EvalScanInput): Promise<{ finding: EvalScanFinding; assurance_report: AssuranceReportV1 }> {
    return this.client.request("POST", `/v1/evals/runs/${encodeURIComponent(id)}/scan`, { body: input });
  }
  async listScanFindings(id: string): Promise<{ data: EvalScanFinding[] }> {
    return this.client.request("GET", `/v1/evals/runs/${encodeURIComponent(id)}/scan`);
  }
  async rescore(id: string): Promise<{ assurance_report: AssuranceReportV1 }> {
    return this.client.request("POST", `/v1/evals/runs/${encodeURIComponent(id)}/rescore`);
  }
  async review(id: string, input: ReviewEvalRunInput): Promise<ReviewEvalRunResponse> {
    return this.client.request("POST", `/v1/evals/runs/${encodeURIComponent(id)}/evaluation-review`, { body: input });
  }
  async cleanup(id: string): Promise<CleanupEvalRunResponse> {
    return this.client.request("POST", `/v1/evals/runs/${encodeURIComponent(id)}/cleanup`);
  }
}
