import type { ArtifactBundleManifest } from "../generated/api-types.js";
import type { Client } from "../client.js";
import { parseSSE } from "../sse.js";
import type {
  ContentBlock,
  ArtifactPreviewGrant,
  ListSessionResponseFeedbackResponse,
  PaginatedResponse,
  SessionResponseFeedback,
  SessionResponseFeedbackInput,
  SessionEvent,
  SessionFileQuota,
  SessionResource,
  SessionThread,
  SessionStatus,
  SessionSummary,
  StoredEvent,
  Trajectory,
} from "../types.js";

export type SessionAgentReference = string | { id: string; version?: number };

export type SessionResourceInput =
  | {
      type: "file";
      file_id: string;
      mount_path?: string;
    }
  | {
      type: "memory_store";
      memory_store_id: string;
      mount_path?: string;
      access?: "read_write" | "read_only";
      instructions?: string;
    }
  | {
      type: "paperless_document";
      connection_id: string;
      document_id: number;
      version_id: number;
      variant: "original" | "archive";
      mount_path?: string;
      /** Reject the bind with HTTP 409 if the selected variant changed after browsing. */
      expected_checksum?: string;
    }
  | {
      type: "github_repository" | "github_repo";
      url?: string;
      repo_url?: string;
      mount_path?: string;
      authorization_token?: string;
      checkout?: { type?: string; name?: string; sha?: string };
    }
  | {
      type: "env" | "env_secret";
      name: string;
      value: string;
    };

export interface CreateSessionInput {
  /** Sessions default to private. Workspace visibility is not supported yet. */
  visibility?: "private";
  agent: SessionAgentReference;
  /** Require the Agent to be active when creating a new Session, even when selecting a historical version. */
  require_active_agent?: boolean;
  environment_id?: string;
  environment?: string | { id: string };
  app_id?: string;
  title?: string;
  metadata?: Record<string, unknown> & { output_delivery?: SessionOutputDeliveryPolicy | null };
  vault_ids?: string[];
  resources?: SessionResourceInput[];
}

export interface CreateSessionOptions {
  /** Deduplicates session creation on deployments with idempotency storage. */
  idempotencyKey?: string;
}

export interface CreateSessionBranchResponse extends SessionSummary {
  branch: { source_session_id: string; source_response_seq: number; artifact_ids?: string[]; saved_artifact_ids?: string[]; saved_artifact_id?: string };
}

export interface SetSessionIterationBaselineResponse {
  session_id: string;
  baseline: { baseline_id: string; artifact_id: string; saved_artifact_id?: string };
}

export interface SessionBranchSummary {
  id: string;
  title: string;
  status: SessionStatus;
  source_response_seq: number;
  created_at: string;
}

/** The five user event types accepted by POST /sessions/:id/events. */
export type SessionUserEvent = Extract<SessionEvent, { type: `user.${string}` }>;

export interface ListPendingSessionEventsOptions {
  session_thread_id?: string;
  include_cancelled?: boolean;
}

/** Queued user events, not a list of tool approvals or custom tool actions. */
export interface PendingSessionEvent {
  pending_seq: number;
  enqueued_at: number;
  session_thread_id: string;
  type: SessionUserEvent["type"];
  event_id: string;
  cancelled_at: number | null;
  data: SessionUserEvent | { _parse_error: string; _raw_preview: string };
}

export interface SessionOutput {
  filename: string;
  size_bytes: number;
  uploaded_at: string;
  media_type: string;
}

export interface ListSessionOutputsResponse {
  data: SessionOutput[];
  artifacts?: CollectedSessionArtifact[];
  collection?: SessionOutputCollection;
  deliveries?: SessionArtifactDelivery[];
  has_more: false;
  session_outputs: {
    mode: "mounted" | "synchronized" | "collectable" | "unsupported" | "unknown";
    path?: string;
    workspace_path?: string;
    delivery_policy?: Required<SessionOutputDeliveryPolicy>;
  };
}

export interface CollectedSessionArtifact {
  kind?: "bundle";
  bundle?: ArtifactBundleManifest;
  id: string;
  filename: string;
  relative_path: string;
  size_bytes: number;
  sha256: string;
  sandbox_generation: number;
  collection_status: "complete";
  collected_at?: string;
  expires_at?: string;
}

export interface SessionOutputCollection {
  status: "running" | "complete" | "partial" | "failed";
  reason: "manual" | "turn-complete" | "teardown";
  started_at: string;
  finished_at?: string;
  observed_ms: number;
  sandbox_generation: number;
  sandbox_unavailable: boolean;
  attempt: number;
  limits: { max_files: number; max_total_bytes: number; max_file_bytes: number; timeout_ms: number; retries: number };
  discovered_count: number;
  discovered_bytes: number;
  collected_count: number;
  collected_bytes: number;
  files: Array<{ relative_path: string; size_bytes: number; status: "complete" | "failed" | "skipped"; attempts: number; artifact_id?: string; error?: string }>;
  error?: string;
}

export interface SessionOutputDeliveryPolicy {
  /** Omit to keep directory collection for existing deployments. */
  mode?: "manual" | "declared" | "directory";
  /** Expected workspace paths, declared by the calling workflow. Up to 20. */
  expected_paths?: string[];
}

export interface SessionArtifactDelivery {
  kind?: "bundle";
  response_seq: number;
  path: string;
  size_bytes?: number;
  artifact_id?: string;
  error?: string;
  declared: boolean;
  sandbox_available: boolean;
}

export interface CollectSessionOutputInput {
  relative_path: string;
  /** Workspace-relative paths can address files outside the default outputs directory. */
  scope?: "workspace" | "outputs";
  /** Collect a workspace file candidate or declared Bundle recorded for this response. */
  response_seq?: number;
  /** Attach an explicitly selected workspace path to a reply without a candidate. */
  attach_to_response_seq?: number;
}

export interface PublishSessionArtifactInput {
  artifact_id: string;
  connection_id: string;
  mode: "create";
  title?: string;
  tags?: number[];
  document_type?: number;
  /** Paperless upload maps numeric custom field IDs to values. */
  custom_fields?: Record<string, string | number | boolean>;
  /** Explicit retry only after a known terminal failure. */
  retry?: boolean;
}
export interface SessionArtifactPublication {
  id: string;
  artifact_id: string;
  connection_id: string;
  mode: "create";
  status: "reconciling" | "pending" | "succeeded" | "failed" | "integrity_failed";
  task_id: string | null;
  document_id: number | null;
  document_url: string | null;
  error: string | null;
  created_at: number;
  updated_at: number;
}

export interface DownloadSessionOutputOptions {
  signal?: AbortSignal;
}

export interface UpdateSessionInput {
  title?: string;
  metadata?: Record<string, unknown> & { output_delivery?: SessionOutputDeliveryPolicy | null };
}

export interface ShareSessionResponseInput {
  channel: "email" | "slack" | "teams";
  smtp_config_id?: string;
  email_recipients?: string[];
  endpoint_id?: string;
}

export type AddSessionResourceInput = Extract<
  SessionResourceInput,
  { type: "file" | "memory_store" | "paperless_document" }
>;

export type UpdateSessionResourceInput = SessionResource;

export interface ListSessionsOptions {
  agent_id?: string;
  /** Multiple Agent ids; when supplied this takes precedence over agent_id. */
  agent_ids?: string[];
  status?: SessionStatus;
  q?: string;
  created_after?: string;
  created_before?: string;
  include_archived?: boolean;
  /** Requires workspace administrator access. */
  include_ask_oma?: boolean;
  /** Requires workspace administrator access. */
  ask_oma_only?: boolean;
  page?: string;
  limit?: number;
  cursor?: string;
}

export interface ChatOptions {
  signal?: AbortSignal;
}

export interface ChatCompleteOptions extends ChatOptions {
  /** Called once per chunk event so callers can render incrementally
   *  without iterating the full stream themselves. Receives the same
   *  delta strings the server emitted. */
  onText?: (delta: string) => void;
  onThinking?: (delta: string) => void;
}

/** Aggregated result of a `chatComplete()` call — the assembled
 *  assistant text + every thinking block + every tool call/result
 *  that landed during the turn. Useful when you don't need
 *  token-level rendering but want a structured turn summary. */
export interface ChatCompleteResult {
  text: string;
  thinking: string[];
  toolCalls: Array<{ id: string; name: string; input: Record<string, unknown> }>;
  toolResults: Array<{ tool_use_id: string; content: string | ContentBlock[]; is_error?: boolean }>;
  events: SessionEvent[];
}

export interface TailOptions {
  signal?: AbortSignal;
  /** Resume from a specific seq (server-side). Sent as `Last-Event-ID`
   *  per the SSE-native resume contract; presence of this option causes
   *  history > seq to replay before live events stream in, regardless of
   *  the `replay` flag below. */
  after_seq?: number;
  /** Comma-list of OMA extension buckets to admit. Default `["chunks"]`
   *  preserves the SDK's historical behavior (token-level chunks +
   *  session.warning + system.user_message_* etc.) so existing callers
   *  keep getting everything they used to. Pass `[]` for strict
   *  Anthropic-spec event types only. */
  include?: string[];
  /** Replay full persisted history before tailing. Default `true` to
   *  preserve historical SDK behavior (the server-side default is the
   *  opposite — Anthropic-spec-aligned no-replay). Pass `false` to
   *  match Anthropic's open-then-list-then-dedupe pattern. */
  replay?: boolean;
}

export interface ListEventsOptions {
  limit?: number;
  order?: "asc" | "desc";
  after_seq?: number;
}

/**
 * `oma.sessions` — create, list, drive, and read sessions.
 *
 *     for await (const ev of oma.sessions.chat(id, "Hello")) {
 *       if (ev.type === "agent.message_chunk") process.stdout.write(ev.delta);
 *     }
 *
 *     const reply = await oma.sessions.chatComplete(id, "Hello");
 *     console.log(reply.text);
 *
 *     for await (const ev of oma.sessions.tail(id)) { ... }   // never closes
 */
export class SessionsResource {
  readonly resources: SessionResourcesResource;
  readonly threads: SessionThreadsResource;
  readonly outputs: SessionOutputsResource;

  constructor(private readonly client: Client) {
    this.resources = new SessionResourcesResource(client);
    this.threads = new SessionThreadsResource(client);
    this.outputs = new SessionOutputsResource(client);
  }

  async list(opts: ListSessionsOptions = {}): Promise<PaginatedResponse<SessionSummary>> {
    const { agent_ids, ...query } = opts;
    return this.client.request<PaginatedResponse<SessionSummary>>(
      "GET",
      "/v1/sessions",
      { query: { ...query, agent_ids: agent_ids?.join(",") } },
    );
  }

  async get(sessionId: string): Promise<SessionSummary> {
    return this.client.request<SessionSummary>("GET", `/v1/sessions/${sessionId}`);
  }

  /** Return authoritative on-premise Node input-file usage and quota limits. */
  async fileQuota(sessionId: string): Promise<SessionFileQuota> {
    return this.client.request<SessionFileQuota>("GET", `/v1/sessions/${sessionId}/file-quota`);
  }

  async create(input: CreateSessionInput, opts: CreateSessionOptions = {}): Promise<SessionSummary> {
    return this.client.request<SessionSummary>("POST", "/v1/sessions", {
      body: input,
      headers: opts.idempotencyKey !== undefined ? { "Idempotency-Key": opts.idempotencyKey } : undefined,
    });
  }

  /** Create an independent Session Branch from a completed assistant response. */
  async createBranch(sessionId: string, responseSeq: number, options: { artifactIds?: string[]; savedArtifactIds?: string[]; savedArtifactId?: string } = {}): Promise<CreateSessionBranchResponse> {
    return this.client.request<CreateSessionBranchResponse>("POST", `/v1/sessions/${encodeURIComponent(sessionId)}/branches`, {
      body: { response_seq: responseSeq, ...(options.artifactIds ? { artifact_ids: options.artifactIds } : {}),
        ...(options.savedArtifactIds ? { saved_artifact_ids: options.savedArtifactIds } : options.savedArtifactId ? { saved_artifact_ids: [options.savedArtifactId] } : {}) },
    });
  }

  /** Select a collected output or authorized Saved Artifact for the next clean iteration of this Session. */
  async setIterationBaseline(sessionId: string, input: { artifactId: string } | { savedArtifactId: string }): Promise<SetSessionIterationBaselineResponse> {
    return this.client.request("PUT", `/v1/sessions/${encodeURIComponent(sessionId)}/iteration-baseline`, {
      body: "artifactId" in input ? { artifact_id: input.artifactId } : { saved_artifact_id: input.savedArtifactId },
    });
  }

  /** Find completed responses and the authenticated caller's feedback. */
  async listResponseFeedback(sessionId: string): Promise<ListSessionResponseFeedbackResponse> {
    return this.client.request("GET", `/v1/sessions/${encodeURIComponent(sessionId)}/response-feedback`);
  }

  /** Create or edit the caller's feedback for a completed response. */
  async setResponseFeedback(
    sessionId: string,
    responseSeq: number,
    input: SessionResponseFeedbackInput,
  ): Promise<SessionResponseFeedback> {
    return this.client.request("PUT", `/v1/sessions/${encodeURIComponent(sessionId)}/response-feedback/${responseSeq}`, { body: input });
  }

  /** List readable child branches, optionally for one source response. */
  async branches(sessionId: string, responseSeq?: number): Promise<{ data: SessionBranchSummary[] }> {
    return this.client.request("GET", `/v1/sessions/${encodeURIComponent(sessionId)}/branches`, {
      query: { response_seq: responseSeq },
    });
  }

  async update(sessionId: string, input: UpdateSessionInput): Promise<SessionSummary> {
    return this.client.request<SessionSummary>("POST", `/v1/sessions/${sessionId}`, { body: input });
  }

  async archive(sessionId: string): Promise<void> {
    await this.client.request("POST", `/v1/sessions/${sessionId}/archive`);
  }

  async delete(sessionId: string): Promise<void> {
    await this.client.request("DELETE", `/v1/sessions/${sessionId}`);
  }

  /** Paginated JSON event log. For a read-only shared Session, pages contain
   * only text messages and may be empty even when next_page is present.
   * Use chat or tail for live streams on Sessions you can operate. */
  async events(sessionId: string, opts: ListEventsOptions = {}): Promise<PaginatedResponse<StoredEvent>> {
    return this.client.request<PaginatedResponse<StoredEvent>>(
      "GET",
      `/v1/sessions/${sessionId}/events`,
      { query: { limit: opts.limit ?? 100, order: opts.order ?? "asc", after_seq: opts.after_seq } },
    );
  }

  /** Submit user messages, confirmations, custom tool results or outcome definitions.
   * A 202 response confirms acceptance; it does not confirm turn completion. */
  async sendEvents(sessionId: string, events: SessionUserEvent[]): Promise<void> {
    await this.client.request<void>("POST", `/v1/sessions/${sessionId}/events`, {
      body: { events },
    });
  }

  /** Queued, unconsumed user events. Node currently returns an empty page;
   * inspect stop_reason and the event log to discover required actions. */
  async pending(sessionId: string, opts: ListPendingSessionEventsOptions = {}): Promise<PaginatedResponse<PendingSessionEvent>> {
    return this.client.request("GET", `/v1/sessions/${sessionId}/pending`, { query: { ...opts } });
  }

  /** Read the versioned event trajectory and frozen configuration snapshots. */
  async trajectory(sessionId: string): Promise<Trajectory> {
    return this.client.request("GET", `/v1/sessions/${sessionId}/trajectory`);
  }

  /**
   * Fire-and-forget user message. The server returns 202; subscribe
   * separately via `tail()` if you want the response. Use `chat()` for
   * the common "post + stream the reply in one call" pattern.
   */
  async message(sessionId: string, content: string | ContentBlock[]): Promise<void> {
    const blocks: ContentBlock[] = typeof content === "string"
      ? [{ type: "text", text: content }]
      : content;
    await this.sendEvents(sessionId, [{ type: "user.message", content: blocks }]);
  }

  /**
   * Chatbot one-shot: post a user turn AND stream the response in one
   * HTTP call. The async iterator yields every event of THIS turn —
   * lifecycle events (status_running / status_idle), live chunks
   * (agent.message_chunk / agent.thinking_chunk / agent.tool_use_input_chunk),
   * canonical events (agent.message / agent.thinking / agent.tool_use),
   * tool results, and any session.warning. Iteration ends when the
   * server closes the stream (on the first session.status_idle).
   *
   * ACP local-runtime sessions reject this convenience endpoint with 409;
   * use message() or sendEvents() plus tail() for those sessions.
   *
   * Discriminated union: switch on `event.type` for type-safe access
   * to fields like `event.delta` (chunks) or `event.content`
   * (canonical message).
   */
  async *chat(
    sessionId: string,
    content: string | ContentBlock[],
    opts: ChatOptions = {},
  ): AsyncIterable<SessionEvent> {
    const blocks: ContentBlock[] = typeof content === "string"
      ? [{ type: "text", text: content }]
      : content;
    const res = await this.client.raw("POST", `/v1/sessions/${sessionId}/messages`, {
      body: JSON.stringify({ content: blocks }),
      headers: { "content-type": "application/json", accept: "text/event-stream" },
      signal: opts.signal,
    });
    yield* parseSSE<SessionEvent>(res, opts.signal);
  }

  /**
   * Convenience over `chat()` — accumulates the stream into a
   * structured summary. Calls `onText` / `onThinking` per chunk if
   * provided (useful for incremental rendering without writing the
   * iterator boilerplate). Resolves when the turn finishes.
   */
  async chatComplete(
    sessionId: string,
    content: string | ContentBlock[],
    opts: ChatCompleteOptions = {},
  ): Promise<ChatCompleteResult> {
    const result: ChatCompleteResult = {
      text: "",
      thinking: [],
      toolCalls: [],
      toolResults: [],
      events: [],
    };
    let activeThinking = "";
    for await (const ev of this.chat(sessionId, content, { signal: opts.signal })) {
      result.events.push(ev);
      switch (ev.type) {
        case "agent.message_chunk":
          result.text += ev.delta;
          opts.onText?.(ev.delta);
          break;
        case "agent.thinking_chunk":
          activeThinking += ev.delta;
          opts.onThinking?.(ev.delta);
          break;
        case "agent.thinking":
          if (activeThinking) {
            result.thinking.push(activeThinking);
            activeThinking = "";
          } else if (ev.text) {
            result.thinking.push(ev.text);
          }
          break;
        case "agent.message": {
          // Canonical text replaces any partial we accumulated for this id.
          const txt = ev.content
            .filter((b): b is { type: "text"; text: string } => b.type === "text")
            .map((b) => b.text)
            .join("");
          if (txt) result.text = txt;
          break;
        }
        case "agent.tool_use":
        case "agent.mcp_tool_use":
        case "agent.custom_tool_use":
          result.toolCalls.push({ id: ev.id, name: ev.name, input: ev.input });
          break;
        case "agent.tool_result":
          result.toolResults.push({ tool_use_id: ev.tool_use_id, content: ev.content });
          break;
        case "agent.mcp_tool_result":
          result.toolResults.push({ tool_use_id: ev.mcp_tool_use_id, content: ev.content, is_error: ev.is_error });
          break;
      }
    }
    return result;
  }

  /**
   * Long-lived event tail. Yields every event the platform broadcasts
   * for this session — past (replayed on connect from the persisted
   * log) and future (live). Never closes on its own; pass an
   * AbortSignal or `break` out of the loop to stop.
   *
   * Defaults preserve historical SDK behavior (`include: ["chunks"]`,
   * `replay: true`) so the OMA-extension chunk events that
   * `chatComplete` and similar consumers depend on keep landing. The
   * server-side default is stricter (Anthropic-spec, no replay, spec
   * event types only) — pass `{ include: [], replay: false }` for that.
   */
  async *tail(sessionId: string, opts: TailOptions = {}): AsyncIterable<SessionEvent> {
    const res = await this.client.raw("GET", `/v1/sessions/${sessionId}/events/stream`, tailRequestOptions(opts));
    yield* parseSSE<SessionEvent>(res, opts.signal);
  }

  /** Send `user.interrupt` to abort the running harness loop. */
  async interrupt(sessionId: string): Promise<void> {
    await this.sendEvents(sessionId, [{ type: "user.interrupt" }]);
  }

  /** Share one completed Agent response through a configured notification channel. */
  async share(sessionId: string, eventSeq: number, input: ShareSessionResponseInput): Promise<{ shared: true }> {
    return this.client.request("POST", `/v1/sessions/${sessionId}/events/${eventSeq}/share`, { body: input });
  }
}

/** Mutable file and memory-store bindings of an existing Session Configuration. */
export class SessionResourcesResource {
  constructor(private readonly client: Client) {}

  async add(sessionId: string, input: AddSessionResourceInput): Promise<SessionResource> {
    return this.client.request<SessionResource>(
      "POST",
      `/v1/sessions/${sessionId}/resources`,
      { body: input },
    );
  }

  async list(sessionId: string): Promise<PaginatedResponse<SessionResource>> {
    return this.client.request<PaginatedResponse<SessionResource>>(
      "GET",
      `/v1/sessions/${sessionId}/resources`,
    );
  }

  async retrieve(sessionId: string, resourceId: string): Promise<SessionResource> {
    return this.client.request<SessionResource>(
      "GET",
      `/v1/sessions/${sessionId}/resources/${resourceId}`,
    );
  }

  async update(
    sessionId: string,
    resourceId: string,
    input: UpdateSessionResourceInput,
  ): Promise<SessionResource> {
    return this.client.request<SessionResource>(
      "POST",
      `/v1/sessions/${sessionId}/resources/${resourceId}`,
      { body: input },
    );
  }

  async delete(sessionId: string, resourceId: string): Promise<void> {
    await this.client.request(
      "DELETE",
      `/v1/sessions/${sessionId}/resources/${resourceId}`,
    );
  }
}

/** Thread-scoped history and streaming within a Session. */
export class SessionThreadsResource {
  constructor(private readonly client: Client) {}

  async list(sessionId: string): Promise<{ data: SessionThread[] }> {
    return this.client.request("GET", `/v1/sessions/${sessionId}/threads`);
  }

  async retrieve(sessionId: string, threadId: string): Promise<SessionThread> {
    return this.client.request("GET", `/v1/sessions/${sessionId}/threads/${threadId}`);
  }

  async archive(sessionId: string, threadId: string): Promise<SessionThread> {
    return this.client.request("POST", `/v1/sessions/${sessionId}/threads/${threadId}/archive`);
  }

  async events(
    sessionId: string,
    threadId: string,
    opts: Pick<ListEventsOptions, "after_seq" | "limit"> = {},
  ): Promise<PaginatedResponse<StoredEvent>> {
    return this.client.request("GET", `/v1/sessions/${sessionId}/threads/${threadId}/events`, {
      query: opts as Record<string, string | number | boolean | undefined>,
    });
  }

  async *tail(sessionId: string, threadId: string, opts: TailOptions = {}): AsyncIterable<SessionEvent> {
    const response = await this.client.raw(
      "GET",
      `/v1/sessions/${sessionId}/threads/${threadId}/events/stream`,
      tailRequestOptions(opts),
    );
    yield* parseSSE<SessionEvent>(response, opts.signal);
  }
}

/** Session-generated output artifacts, with runtime capability metadata. */
export class SessionOutputsResource {
  constructor(private readonly client: Client) {}

  async list(sessionId: string): Promise<ListSessionOutputsResponse> {
    return this.client.request("GET", `/v1/sessions/${sessionId}/outputs`);
  }

  /** Collect one regular file from a live external Session sandbox. */
  async collect(sessionId: string, input: CollectSessionOutputInput): Promise<CollectedSessionArtifact> {
    return this.client.request("POST", `/v1/sessions/${sessionId}/outputs/collect`, { body: input });
  }

  /** Publish one complete artifact as a new Paperless document. */
  async publish(sessionId: string, input: PublishSessionArtifactInput): Promise<SessionArtifactPublication> {
    return this.client.request("POST", `/v1/sessions/${sessionId}/outputs/publications`, { body: input });
  }

  async listPublications(sessionId: string): Promise<{ data: SessionArtifactPublication[] }> {
    return this.client.request("GET", `/v1/sessions/${sessionId}/outputs/publications`);
  }

  /** Reconcile pending/uncertain uploads with destination tasks, including a lost task UUID.
   * An absent or ambiguous task stays reconciling; retry is safe only after a known failure.
   */
  async retrievePublication(sessionId: string, publicationId: string): Promise<SessionArtifactPublication> {
    return this.client.request("GET", `/v1/sessions/${sessionId}/outputs/publications/${encodeURIComponent(publicationId)}`);
  }

  /** Scan and collect the declared output directory within configured limits. Repeating this retries failures. */
  async collectDirectory(sessionId: string): Promise<SessionOutputCollection> {
    return this.client.request("POST", `/v1/sessions/${sessionId}/outputs/collect-directory`, { body: {} });
  }

  /** Stream a completed artifact; binary bytes are never encoded in JSON. */
  async downloadArtifact(sessionId: string, artifactId: string, opts: DownloadSessionOutputOptions = {}): Promise<Response> {
    return this.client.raw("GET", `/v1/sessions/${sessionId}/outputs/artifacts/${encodeURIComponent(artifactId)}`, { signal: opts.signal });
  }

  /** Issue a short-lived preview URL for a readable collected HTML or ZIP output. */
  async previewArtifact(sessionId: string, artifactId: string): Promise<ArtifactPreviewGrant> {
    return this.client.request("POST", `/v1/sessions/${encodeURIComponent(sessionId)}/outputs/artifacts/${encodeURIComponent(artifactId)}/preview`, { body: {} });
  }

  /** Return the binary response, preserving content type and disposition. */
  async download(sessionId: string, filename: string, opts: DownloadSessionOutputOptions = {}): Promise<Response> {
    return this.client.raw("GET", `/v1/sessions/${sessionId}/outputs/${encodeURIComponent(filename)}`, { signal: opts.signal });
  }
}

/** Root and thread tails share exactly the same replay/resume contract. */
function tailRequestOptions(opts: TailOptions) {
  const include = opts.include ?? ["chunks"];
  const query: Record<string, string | number | boolean | undefined> = {};
  if (include.length > 0) query.include = include.join(",");
  if (opts.replay ?? true) query.replay = 1;
  const headers: Record<string, string> = { accept: "text/event-stream" };
  if (opts.after_seq !== undefined) headers["Last-Event-ID"] = String(opts.after_seq);
  return { headers, query: Object.keys(query).length > 0 ? query : undefined, signal: opts.signal };
}
