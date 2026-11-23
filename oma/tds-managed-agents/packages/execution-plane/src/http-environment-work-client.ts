import type {
  EnvironmentWork,
  EnvironmentWorkDataType,
  PolledEnvironmentWork,
  WorkHeartbeatResponse,
} from "./types.js";
import type { EnvironmentWorkClient } from "./session-execution-worker.js";

export interface HttpEnvironmentWorkClientOptions {
  baseUrl: string;
  environmentId: string;
  environmentKey: string;
  fetch?: typeof fetch;
  pollBlockMs?: number;
  reclaimOlderThanMs?: number;
  workerName?: string;
  workerCapabilityFingerprint?: string;
  workerCapabilitiesHeader?: string;
  workerDnsHeader?: string;
}

export class HttpEnvironmentWorkClient implements EnvironmentWorkClient {
  private readonly fetchImpl: typeof fetch;
  private readonly baseUrl: string;

  constructor(private readonly options: HttpEnvironmentWorkClientOptions) {
    this.fetchImpl = options.fetch ?? fetch;
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
  }

  async poll(input: {
    workerId: string;
    workTypes?: readonly EnvironmentWorkDataType[];
  }): Promise<PolledEnvironmentWork | null> {
    const query = new URLSearchParams({
      block_ms: String(clamp(this.options.pollBlockMs ?? 999, 1, 999)),
      reclaim_older_than_ms: String(
        Math.max(0, this.options.reclaimOlderThanMs ?? 5_000),
      ),
    });
    if (input.workTypes?.length) {
      query.set("work_types", input.workTypes.join(","));
    }
    const response = await this.requestWithSocketRetry(
      `/work/poll?${query}`,
      { method: "GET" },
      input.workerId,
    );
    if (response.status === 204) return null;
    await assertOk(response);
    return response.json() as Promise<PolledEnvironmentWork>;
  }

  async acknowledge(
    work: PolledEnvironmentWork,
    workerId: string,
  ): Promise<EnvironmentWork> {
    const response = await this.request(
      `/work/${encodeURIComponent(work.id)}/ack`,
      { method: "POST" },
      workerId,
    );
    await assertOk(response);
    return response.json() as Promise<EnvironmentWork>;
  }

  async heartbeat(input: {
    work: PolledEnvironmentWork;
    workerId: string;
    expectedLastHeartbeat: string;
    desiredTtlSeconds: number;
  }): Promise<WorkHeartbeatResponse> {
    const query = new URLSearchParams({
      expected_last_heartbeat: input.expectedLastHeartbeat,
      desired_ttl_seconds: String(input.desiredTtlSeconds),
      lease_epoch: String(input.work.lease_epoch),
    });
    const response = await this.request(
      `/work/${encodeURIComponent(input.work.id)}/heartbeat?${query}`,
      { method: "POST" },
      input.workerId,
    );
    await assertOk(response);
    return response.json() as Promise<WorkHeartbeatResponse>;
  }

  async stop(
    work: PolledEnvironmentWork,
    workerId: string,
    force: boolean,
  ): Promise<EnvironmentWork> {
    const response = await this.request(
      `/work/${encodeURIComponent(work.id)}/stop`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ force, lease_epoch: work.lease_epoch }),
      },
      workerId,
    );
    await assertOk(response);
    return response.json() as Promise<EnvironmentWork>;
  }

  private request(
    path: string,
    init: RequestInit,
    workerId: string,
  ): Promise<Response> {
    const headers = new Headers(init.headers);
    headers.set("x-api-key", this.options.environmentKey);
    headers.set("anthropic-worker-id", workerId);
    if (this.options.workerName) {
      headers.set("oma-worker-name", this.options.workerName);
    }
    headers.set("anthropic-version", "2023-06-01");
    headers.set("anthropic-beta", "managed-agents-2026-04-01");
    if (this.options.workerCapabilityFingerprint) {
      headers.set(
        "oma-worker-capability-fingerprint",
        this.options.workerCapabilityFingerprint,
      );
    }
    if (this.options.workerCapabilitiesHeader) {
      headers.set("oma-worker-capabilities", this.options.workerCapabilitiesHeader);
    }
    if (this.options.workerDnsHeader) headers.set("oma-worker-dns", this.options.workerDnsHeader);
    // Node/undici can surface UND_ERR_SOCKET when a peer closes an idle
    // keep-alive socket between short poll loops. Environment workers make
    // frequent tiny requests, so prefer a fresh connection over pooling.
    headers.set("connection", "close");
    return this.fetchImpl(
      `${this.baseUrl}/v1/environments/${encodeURIComponent(this.options.environmentId)}${path}`,
      { ...init, headers },
    );
  }

  private async requestWithSocketRetry(
    path: string,
    init: RequestInit,
    workerId: string,
  ): Promise<Response> {
    try {
      return await this.request(path, init, workerId);
    } catch (error) {
      if (!isTransientSocketError(error)) throw error;
      return this.request(path, init, workerId);
    }
  }
}

async function assertOk(response: Response): Promise<void> {
  if (response.ok) return;
  const body = await response.text();
  throw new Error(
    `Environment work request failed (${response.status}): ${body.slice(0, 500)}`,
  );
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, Math.floor(value)));
}

function isTransientSocketError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const cause = (error as Error & { cause?: unknown }).cause;
  if (!(cause instanceof Error)) return false;
  const code = (cause as Error & { code?: unknown }).code;
  return error.message === "fetch failed" &&
    (code === "UND_ERR_SOCKET" ||
      code === "ECONNRESET" ||
      code === "EPIPE" ||
      code === "ETIMEDOUT");
}
