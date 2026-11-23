// Sessions routes — runtime-agnostic mount over the SessionRouter.
//
// CF wires SessionRouter = CfSessionRouter (DO RPC); Node wires
// SessionRouter = NodeSessionRouter (in-process registry + SQL log +
// hub). Routes here never know about SessionDO bindings, R2, or
// node:fs — those concerns live in the runtime adapters and the
// optional CF-only callbacks in `deps`.
//
// The complex session-create flow (USAGE_METER gate, GitHub fast-path
// token mint, refreshProviderCredentialsForSession, R2 file copy on
// resource attach, R2 outputs cascade-delete) is plumbed through
// optional `deps.lifecycle` hooks so the package can stay environment-
// neutral while preserving CF wire shape.

import { Hono } from "hono";
import { nanoid } from "nanoid";
import type { Context } from "hono";
import {
  generateFileId,
  generateEventId,
  guessSessionOutputMime,
  SkillBindingError,
  assertFixedSkillBindings,
  normalizeSkillBindings,
} from "@open-managed-agents/shared";
import type {
  AgentConfig,
  ContentBlock,
  CredentialConfig,
  EnvironmentConfig,
  SessionEvent,
  SessionResource,
  UserMessageEvent,
} from "@open-managed-agents/shared";
import type { ArtifactBundleManifest, SessionFileQuota } from "@open-managed-agents/api-types";
import {
  type SessionRow,
  SessionArchivedError,
  SessionMemoryStoreMaxExceededError,
  SessionNotFoundError,
  SessionResourceMaxExceededError,
  SessionResourceNotFoundError,
} from "@open-managed-agents/sessions-store";
import type { SessionRouter, SessionInitParams } from "@open-managed-agents/session-runtime";
import type { RouteServicesArg } from "../types";
import { resolveServices } from "../types";
import { redactMcpServers } from "../agents/index";

interface Vars {
  Variables: { tenant_id: string; user_id?: string; auth_actor?: { type: "user" | "api_key"; id: string } };
}

const ALLOWED_EVENT_TYPES = new Set<string>([
  "user.message",
  "user.interrupt",
  "user.tool_confirmation",
  "user.custom_tool_result",
  "user.define_outcome",
]);

interface BlobObjectListing {
  filename: string;
  size_bytes: number;
  uploaded_at: string;
  media_type: string;
}

export interface CollectedSessionArtifact {
  id: string;
  kind?: "file" | "bundle";
  bundle?: ArtifactBundleManifest;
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

export function isWorkspaceArtifactRelativePath(path: unknown): path is string {
  return typeof path === "string" && path.length > 0 && path.length <= 512 && !/[\\\x00-\x1f\x7f]/.test(path)
    && path.split("/").every((part) => part.length > 0 && !part.startsWith(".") && part !== "node_modules" && part !== "__pycache__")
    && path !== "__oma_inventory__" && !/^session\/(uploads|resources)(\/|$)/.test(path);
}

export function validExpectedArtifactPaths(paths: unknown): paths is string[] {
  return Array.isArray(paths) && paths.length <= 20 && paths.every(isWorkspaceArtifactRelativePath);
}

function outputDeliveryPolicyError(metadata: Record<string, unknown> | undefined): string | undefined {
  const policy = metadata?.output_delivery;
  if (policy === undefined || policy === null) return;
  if (typeof policy !== "object" || Array.isArray(policy)) return "Invalid output_delivery policy";
  const { mode, expected_paths: paths } = policy as Record<string, unknown>;
  if (mode !== undefined && mode !== "manual" && mode !== "declared" && mode !== "directory") {
    return "Invalid output_delivery mode";
  }
  if (paths !== undefined && !validExpectedArtifactPaths(paths)) {
    return "Invalid output_delivery expected_paths";
  }
}

export interface OutputsAdapter {
  /** Listing for GET /v1/sessions/:id/outputs. */
  list(tenantId: string, sessionId: string): Promise<BlobObjectListing[] | null>;
  /** Streaming download for GET /v1/sessions/:id/outputs/:filename. */
  read(
    tenantId: string,
    sessionId: string,
    filename: string,
  ): Promise<{
    body: ReadableStream<Uint8Array> | ArrayBuffer;
    size: number;
    contentType: string;
  } | null>;
  /** Cascade-delete on session DELETE — best-effort. */
  deleteAll(tenantId: string, sessionId: string): Promise<void>;
  listArtifacts?(tenantId: string, sessionId: string): Promise<CollectedSessionArtifact[]>;
  readCollection?(tenantId: string, sessionId: string): Promise<SessionOutputCollection | null>;
  readArtifact?(tenantId: string, sessionId: string, artifactId: string): Promise<(NonNullable<Awaited<ReturnType<OutputsAdapter["read"]>>> & { attachmentFilename?: string }) | null>;
}

export interface SessionLifecycleHooks {
  /** Persist a secret carried by an initial session resource. The value is
   * never included in the session/resource response. */
  persistSessionResourceSecret?: (input: {
    tenantId: string;
    sessionId: string;
    resourceId: string;
    value: string;
  }) => Promise<void>;
  /** Node async execution-plane hook. Called only after the session row and
   *  every initial resource (including cloned files) are durable. */
  onSessionReady?: (input: {
    tenantId: string;
    environmentId: string;
    sessionId: string;
  }) => Promise<unknown>;
  /** Called after a user event is durably accepted by the runtime router. */
  onEventAccepted?: (input: {
    tenantId: string;
    environmentId: string;
    sessionId: string;
    eventType: string;
  }) => Promise<unknown>;
  /** Called before runtime/session deletion so the active lease is fenced. */
  onSessionDeleting?: (input: {
    tenantId: string;
    environmentId: string;
    sessionId: string;
  }) => Promise<unknown>;
  /** Pre-create gate (USAGE_METER.canStartSandbox). Returns null to
   *  proceed; { status, body } to short-circuit. */
  preCreateGate?: (input: {
    tenantId: string;
    agentId: string;
    isLocalRuntime: boolean;
  }) => Promise<{ status: number; body: unknown } | null>;
  /** Refresh provider-tagged credentials for the given vault set + return
   *  any session.warning events to inject. CF: refreshProviderCredentialsForSession.
   *  Node: returns []. */
  refreshSessionCredentials?: (input: {
    tenantId: string;
    agentId: string;
    vaultIds: string[];
  }) => Promise<SessionEvent[]>;
  /** GitHub binding fast-path: per-repo, mint a fresh installation token
   *  + return the matching vault id to attach. */
  githubBindingFastPath?: (input: {
    tenantId: string;
    repoUrl: string;
  }) => Promise<{ token: string; vaultId: string } | null>;
  /** Per-session daily-cap + per-minute rate-limit on session create. */
  preCreateRateLimit?: (input: {
    tenantId: string;
  }) => Promise<{ status: number; body: unknown } | null>;
  /** Best-effort daemon dispose forward (CF RuntimeRoom). Called on DELETE. */
  notifyDaemonDispose?: (input: {
    runtimeId: string;
    sessionId: string;
  }) => Promise<void>;
  /** On-prem/local ACP runtime sessions bypass the isolated sandbox router.
   *  Implementations enqueue work to the selected runtime execution plane. */
  initLocalRuntimeSession?: (input: {
    tenantId: string;
    sessionId: string;
    agentId: string;
    agentSnapshot: AgentConfig;
    branchBaselineRequired?: boolean;
  }) => Promise<void>;
  /** Append a user event to a local-runtime session and forward it as ACP
   *  runtime work. Returning a 4xx/5xx mirrors SessionRouter.appendEvent. */
  appendLocalRuntimeEvent?: (input: {
    tenantId: string;
    sessionId: string;
    agentId: string;
    agentSnapshot: AgentConfig;
    event: SessionEvent;
  }) => Promise<{ status: number; body: string; duplicate?: boolean }>;
  /** Resolve {file_id} ContentBlocks to inline base64 + return mount ids
   *  for the sandbox. CF: reads bytes from FILES_BUCKET. Node: returns
   *  blocks unchanged (file_id resolution lands in the Node port later). */
  resolveFileIds?: (input: {
    tenantId: string;
    blocks: ContentBlock[];
  }) => Promise<{ blocks: ContentBlock[]; mountFileIds: string[] }>;
  /** Copy a file from the global filesBlob into a per-session scope on
   *  POST /v1/sessions resources. CF: R2 copy. Node: filesystem copy
   *  or alias. */
  cloneSessionFile?: (input: {
    tenantId: string;
    sessionId: string;
    sourceFileId: string;
  }) => Promise<{
    fileId: string;
    filename: string;
    mediaType: string;
    sizeBytes: number;
  } | null>;
  fileExists?: (input: {
    tenantId: string;
    fileId: string;
  }) => Promise<boolean>;
  /** Delete a session's blob storage (R2 prefix or local files) on
   *  session DELETE. */
  cascadeDeleteFiles?: (input: {
    tenantId: string;
    sessionId: string;
  }) => Promise<void>;
  /** Promote a sandbox path to a first-class file_id (POST /sessions/:id/files). */
  promoteSandboxFile?: (input: {
    tenantId: string;
    sessionId: string;
    /** The caller that promoted the file; retained as resource ownership. */
    createdBy: { type: "user" | "api_key" | "service" | "system"; id: string };
    sandboxPath: string;
    filename: string;
    mediaType: string;
    downloadable: boolean;
    bytes: ArrayBuffer;
  }) => Promise<unknown>;
}

export interface BranchBaselineFile {
  path: string;
  content: string;
  encoding: "base64";
}

export interface SessionRoutesDeps {
  services: RouteServicesArg;
  /** Node-only durable event-prefix copy used by response branches. */
  copyBranchEventPrefix?: (input: { sourceSessionId: string; branchSessionId: string; responseSeq: number }) => Promise<void>;
  /** Removes branch rows if later bootstrap fails after the prefix was copied. */
  removeBranchEvents?: (input: { branchSessionId: string }) => Promise<void>;
  /** Verify and durably copy selected source outputs before a branch is returned. */
  snapshotBranchOutputs?: (input: { tenantId: string; sourceSessionId: string; branchSessionId: string; artifactIds: string[] }) => Promise<{ artifact_ids: string[] }>;
  /** Authorize and snapshot one Saved Artifact as a branch baseline. */
  snapshotSavedBranchArtifact?: (input: { tenantId: string; actor?: { type: "user"; id: string; name?: string | null; email?: string | null } | { type: "api_key"; id: string; name: string }; branchSessionId: string; artifactId: string }) => Promise<{ artifact_ids: string[] }>;
  /** Read immutable branch input files for first runtime provisioning. */
  readBranchBaseline?: (input: { tenantId: string; sessionId: string }) => Promise<BranchBaselineFile[]>;
  /** Remove any staged baseline when branch creation rolls back or Session is deleted. */
  removeBranchBaseline?: (input: { tenantId: string; sessionId: string }) => Promise<void>;
  /** Snapshot an explicitly selected input for the next clean same-Session iteration. */
  snapshotIterationOutput?: (input: { tenantId: string; sessionId: string; artifactId: string }) => Promise<{ artifact_id: string; baseline_id: string }>;
  snapshotSavedIterationArtifact?: (input: { tenantId: string; actor?: { type: "user"; id: string; name?: string | null; email?: string | null } | { type: "api_key"; id: string; name: string }; sessionId: string; artifactId: string }) => Promise<{ artifact_id: string; baseline_id: string }>;
  readIterationBaseline?: (input: { tenantId: string; sessionId: string }) => Promise<{ baseline_id: string; files: BranchBaselineFile[] } | null>;
  removeIterationBaseline?: (input: { tenantId: string; sessionId: string }) => Promise<void>;
  /** Returns false if any managed or external sandbox generation still exists. */
  iterationSandboxAbsent?: (input: { tenantId: string; environmentId: string; sessionId: string }) => Promise<boolean>;
  getSessionFileQuota?: (input: { tenantId: string; sessionId: string }) => Promise<SessionFileQuota | null>;
  validateSessionFile?: (input: { tenantId: string; sessionId: string; fileId: string; excludeResourceId?: string }) => Promise<string | null>;
  validateSessionFileSet?: (input: { tenantId: string; fileIds: string[] }) => Promise<string | null>;
  validateSessionMessageFiles?: (input: { tenantId: string; sessionId: string; event: SessionEvent }) => Promise<string | null>;
  /** Node-only governed document binding. CF leaves this capability unavailable. */
  resolvePaperlessDocument?: (input: {
    tenantId: string;
    actor?: { type: "user" | "api_key"; id: string };
    resource: { type: "paperless_document"; connection_id: string; document_id: number; version_id: number; variant: "original" | "archive"; mount_path?: string; expected_checksum?: string };
  }) => Promise<SessionResource>;
  /** Optional execution-plane queue lookup. Session status remains unchanged. */
  queuedSessionIds?: (input: {
    tenantId: string;
    sessions: Array<{ id: string; environmentId: string | null }>;
  }) => Promise<Set<string>>;
  /** Optional display-name lookup for the immutable session creator fields. */
  resolveCreatedBy?: (input: {
    tenantId: string;
    type: string;
    id: string;
  }) => Promise<{ name?: string | null; email?: string | null } | null>;
  authorizeSession?: (input: {
    tenantId: string;
    actor: { type: "user" | "api_key"; id: string } | undefined;
    action: "session.create" | "session.update" | "session.archive" | "session.delete";
    createdBy?: { type: string; id: string };
  }) => Promise<boolean>;
  /** See AgentRoutesDeps.anthropicSdkCompat. */
  anthropicSdkCompat?: boolean;
  /** Per-request SessionRouter — CF resolves per-tenant; Node returns
   *  the singleton router built at process start. */
  router: SessionRouter | ((c: Context) => SessionRouter);
  /** Environment lookup for session create. Returns the snapshot the
   *  runtime needs at /init. */
  loadEnvironment?: (input: {
    tenantId: string;
    environmentId: string;
  }) => Promise<EnvironmentConfig | null>;
  /** Default external isolated sandbox for non-local agents when env_id is omitted. */
  loadDefaultEnvironment?: (input: {
    tenantId: string;
  }) => Promise<EnvironmentConfig | null>;
  /** Optional App Catalog ownership guard. */
  apps?: {
    isActive(input: { tenantId: string; appId: string }): Promise<boolean>;
    bindSession?(input: { tenantId: string; appId: string; sessionId: string }): Promise<void>;
  };
  /** Local-runtime sentinel — cloud sessions require explicit env_id. */
  localRuntimeEnvId?: string;
  /** Vault credential bundling for /init. Both runtimes read from
   *  services.credentials but we keep it pluggable for future variants. */
  fetchVaultCredentials?: (input: {
    tenantId: string;
    vaultIds: string[];
  }) => Promise<Array<{ vault_id: string; credentials: CredentialConfig[] }>>;
  /** Outputs surface — CF wraps R2; Node wraps the local FS in
   *  outputsRoot. Null disables /outputs routes. */
  outputs?: OutputsAdapter | null;
  /** On-demand collection is available only for a live external sandbox. */
  collectOutput?: (input: { tenantId: string; sessionId: string; environmentId: string; relativePath: string; workspace?: boolean; responseSeq?: number; attachToResponseSeq?: number }) => Promise<CollectedSessionArtifact>;
  listArtifactDeliveries?: (input: { tenantId: string; sessionId: string; environmentId: string }) => Promise<SessionArtifactDelivery[]>;
  /** Node-only explicit Paperless publication; Session guards still apply. */
  paperlessPublications?: {
    publish(input: { tenantId: string; sessionId: string; actor: { type: "user" | "api_key"; id: string }; body: unknown }): Promise<unknown>;
    list(input: { tenantId: string; sessionId: string; actor: { type: "user" | "api_key"; id: string } }): Promise<unknown>;
    retrieve(input: { tenantId: string; sessionId: string; actor: { type: "user" | "api_key"; id: string }; id: string }): Promise<unknown | null>;
  };
  collectOutputDirectory?: (input: { tenantId: string; sessionId: string; environmentId: string }) => Promise<SessionOutputCollection>;
  /** Describes whether the session's execution runtime can expose the outputs
   *  surface. The Console uses this to distinguish an empty directory from an
   *  unsupported or unreported mount. */
  sessionOutputsCapability?: (input: {
    tenantId: string;
    session: { environment_id?: string | null; environment_snapshot?: EnvironmentConfig | null; metadata?: Record<string, unknown> | null };
  }) => Promise<{
    mode: "mounted" | "synchronized" | "collectable" | "unsupported" | "unknown";
    path?: string;
    workspace_path?: string;
    delivery_policy?: { mode: "manual" | "declared" | "directory"; expected_paths: string[] };
  }>;
  /** Optional debug-token gate for POST /v1/sessions/:id/__debug_recovery__.
   *  When unset the route 404s. */
  debugRecoveryToken?: string;
  /** CF lifecycle hooks (USAGE_METER, refresh, fast-path, etc.). All
   *  optional — Node leaves them undefined and the package degrades
   *  gracefully (no-op). */
  lifecycle?: SessionLifecycleHooks;
  /** Lets runtime-owned sessions stay invisible to ordinary session APIs. */
  isSessionVisible?: (input: { tenantId: string; sessionId: string; session: SessionRow }) => Promise<boolean>;
  /** Human workspace administrators may inspect Ask OMA sessions for support. */
  canViewAskOmaSessions?: (input: { tenantId: string; actor: { type: "user" | "api_key"; id: string } | undefined }) => Promise<boolean>;
  /** Optional ingress dedupe for Session creation. Omitted by existing CF deployments. */
  createIdempotency?: {
    get(input: { tenantId: string; operation: string; key: string }): Promise<{ request_fingerprint: string; resource_id: string | null; response_status: number | null; response: unknown | null } | null>;
    begin(input: { tenantId: string; operation: string; key: string; fingerprint: string }): Promise<"created" | "exists">;
    complete(input: { tenantId: string; operation: string; key: string; resourceType: string; resourceId: string; responseStatus: number; response: unknown }): Promise<void>;
    abandon?(input: { tenantId: string; operation: string; key: string }): Promise<void>;
  };
}

function resolveRouter(
  arg: SessionRouter | ((c: Context) => SessionRouter),
  c: Context,
): SessionRouter {
  return typeof arg === "function" ? arg(c) : arg;
}

function mapSessionError(c: Context, err: unknown): Response {
  if (err instanceof SkillBindingError) return c.json({ error: err.message, code: err.code }, 422);
  if (err instanceof SessionNotFoundError) return c.json({ error: "Session not found" }, 404);
  if (err instanceof SessionResourceNotFoundError) return c.json({ error: "Resource not found" }, 404);
  if (err instanceof SessionArchivedError) return c.json({ error: err.message }, 409);
  if (err instanceof SessionResourceMaxExceededError) return c.json({ error: err.message }, 400);
  if (err instanceof SessionMemoryStoreMaxExceededError) return c.json({ error: err.message }, 422);
  throw err;
}

function snapshotToSessionAgent(
  agentId: string,
  snapshot: AgentConfig | null,
): Record<string, unknown> {
  if (!snapshot) {
    return {
      type: "agent",
      id: agentId,
      version: 1,
      name: "",
      model: { id: "", speed: "standard" },
      description: null,
      system: null,
      tools: [],
      skills: [],
      mcp_servers: [],
      multiagent: null,
    };
  }
  const {
    aux_model: _a,
    harness,
    runtime_binding: _rb,
    appendable_prompts: _ap,
    callable_agents,
    archived_at: _ar,
    created_at: _ca,
    updated_at: _ua,
    metadata: _md,
    model: _model,
    name: _name,
    description: _description,
    system: _system,
    tools: _tools,
    skills: _skills,
    mcp_servers: _mcpServers,
    ...rest
  } = snapshot;
  const multiagent = (callable_agents ?? []).length > 0
    ? {
        type: "coordinator" as const,
        agents: (callable_agents ?? []).map((c) => ({
          type: "agent" as const,
          id: c.id,
          version: c.version ?? 1,
        })),
      }
    : null;
  return {
    ...rest,
    type: "agent" as const,
    id: agentId,
    version: snapshot.version ?? 1,
    harness: harness ?? "default",
    name: snapshot.name ?? "",
    model:
      !snapshot.model || typeof snapshot.model === "string"
        ? { id: snapshot.model ?? "", speed: "standard" as const }
        : { id: snapshot.model.id, speed: snapshot.model.speed ?? "standard" },
    description: snapshot.description ?? null,
    system: snapshot.system ?? null,
    tools: snapshot.tools ?? [],
    skills: snapshot.skills ?? [],
    mcp_servers: redactMcpServers(snapshot.mcp_servers) ?? [],
    multiagent,
  };
}

function isAskOmaSession(row: { metadata?: Record<string, unknown> | null }): boolean {
  const metadata = row.metadata;
  return metadata?.internal === true && (
    metadata.ask_oma_diagnostic === true
    || metadata.ask_oma_builder === true
    || metadata.ask_oma_read === "explain"
    || metadata.ask_oma_read === "inspect"
  );
}

/** Session detail visibility also applies when another route reads its outputs. */
export async function canReadSession(
  deps: Pick<SessionRoutesDeps, "isSessionVisible" | "canViewAskOmaSessions">,
  session: SessionRow,
  actor: Vars["Variables"]["auth_actor"],
): Promise<boolean> {
  const tenantId = session.tenant_id;
  if (isAskOmaSession(session) && await deps.canViewAskOmaSessions?.({ tenantId, actor })) return true;
  return await deps.isSessionVisible?.({ tenantId, sessionId: session.id, session }) ?? true;
}

function toApiSession(row: {
  id: string;
  tenant_id?: string;
  agent_id: string;
  agent_snapshot?: AgentConfig | null;
  environment_id?: string;
  environment_snapshot?: EnvironmentConfig | null;
  title?: string | null;
  vault_ids?: string[] | null;
  metadata?: Record<string, unknown> | null;
  created_by_type?: string | null;
  created_by_id?: string | null;
  status: string;
  created_at: string;
  updated_at?: string | null;
  archived_at?: string | null;
  terminated_at?: string | null;
}): Record<string, unknown> {
  const {
    tenant_id: _t,
    agent_id,
    agent_snapshot,
    environment_snapshot: _es,
    title,
    vault_ids,
    metadata,
    created_by_type,
    created_by_id,
    ...rest
  } = row;
  const createdMs = Date.parse(row.created_at);
  const terminatedMs = row.terminated_at ? Date.parse(row.terminated_at) : null;
  const refMs = terminatedMs ?? Date.now();
  const durationSeconds = Number.isFinite(createdMs)
    ? Math.max(0, Math.round((refMs - createdMs) / 1000))
    : undefined;
  return {
    ...rest,
    type: "session" as const,
    title: title ?? null,
    agent_id,
    agent: snapshotToSessionAgent(agent_id, agent_snapshot ?? null),
    vault_ids: vault_ids ?? [],
    metadata: metadata ?? {},
    created_by: created_by_type && created_by_id ? {
      type: created_by_type,
      id: created_by_id,
      name: created_by_type === "system" && created_by_id === "oma_platform" ? "OMA Platform"
        : created_by_type === "system" && /^node-\d+$/.test(created_by_id) ? "OMA Scheduler" : created_by_id,
    } : undefined,
    resources: [] as unknown[],
    outcome_evaluations: [] as unknown[],
    usage: {} as Record<string, unknown>,
    stats: durationSeconds !== undefined ? { duration_seconds: durationSeconds } : {},
  };
}

async function toApiSessionWithCreator(
  row: Parameters<typeof toApiSession>[0],
  deps: SessionRoutesDeps,
  tenantId: string,
  creatorCache: Map<string, Promise<{ name?: string | null; email?: string | null } | null>>,
): Promise<Record<string, unknown>> {
  const session = toApiSession(row);
  const creator = session.created_by as { type: string; id: string; name?: string; email?: string } | undefined;
  if (!creator || !deps.resolveCreatedBy) return session;
  const key = `${tenantId}:${creator.type}:${creator.id}`;
  let lookup = creatorCache.get(key);
  if (!lookup) {
    lookup = deps.resolveCreatedBy({ tenantId, type: creator.type, id: creator.id }).catch(() => null);
    creatorCache.set(key, lookup);
  }
  const details = await lookup;
  if (!details) return session;
  const name = details.name?.trim() || details.email?.trim() || creator.name || creator.id;
  return {
    ...session,
    created_by: {
      ...creator,
      name,
      ...(details.email?.trim() ? { email: details.email.trim() } : {}),
    },
  };
}

export function buildSessionRoutes(deps: SessionRoutesDeps) {
  const app = new Hono<Vars>();
  const creatorCache = new Map<string, Promise<{ name?: string | null; email?: string | null } | null>>();
  const authorizationError = (action: "session.create" | "session.update" | "session.archive" | "session.delete") => ({
    error: {
      code: "resource_not_owned",
      message: action === "session.delete"
        ? "Only the creator or a workspace Admin or Owner can delete this session."
        : action === "session.update" || action === "session.archive"
          ? "Only the creator or a workspace Operator, Admin, or Owner can update this session."
          : "You do not have permission to create sessions in this workspace.",
      resource_type: "session",
      action: action.slice("session.".length),
    },
  });
  const requireVisible = async (c: Context, next: () => Promise<void>) => {
    const services = resolveServices(deps.services, c);
    const session = await services.sessions.get({ tenantId: c.var.tenant_id, sessionId: c.req.param("id")! });
    if (!session || !await canReadSession(deps, session, c.var.auth_actor)) {
      return c.json({ error: "Session not found" }, 404);
    }
    await next();
  };
  // This guard precedes every parameterized endpoint. Internal callers use
  // services/router directly, never the public Session routes.
  app.use("/:id", requireVisible);
  app.use("/:id/*", requireVisible);
  const requireWriteAccess = async (c: Context, next: () => Promise<void>) => {
    if (c.req.method === "GET" || !deps.authorizeSession) return next();
    const services = resolveServices(deps.services, c);
    const tenantId = c.var.tenant_id;
    const sessionId = c.req.param("id")!;
    const session = await services.sessions.get({ tenantId, sessionId });
    if (!session) return c.json({ error: "Session not found" }, 404);
    if (isAskOmaSession(session)) {
      return c.json({ error: "Ask OMA sessions are preserved as diagnostic evidence. Archive the activity instead." }, 403);
    }
    // Deleting a resource under a session mutates that session but does not
    // delete the session itself. Keep it within Operator's update authority.
    const action = c.req.method === "DELETE" && c.req.path.endsWith(`/sessions/${sessionId}`)
      ? "session.delete"
      : "session.update";
    const allowed = await deps.authorizeSession({
      tenantId,
      actor: c.var.auth_actor,
      action,
      createdBy: {
        type: session.created_by_type ?? "system",
        id: session.created_by_id ?? "legacy",
      },
    });
    if (!allowed) return c.json(authorizationError(action), 403);
    await next();
  };
  // Covers mutable subresources too: event append, file promotion, and
  // session-resource attach/update/delete follow the Session owner's policy.
  app.use("/:id", requireWriteAccess);
  app.use("/:id/*", requireWriteAccess);

  // ── Create ────────────────────────────────────────────────────────────
  app.post("/", async (c) => {
    const services = resolveServices(deps.services, c);
    const router = resolveRouter(deps.router, c);
    const t = c.var.tenant_id;

    if (deps.lifecycle?.preCreateRateLimit) {
      const r = await deps.lifecycle.preCreateRateLimit({ tenantId: t });
      if (r) return c.json(r.body as object, r.status as 429);
    }

    const body = await c.req.json<{
      agent: string | { id: string; version?: number };
      require_active_agent?: boolean;
      environment_id?: string;
      environment?: string | { id: string };
      title?: string;
      metadata?: Record<string, unknown>;
      app_id?: string;
      vault_ids?: string[];
      resources?: Array<{
        type: "file" | "memory_store" | "github_repository" | "github_repo" | "env" | "env_secret" | "paperless_document";
        connection_id?: string;
        document_id?: number;
        version_id?: number;
        variant?: "original" | "archive";
        file_id?: string;
        memory_store_id?: string;
        mount_path?: string;
        access?: "read_write" | "read_only";
        instructions?: string;
        url?: string;
        repo_url?: string;
        authorization_token?: string;
        checkout?: { type?: string; name?: string; sha?: string };
        name?: string;
        value?: string;
      }>;
    }>();
    if (body.require_active_agent !== undefined && typeof body.require_active_agent !== "boolean") {
      return c.json({ error: "require_active_agent must be a boolean" }, 400);
    }
    const outputPolicyError = outputDeliveryPolicyError(body.metadata);
    if (outputPolicyError) return c.json({ error: outputPolicyError }, 400);
    const idempotencyKey = c.req.header("idempotency-key")?.trim() || undefined;
    const idempotencyFingerprint = JSON.stringify(body);
    if (idempotencyKey && deps.createIdempotency) {
      const begun = await deps.createIdempotency.begin({ tenantId: t, operation: "session.create", key: idempotencyKey, fingerprint: idempotencyFingerprint });
      if (begun === "exists") {
        const existing = await deps.createIdempotency.get({ tenantId: t, operation: "session.create", key: idempotencyKey });
        if (!existing || existing.request_fingerprint !== idempotencyFingerprint) return c.json({ error: "Idempotency-Key was reused with a different request" }, 409);
        if (existing.response) return c.json(existing.response as object, existing.response_status === 201 ? 201 : 200, { "Idempotency-Replayed": "true" });
        return c.json({ error: "Session creation is still in progress; retry with the same Idempotency-Key" }, 409);
      }
    }

    const agentId = typeof body.agent === "string" ? body.agent : body.agent?.id;
    const requestedAgentVersion =
      typeof body.agent === "object" ? body.agent?.version : undefined;
    const wrappedEnv =
      typeof body.environment === "string" ? body.environment : body.environment?.id;
    if (!agentId) return c.json({ error: "agent is required" }, 400);
    if (body.app_id && deps.apps && !await deps.apps.isActive({ tenantId: t, appId: body.app_id })) {
      return c.json({ error: "App is not active or does not belong to this tenant." }, 404);
    }

    const memCount = (body.resources ?? []).filter((r) => r.type === "memory_store").length;
    if (memCount > 8) {
      return c.json({ error: "Maximum 8 memory_store resources per session" }, 422);
    }

    const seenStores = new Set<string>();
    for (const r of body.resources ?? []) {
      if (r.type === "memory_store" && r.memory_store_id) {
        if (seenStores.has(r.memory_store_id)) {
          return c.json(
            { error: `Duplicate memory_store resource: ${r.memory_store_id}` },
            422,
          );
        }
        seenStores.add(r.memory_store_id);
      }
    }

    let agentRow = await services.agents.get({ tenantId: t, agentId });
    if (body.require_active_agent === true && (!agentRow || agentRow.archived_at)) {
      if (idempotencyKey) await deps.createIdempotency?.abandon?.({ tenantId: t, operation: "session.create", key: idempotencyKey });
      if (agentRow?.archived_at) return c.json({ error: { type: "agent_archived", message: "This Agent is archived and unavailable to try." } }, 409);
    }
    if (!agentRow) return c.json({ error: "Agent not found" }, 404);
    if (requestedAgentVersion !== undefined) {
      if (!Number.isInteger(requestedAgentVersion) || requestedAgentVersion < 1) {
        return c.json({ error: "Agent version not found" }, 404);
      }
      if (requestedAgentVersion !== agentRow.version) {
        const historical = await services.agents.getVersion({
          tenantId: t,
          agentId,
          version: requestedAgentVersion,
        });
        if (!historical) return c.json({ error: "Agent version not found" }, 404);
        agentRow = {
          ...historical.snapshot,
          tenant_id: t,
        };
      }
    }

    const agentIsLocalRuntime = !!agentRow.runtime_binding;

    if (deps.lifecycle?.preCreateGate) {
      const gate = await deps.lifecycle.preCreateGate({
        tenantId: t,
        agentId,
        isLocalRuntime: agentIsLocalRuntime,
      });
      if (gate) return c.json(gate.body as object, gate.status as 402);
    }

    let envSnap: EnvironmentConfig | null = null;
    let envId = body.environment_id ?? wrappedEnv;
    if (agentIsLocalRuntime) {
      envId = deps.localRuntimeEnvId ?? "env_local_runtime";
    } else if (!envId) {
      envSnap = deps.loadDefaultEnvironment
        ? await deps.loadDefaultEnvironment({ tenantId: t })
        : null;
      if (!envSnap) {
        return c.json({ error: "environment_id is required for cloud agents" }, 400);
      }
      envId = envSnap.id;
    }

    const { tenant_id: _atid, ...agentSnapshot } = agentRow;
    envSnap ??= deps.loadEnvironment
      ? await deps.loadEnvironment({ tenantId: t, environmentId: envId })
      : null;
    if (!agentIsLocalRuntime && !envSnap) {
      return c.json({ error: "Environment not found" }, 404);
    }
    try {
      assertFixedSkillBindings(agentRow.skills);
      if (agentRow.skills?.length) await normalizeSkillBindings(agentRow.skills, t, services.kv, undefined, { allowDeletedPinned: true });
      await services.sessions.validateAgentSnapshot?.({ tenantId: t, agentSnapshot: agentRow });
    } catch (err) {
      return mapSessionError(c, err);
    }

    const vaultIds = body.vault_ids ?? [];

    // GitHub fast-path: pre-mint installation tokens for unbound repo refs.
    const fastPathTokens = new Map<string, string>();
    if (deps.lifecycle?.githubBindingFastPath && body.resources?.length) {
      for (const res of body.resources) {
        if (
          (res.type === "github_repository" || res.type === "github_repo") &&
          (res.url || res.repo_url) &&
          !res.authorization_token
        ) {
          const repoUrl = res.url || res.repo_url!;
          const fast = await deps.lifecycle.githubBindingFastPath({
            tenantId: t,
            repoUrl,
          });
          if (fast) {
            fastPathTokens.set(repoUrl, fast.token);
            if (!vaultIds.includes(fast.vaultId)) vaultIds.push(fast.vaultId);
          }
        }
      }
    }

    const refreshEvents = deps.lifecycle?.refreshSessionCredentials
      ? await deps.lifecycle.refreshSessionCredentials({
          tenantId: t,
          agentId,
          vaultIds,
        })
      : [];

    const vaultCreds = deps.fetchVaultCredentials
      ? await deps.fetchVaultCredentials({ tenantId: t, vaultIds })
      : [];

    // Resolve governed document references before creating the Session. A
    // rejected binding must never leave an executable Session behind.
    const paperlessInputs: Array<SessionResource & { type: "paperless_document" }> = [];
    if (body.resources?.some((resource) => resource.type === "paperless_document") && deps.authorizeSession &&
      !(await deps.authorizeSession({ tenantId: t, actor: c.var.auth_actor, action: "session.create" }))) {
      return c.json(authorizationError("session.create"), 403);
    }
    for (const resource of body.resources ?? []) {
      if (resource.type !== "paperless_document") continue;
      if (!deps.resolvePaperlessDocument) return c.json({ error: "Paperless document resources are unavailable" }, 422);
      try {
        paperlessInputs.push(await deps.resolvePaperlessDocument({ tenantId: t, actor: c.var.auth_actor,
          resource: resource as Parameters<NonNullable<SessionRoutesDeps["resolvePaperlessDocument"]>>[0]["resource"] }) as SessionResource & { type: "paperless_document" });
      } catch (error) {
        return c.json({ error: error instanceof Error ? error.message : "Paperless document binding failed" }, error instanceof Error && error.name === "PaperlessSelectionConflict" ? 409 : 422);
      }
    }

    // Build initial resource inputs (non-file).
    const nonFileInputs: Array<{
      type: "memory_store" | "github_repository" | "env" | "paperless_document";
      [k: string]: unknown;
    }> = paperlessInputs.map((resource) => ({ ...resource }));
    const initialEnvValues = new Map<string, string>();
    let initialEnvResourceCount = 0;
    for (const res of body.resources ?? []) {
      if (res.type === "memory_store" && res.memory_store_id) {
        nonFileInputs.push({
          type: "memory_store",
          memory_store_id: res.memory_store_id,
          mount_path: res.mount_path,
          access: res.access === "read_only" ? "read_only" : "read_write",
          instructions:
            typeof res.instructions === "string"
              ? res.instructions.slice(0, 4096)
              : undefined,
        });
      } else if (
        (res.type === "github_repository" || res.type === "github_repo") &&
        (res.url || res.repo_url)
      ) {
        const repoUrl = res.url || res.repo_url!;
        nonFileInputs.push({
          type: "github_repository",
          url: repoUrl,
          repo_url: repoUrl,
          mount_path: res.mount_path || "/workspace",
          checkout: res.checkout,
        });
      } else if ((res.type === "env" || res.type === "env_secret") && res.name && res.value) {
        nonFileInputs.push({ type: "env", name: res.name });
        initialEnvValues.set(res.name, res.value);
        initialEnvResourceCount += 1;
      }
    }

    const initialFileIds = [...new Set((body.resources ?? [])
      .filter((resource) => resource.type === "file" && typeof resource.file_id === "string")
      .map((resource) => resource.file_id as string))];
    if (initialFileIds.length && deps.validateSessionFileSet) {
      const limitError = await deps.validateSessionFileSet({ tenantId: t, fileIds: initialFileIds });
      if (limitError) return c.json({ error: limitError }, 400);
    }

    let session;
    let createdResources: Array<{ id: string; type: string; resource: SessionResource }>;
    try {
      if (deps.authorizeSession && !(await deps.authorizeSession({ tenantId: t, actor: c.var.auth_actor, action: "session.create" }))) return c.json(authorizationError("session.create"), 403);
      const result = await services.sessions.create({
        tenantId: t,
        agentId,
        environmentId: envId,
        title: body.title ?? "",
        vaultIds,
        agentSnapshot: agentSnapshot as AgentConfig,
        environmentSnapshot: envSnap ?? undefined,
        metadata: body.metadata,
        createdBy: c.var.auth_actor
          ? c.var.auth_actor
          : { type: "system", id: "legacy" },
        resources: nonFileInputs as never,
      });
      session = result.session;
      createdResources = result.resources as never;
      if (deps.lifecycle?.persistSessionResourceSecret && initialEnvResourceCount) {
        const envResources = createdResources.filter((r) => r.type === "env");
        if (envResources.length !== initialEnvResourceCount) {
          throw new Error("Session environment resources were not saved");
        }
        for (const resource of envResources) {
          const name = (resource.resource as { name?: unknown }).name;
          const value = typeof name === "string" ? initialEnvValues.get(name) : undefined;
          if (value === undefined) throw new Error("Session environment resource value could not be matched");
          await deps.lifecycle.persistSessionResourceSecret({
            tenantId: t,
            sessionId: session.id,
            resourceId: resource.id,
            value,
          });
        }
      }
      if (body.app_id && deps.apps?.bindSession) {
        try {
          await deps.apps.bindSession({ tenantId: t, appId: body.app_id, sessionId: session.id });
        } catch {
          if (deps.lifecycle?.cascadeDeleteFiles) {
            await deps.lifecycle.cascadeDeleteFiles({ tenantId: t, sessionId: session.id }).catch(() => undefined);
          }
          await services.sessions.delete({ tenantId: t, sessionId: session.id }).catch(() => undefined);
          return c.json({ error: "App is no longer active or does not belong to this tenant." }, 409);
        }
      }
    } catch (err) {
      if (session) {
        if (deps.lifecycle?.cascadeDeleteFiles) {
          await deps.lifecycle.cascadeDeleteFiles({ tenantId: t, sessionId: session.id }).catch(() => undefined);
        }
        await services.sessions.delete({ tenantId: t, sessionId: session.id }).catch(() => undefined);
      }
      return mapSessionError(c, err);
    }
    const sessionId = session.id;

    // Init the runtime layer (DO PUT /init or Node warm + init events).
    const initParams: SessionInitParams = {
      agentId,
      environmentId: envId,
      title: body.title ?? "",
      tenantId: t,
      vaultIds,
      agentSnapshot: agentSnapshot as AgentConfig,
      environmentSnapshot: envSnap ?? undefined,
      vaultCredentials: vaultCreds,
      initEvents: refreshEvents,
      createdBy: c.var.auth_actor ?? { type: "system", id: "legacy" },
      accountId: c.var.user_id,
      appId: body.app_id,
    };
    if (agentIsLocalRuntime && deps.lifecycle?.initLocalRuntimeSession) {
      try {
        await deps.lifecycle.initLocalRuntimeSession({
          tenantId: t,
          sessionId,
          agentId,
          agentSnapshot: agentSnapshot as AgentConfig,
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return c.json({
          error: {
            type: "local_runtime_unavailable",
            message,
          },
        }, 409);
      }
    } else {
      await router.init(sessionId, initParams).catch((err) => {
        console.warn(`[sessions] router.init failed for ${sessionId}:`, err);
      });
    }

    // File resource cloning (per-session R2 copy / FS link).
    if (deps.lifecycle?.cloneSessionFile) {
      for (const res of body.resources ?? []) {
        if (res.type === "file" && res.file_id) {
          const cloned = await deps.lifecycle.cloneSessionFile({
            tenantId: t,
            sessionId,
            sourceFileId: res.file_id,
          });
          if (cloned) {
            try {
              const added = await services.sessions.addResource({
                tenantId: t,
                sessionId,
                resource: {
                  type: "file",
                  file_id: cloned.fileId,
                  mount_path: res.mount_path,
                } as never,
              });
              createdResources.push(added as never);
            } catch (err) {
              return mapSessionError(c, err);
            }
          }
        }
      }
    }

    if (deps.lifecycle?.onSessionReady) {
      await deps.lifecycle.onSessionReady({
        tenantId: t,
        environmentId: envId,
        sessionId,
      });
    }

    const response: Record<string, unknown> = { ...await toApiSessionWithCreator(session as never, deps, t, creatorCache) };
    if (createdResources.length > 0) {
      response.resources = createdResources.map((r) => r.resource);
    }
    if (idempotencyKey && deps.createIdempotency) {
      await deps.createIdempotency.complete({ tenantId: t, operation: "session.create", key: idempotencyKey, resourceType: "session", resourceId: sessionId, responseStatus: 201, response });
    }
    return c.json(response, 201);
  });

  // ── List / Get / Update / Archive / Delete ────────────────────────────
  app.get("/", async (c) => {
    const services = resolveServices(deps.services, c);
    const legacyAgentIdFilter = c.req.query("agent_id") || undefined;
    const agentIdsRaw = c.req.query("agent_ids");
    const agentIdFilters = agentIdsRaw !== undefined
      ? [...new Set(agentIdsRaw.split(",").map((id) => id.trim()).filter(Boolean))]
      : legacyAgentIdFilter ? [legacyAgentIdFilter] : undefined;
    if (agentIdFilters && agentIdFilters.length > 50) {
      return c.json({ error: "At most 50 agent_ids may be supplied" }, 400);
    }
    const parseCreatedBound = (key: "created_after" | "created_before") => {
      const raw = c.req.query(key);
      if (raw === undefined) return { value: undefined, invalid: false };
      const parsed = Date.parse(raw);
      return { value: Number.isFinite(parsed) ? parsed : undefined, invalid: !Number.isFinite(parsed) };
    };
    const createdAfter = parseCreatedBound("created_after");
    const createdBefore = parseCreatedBound("created_before");
    if (createdAfter.invalid || createdBefore.invalid ||
        (createdAfter.value !== undefined && createdBefore.value !== undefined && createdAfter.value >= createdBefore.value)) {
      return c.json({ error: "Invalid created date range" }, 400);
    }
    const limit = c.req.query("limit") ? Number(c.req.query("limit")) : 50;
    const pageToken = c.req.query("page");
    const cursorToken = c.req.query("cursor");
    if (deps.anthropicSdkCompat && pageToken !== undefined && cursorToken !== undefined) {
      return c.json({ error: "Specify either page or cursor, not both" }, 400);
    }
    const cursor = pageToken ?? cursorToken;
    const q = c.req.query("q") ?? undefined;
    const includeArchived = c.req.query("include_archived") === "true";
    const includeAskOma = c.req.query("include_ask_oma") === "true";
    const askOmaOnly = c.req.query("ask_oma_only") === "true";
    if ((includeAskOma || askOmaOnly) && (!deps.canViewAskOmaSessions || !await deps.canViewAskOmaSessions({ tenantId: c.var.tenant_id, actor: c.var.auth_actor }))) {
      return c.json({ error: "Workspace administrator access is required to view Ask OMA sessions" }, 403);
    }

    // status: session lifecycle filter (idle | running | rescheduling |
    // terminated). Whitelist strictly — unknown value is a 400, NOT a
    // silent fallback. Mirrors the agents-route pattern; allowing arbitrary
    // strings here would mask client bugs.
    const statusRaw = c.req.query("status");
    let status: "idle" | "running" | "rescheduling" | "terminated" | undefined;
    if (statusRaw !== undefined) {
      if (
        statusRaw === "idle" ||
        statusRaw === "running" ||
        statusRaw === "rescheduling" ||
        statusRaw === "terminated"
      ) {
        status = statusRaw;
      } else {
        return c.json(
          {
            error: {
              type: "invalid_request_error",
              code: "invalid_status",
              message: `Invalid status '${statusRaw}'; expected one of idle|running|rescheduling|terminated.`,
            },
          },
          400,
        );
      }
    }

    let pageCursor = cursor ?? undefined;
    let nextCursor: string | undefined;
    const visibleItems: Awaited<ReturnType<typeof services.sessions.listPage>>["items"] = [];
    // Ask OMA sessions are interleaved with regular sessions. In "only" mode,
    // scan backing pages until this response is full, otherwise a page that
    // happens to contain no Ask OMA sessions would look like end of results.
    const maxSourcePages = askOmaOnly ? 25 : 1;
    for (let pageIndex = 0; pageIndex < maxSourcePages; pageIndex += 1) {
      const page = await services.sessions.listPage({
        tenantId: c.var.tenant_id,
        agentIds: agentIdFilters,
        limit,
        cursor: pageCursor,
        includeArchived,
        ...(status ? { status } : {}),
        ...(q ? { q } : {}),
        ...(createdAfter.value !== undefined ? { createdAfter: createdAfter.value } : {}),
        ...(createdBefore.value !== undefined ? { createdBefore: createdBefore.value } : {}),
      });
      const visiblePageItems = (await Promise.all(page.items.map(async (row) => {
        if (isAskOmaSession(row)) return includeAskOma || askOmaOnly ? row : null;
        if (askOmaOnly) return null;
        if (deps.isSessionVisible && !await deps.isSessionVisible({ tenantId: c.var.tenant_id, sessionId: row.id, session: row })) return null;
        return row;
      }))).filter((row): row is NonNullable<typeof row> => row !== null);
      visibleItems.push(...visiblePageItems);
      nextCursor = page.nextCursor;
      if (!askOmaOnly || visibleItems.length >= limit || !nextCursor) break;
      pageCursor = nextCursor;
    }
    const queuedIds = await deps.queuedSessionIds?.({
      tenantId: c.var.tenant_id,
      sessions: visibleItems.map((row) => ({ id: row.id, environmentId: row.environment_id })),
    });
    return c.json({
      data: await Promise.all(visibleItems.map(async (row) => ({
        ...await toApiSessionWithCreator(row as never, deps, c.var.tenant_id, creatorCache),
        is_queued: queuedIds?.has(row.id) ?? false,
      }))),
      ...(deps.anthropicSdkCompat ? { next_page: nextCursor ?? null } : {}),
      ...(nextCursor ? { next_cursor: nextCursor } : {}),
    });
  });

  app.get("/:id", async (c) => {
    const services = resolveServices(deps.services, c);
    const router = resolveRouter(deps.router, c);
    const id = c.req.param("id");
    const sess = await services.sessions.get({
      tenantId: c.var.tenant_id,
      sessionId: id,
    });
    if (!sess) return c.json({ error: "Session not found" }, 404);
    const response: Record<string, unknown> = { ...await toApiSessionWithCreator(sess as never, deps, c.var.tenant_id, creatorCache) };
    const queuedIds = await deps.queuedSessionIds?.({
      tenantId: c.var.tenant_id,
      sessions: [{ id: sess.id, environmentId: sess.environment_id }],
    });
    response.is_queued = queuedIds?.has(sess.id) ?? false;
    const live = await router.getFullStatus(id);
    if (live) {
      response.status = live.status;
      response.usage = live.usage;
      if (live.outcome_evaluations) response.outcome_evaluations = live.outcome_evaluations;
      if (live.resources) response.resources = live.resources;
    }
    return c.json(response);
  });

  app.post("/:id/branches", async (c) => {
    const services = resolveServices(deps.services, c);
    const router = resolveRouter(deps.router, c);
    const tenantId = c.var.tenant_id;
    const sourceId = c.req.param("id");
    const source = await services.sessions.get({ tenantId, sessionId: sourceId });
    if (!source) return c.json({ error: "Session not found" }, 404);
    if (!deps.copyBranchEventPrefix) return c.json({ error: "Session branching is unavailable" }, 501);
    const body: { response_seq?: unknown; artifact_ids?: unknown; saved_artifact_id?: unknown; saved_artifact_ids?: unknown } = await c.req.json().catch(() => ({}));
    const responseSeq = body.response_seq;
    if (!Number.isSafeInteger(responseSeq) || (responseSeq as number) < 1) {
      return c.json({ error: "response_seq must identify a completed assistant response" }, 400);
    }
    const selectedSeq = responseSeq as number;
    const artifactIds = body.artifact_ids === undefined ? [] : body.artifact_ids;
    const savedArtifactIds = body.saved_artifact_ids === undefined
      ? body.saved_artifact_id === undefined ? [] : [body.saved_artifact_id]
      : body.saved_artifact_ids;
    if ((body.saved_artifact_ids !== undefined && body.saved_artifact_id !== undefined) || !Array.isArray(artifactIds) || !Array.isArray(savedArtifactIds) || artifactIds.length + savedArtifactIds.length > 10 ||
        new Set([...artifactIds, ...savedArtifactIds]).size !== artifactIds.length + savedArtifactIds.length ||
        artifactIds.some((id) => typeof id !== "string" || !/^artifact-[a-f0-9]{64}$/.test(id)) ||
        savedArtifactIds.some((id) => typeof id !== "string" || !/^art_[a-f0-9]{64}$/.test(id))) {
      return c.json({ error: "Select at most 10 unique valid Session outputs and Saved Artifacts combined" }, 400);
    }
    if ((artifactIds.length || savedArtifactIds.length) && (!deps.readBranchBaseline || !deps.removeBranchBaseline ||
        (artifactIds.length > 0 && !deps.snapshotBranchOutputs) || (savedArtifactIds.length > 0 && !deps.snapshotSavedBranchArtifact))) {
      return c.json({ error: "Session output branching is unavailable" }, 501);
    }
    const events: Array<SessionEvent & { seq?: number }> = [];
    let cursor = selectedSeq - 1;
    let hasMore = true;
    let completionBarrierFound = false;
    while (hasMore) {
      const page = await router.getEvents(sourceId, { afterSeq: cursor, limit: 1_000 });
      events.push(...page.data as unknown as Array<SessionEvent & { seq?: number }>);
      if (page.data.some((event) => event.seq! > selectedSeq && event.type === "session.status_idle")) {
        completionBarrierFound = true;
        break;
      }
      hasMore = page.has_more;
      if (page.data.length === 0) break;
      cursor = page.data[page.data.length - 1]!.seq!;
    }
    const response = events.find((event) => event.seq === selectedSeq && event.type === "agent.message");
    if (!response) return c.json({ error: "Completed response not found" }, 404);
    const completionBarrier = completionBarrierFound && events.find((event) => event.seq! > selectedSeq && event.type === "session.status_idle");
    if (!completionBarrier || events.some((event) =>
      event.seq! > selectedSeq && event.seq! < completionBarrier.seq! && event.type === "session.status_running")) {
      return c.json({ error: "Session response is not complete" }, 409);
    }
    if (deps.authorizeSession && !(await deps.authorizeSession({ tenantId, actor: c.var.auth_actor, action: "session.create" }))) {
      return c.json(authorizationError("session.create"), 403);
    }
    if (!source.agent_id || !source.agent_snapshot || !source.environment_id || !source.environment_snapshot) {
      return c.json({ error: "Source Session does not have complete pinned configuration snapshots" }, 409);
    }
    const branchInfo = { source_session_id: sourceId, source_response_seq: selectedSeq };
    const created = await services.sessions.create({
      tenantId, agentId: source.agent_id, environmentId: source.environment_id,
      title: source.title ? `Branch of ${source.title}` : "Session Branch",
      vaultIds: source.vault_ids ?? [], agentSnapshot: source.agent_snapshot,
      environmentSnapshot: source.environment_snapshot,
      metadata: { branch: { ...branchInfo, ...((artifactIds.length || savedArtifactIds.length) ? { artifact_ids: [...artifactIds as string[], ...savedArtifactIds as string[]], ...(savedArtifactIds.length ? { saved_artifact_ids: savedArtifactIds as string[] } : {}) } : {}) } },
      createdBy: c.var.auth_actor ?? { type: "system", id: "legacy" },
    });
    let baseline: { artifact_ids: string[] } | undefined;
    if (artifactIds.length || savedArtifactIds.length) {
      try {
        if (artifactIds.length) baseline = await deps.snapshotBranchOutputs!({ tenantId, sourceSessionId: sourceId, branchSessionId: created.session.id, artifactIds: artifactIds as string[] });
        for (const artifactId of savedArtifactIds as string[]) {
          await deps.snapshotSavedBranchArtifact!({ tenantId, actor: c.var.auth_actor as { type: "user"; id: string; name?: string | null; email?: string | null } | { type: "api_key"; id: string; name: string } | undefined, branchSessionId: created.session.id, artifactId });
        }
        if (savedArtifactIds.length) baseline = { artifact_ids: [...artifactIds as string[], ...savedArtifactIds as string[]] };
      } catch (error) {
        await deps.removeBranchBaseline?.({ tenantId, sessionId: created.session.id }).catch(() => undefined);
        await services.sessions.delete({ tenantId, sessionId: created.session.id }).catch(() => undefined);
        return c.json({ error: error instanceof Error ? error.message : "Selected output could not be materialized" }, 422);
      }
    }
    try {
      await deps.copyBranchEventPrefix({ sourceSessionId: sourceId, branchSessionId: created.session.id, responseSeq: selectedSeq });
      if (source.environment_id === deps.localRuntimeEnvId && deps.lifecycle?.initLocalRuntimeSession) {
        await deps.lifecycle.initLocalRuntimeSession({
          tenantId,
          sessionId: created.session.id,
          agentId: source.agent_id,
          agentSnapshot: source.agent_snapshot,
          branchBaselineRequired: artifactIds.length > 0 || savedArtifactIds.length > 0,
        });
      }
    } catch (error) {
      if (artifactIds.length || savedArtifactIds.length) await deps.removeBranchBaseline?.({ tenantId, sessionId: created.session.id }).catch(() => undefined);
      if (deps.lifecycle?.onSessionDeleting) {
        await deps.lifecycle.onSessionDeleting({ tenantId, environmentId: source.environment_id, sessionId: created.session.id }).catch(() => undefined);
      }
      if (deps.removeBranchEvents) await deps.removeBranchEvents({ branchSessionId: created.session.id }).catch(() => undefined);
      await services.sessions.delete({ tenantId, sessionId: created.session.id });
      throw error;
    }
    return c.json({ ...await toApiSessionWithCreator(created.session as never, deps, tenantId, creatorCache),
      branch: { ...branchInfo, ...(baseline ? { artifact_ids: baseline.artifact_ids, ...(savedArtifactIds.length ? {
        saved_artifact_ids: savedArtifactIds as string[], ...(savedArtifactIds.length === 1 ? { saved_artifact_id: savedArtifactIds[0] as string } : {}),
      } : {}) } : {}) } }, 201);
  });

  app.put("/:id/iteration-baseline", async (c) => {
    const services = resolveServices(deps.services, c);
    const tenantId = c.var.tenant_id;
    const sessionId = c.req.param("id");
    const session = await services.sessions.get({ tenantId, sessionId });
    if (!session) return c.json({ error: "Session not found" }, 404);
    if (deps.authorizeSession && !(await deps.authorizeSession({
      tenantId, actor: c.var.auth_actor, action: "session.update",
      createdBy: { type: session.created_by_type ?? "system", id: session.created_by_id ?? "legacy" },
    }))) return c.json(authorizationError("session.update"), 403);
    if (session.status !== "idle") return c.json({ error: "Select an iteration baseline only while the Session is idle" }, 409);
    if (session.agent_snapshot?.runtime_binding) return c.json({ error: "Same-Session iteration baselines are not supported for ACP local runtime Sessions" }, 409);
    if (!session.environment_id) return c.json({ error: "Session does not have a pinned Environment" }, 409);
    if (!deps.iterationSandboxAbsent || !deps.readIterationBaseline || !deps.removeIterationBaseline) {
      return c.json({ error: "Same-Session iteration baselines are unavailable" }, 501);
    }
    if (!await deps.iterationSandboxAbsent({ tenantId, environmentId: session.environment_id, sessionId })) {
      return c.json({ error: "Session still has a live sandbox. Wait for the sandbox to be destroyed before selecting an iteration baseline." }, 409);
    }
    const body: { artifact_id?: unknown; saved_artifact_id?: unknown } = await c.req.json().catch(() => ({}));
    const artifactId = body.artifact_id;
    const savedArtifactId = body.saved_artifact_id;
    if ((artifactId === undefined) === (savedArtifactId === undefined) ||
      (artifactId !== undefined && (typeof artifactId !== "string" || !/^artifact-[a-f0-9]{64}$/.test(artifactId))) ||
      (savedArtifactId !== undefined && (typeof savedArtifactId !== "string" || !/^art_[a-f0-9]{64}$/.test(savedArtifactId)))) {
      return c.json({ error: "Select exactly one valid Session output or Saved Artifact" }, 400);
    }
    if ((artifactId !== undefined && !deps.snapshotIterationOutput) || (savedArtifactId !== undefined && !deps.snapshotSavedIterationArtifact)) {
      return c.json({ error: "Selected iteration Artifact type is unavailable" }, 501);
    }
    try {
      const baseline = artifactId !== undefined
        ? await deps.snapshotIterationOutput!({ tenantId, sessionId, artifactId: artifactId as string })
        : await deps.snapshotSavedIterationArtifact!({ tenantId, actor: c.var.auth_actor as never, sessionId, artifactId: savedArtifactId as string });
      return c.json({ session_id: sessionId, baseline: {
        baseline_id: baseline.baseline_id,
        artifact_id: baseline.artifact_id,
        ...(savedArtifactId !== undefined ? { saved_artifact_id: baseline.artifact_id } : {}),
      } }, 200);
    } catch (error) {
      const retained = await deps.readIterationBaseline({ tenantId, sessionId }).then(Boolean).catch(() => false);
      const message = error instanceof Error ? error.message : "Selected iteration input could not be materialized";
      return c.json({
        error: `${message}${retained ? " The previous iteration baseline remains selected." : ""}`,
        baseline_retained: retained,
      }, 422);
    }
  });

  app.get("/:id/branches", async (c) => {
    const services = resolveServices(deps.services, c);
    const tenantId = c.var.tenant_id;
    const sourceId = c.req.param("id");
    const source = await services.sessions.get({ tenantId, sessionId: sourceId });
    if (!source) return c.json({ error: "Session not found" }, 404);
    const responseSeqRaw = c.req.query("response_seq");
    const responseSeq = responseSeqRaw === undefined ? undefined : Number(responseSeqRaw);
    if (responseSeqRaw !== undefined && (!Number.isSafeInteger(responseSeq) || responseSeq! < 1)) {
      return c.json({ error: "response_seq must be a positive integer" }, 400);
    }
    const children = [];
    let cursor: string | undefined;
    do {
      const page = await services.sessions.listPage({ tenantId, cursor, limit: 100 });
      for (const session of page.items) {
        const branch = session.metadata?.branch as { source_session_id?: unknown; source_response_seq?: unknown } | undefined;
        if (branch?.source_session_id !== sourceId || (responseSeq !== undefined && branch.source_response_seq !== responseSeq)) continue;
        if (!await canReadSession(deps, session, c.var.auth_actor)) continue;
        children.push({ id: session.id, title: session.title, status: session.status,
          source_response_seq: branch.source_response_seq, created_at: session.created_at });
      }
      cursor = page.nextCursor;
    } while (cursor);
    return c.json({ data: children });
  });

  app.post("/:id/archive", async (c) => {
    const services = resolveServices(deps.services, c);
    try {
      const existing = await services.sessions.get({ tenantId: c.var.tenant_id, sessionId: c.req.param("id") });
      if (!existing) return c.json({ error: "Session not found" }, 404);
      if (deps.authorizeSession && !(await deps.authorizeSession({ tenantId: c.var.tenant_id, actor: c.var.auth_actor, action: "session.archive", createdBy: { type: existing.created_by_type ?? "system", id: existing.created_by_id ?? "legacy" } }))) return c.json(authorizationError("session.archive"), 403);
      const sess = await services.sessions.archive({
        tenantId: c.var.tenant_id,
        sessionId: c.req.param("id"),
      });
      return c.json(await toApiSessionWithCreator(sess as never, deps, c.var.tenant_id, creatorCache));
    } catch (err) {
      return mapSessionError(c, err);
    }
  });

  app.post("/:id", async (c) => {
    const services = resolveServices(deps.services, c);
    const body = await c.req.json<{
      title?: string;
      metadata?: Record<string, unknown>;
    }>();
    try {
      const existing = await services.sessions.get({ tenantId: c.var.tenant_id, sessionId: c.req.param("id") });
      if (!existing) return c.json({ error: "Session not found" }, 404);
      if (deps.authorizeSession && !(await deps.authorizeSession({ tenantId: c.var.tenant_id, actor: c.var.auth_actor, action: "session.update", createdBy: { type: existing.created_by_type ?? "system", id: existing.created_by_id ?? "legacy" } }))) return c.json(authorizationError("session.update"), 403);
      const outputPolicyError = outputDeliveryPolicyError(body.metadata);
      if (outputPolicyError) return c.json({ error: outputPolicyError }, 400);
      const updated = await services.sessions.update({
        tenantId: c.var.tenant_id,
        sessionId: c.req.param("id"),
        title: body.title,
        metadata: body.metadata,
      });
      return c.json(await toApiSessionWithCreator(updated as never, deps, c.var.tenant_id, creatorCache));
    } catch (err) {
      return mapSessionError(c, err);
    }
  });

  app.delete("/:id", async (c) => {
    const services = resolveServices(deps.services, c);
    const router = resolveRouter(deps.router, c);
    const id = c.req.param("id");
    const t = c.var.tenant_id;
    const sess = await services.sessions.get({ tenantId: t, sessionId: id });
    if (!sess) return c.json({ error: "Session not found" }, 404);
    if (deps.authorizeSession && !(await deps.authorizeSession({ tenantId: t, actor: c.var.auth_actor, action: "session.delete", createdBy: { type: sess.created_by_type ?? "system", id: sess.created_by_id ?? "legacy" } }))) return c.json(authorizationError("session.delete"), 403);

    if (deps.lifecycle?.onSessionDeleting) {
      await deps.lifecycle.onSessionDeleting({
        tenantId: t,
        environmentId: (sess as unknown as { environment_id: string }).environment_id,
        sessionId: id,
      });
    }

    // Best-effort runtime teardown — never blocks the row delete.
    await router.destroy(id).catch(() => undefined);

    // Local-runtime daemon dispose.
    const rid = (sess as unknown as { agent_snapshot?: { runtime_binding?: { runtime_id?: string } } })
      .agent_snapshot?.runtime_binding?.runtime_id;
    if (rid && deps.lifecycle?.notifyDaemonDispose) {
      await deps.lifecycle
        .notifyDaemonDispose({ runtimeId: rid, sessionId: id })
        .catch(() => undefined);
    }

    try {
      await services.sessions.delete({ tenantId: t, sessionId: id });
    } catch (err) {
      return mapSessionError(c, err);
    }

    if (deps.lifecycle?.cascadeDeleteFiles) {
      await deps.lifecycle
        .cascadeDeleteFiles({ tenantId: t, sessionId: id })
        .catch((err) => console.warn("[sessions] cascade-delete failed:", err));
    }

    if (deps.outputs) await deps.outputs.deleteAll(t, id).catch((err) => console.warn("[sessions] output cleanup failed:", err));
    await deps.removeBranchBaseline?.({ tenantId: t, sessionId: id }).catch(() => undefined);
    await deps.removeIterationBaseline?.({ tenantId: t, sessionId: id }).catch(() => undefined);

    return c.json({ type: "session_deleted", id });
  });

  // ── Events ────────────────────────────────────────────────────────────
  app.post("/:id/events", async (c) => {
    const services = resolveServices(deps.services, c);
    const router = resolveRouter(deps.router, c);
    const id = c.req.param("id");
    const t = c.var.tenant_id;
    const sess = await services.sessions.get({ tenantId: t, sessionId: id });
    if (!sess) return c.json({ error: "Session not found" }, 404);
    if ((sess as unknown as { archived_at?: string | null }).archived_at) {
      return c.json({ error: "Session is archived and cannot receive new events" }, 409);
    }
    const body = await c.req.json<{ events: SessionEvent[] }>();
    if (!Array.isArray(body.events) || body.events.length === 0) {
      return c.json({ error: "events array is required" }, 400);
    }
    for (const ev of body.events) {
      if (!ALLOWED_EVENT_TYPES.has(ev.type)) {
        return c.json({ error: `Unsupported event type: ${ev.type}` }, 400);
      }
    }

    for (const ev of body.events) {
      if (ev.type === "user.message" && deps.validateSessionMessageFiles) {
        const limitError = await deps.validateSessionMessageFiles({ tenantId: t, sessionId: id, event: ev });
        if (limitError) return c.json({ error: limitError }, 400);
      }
      let outgoing: SessionEvent = ev;
      if (
        (ev.type === "user.message" || ev.type === "user.custom_tool_result") &&
        deps.lifecycle?.resolveFileIds
      ) {
        const e = ev as { content?: ContentBlock[] };
        if (Array.isArray(e.content)) {
          try {
            const { blocks, mountFileIds } = await deps.lifecycle.resolveFileIds({
              tenantId: t,
              blocks: e.content,
            });
            outgoing = {
              ...ev,
              content: blocks,
              ...(mountFileIds.length > 0 ? { _mount_file_ids: mountFileIds } : {}),
            } as SessionEvent;
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            return c.json({ error: `file_id resolution failed: ${msg}` }, 400);
          }
        }
      }
      const agentSnapshot = (sess as unknown as { agent_snapshot?: AgentConfig | null })
        .agent_snapshot;
      const runtimeBinding = (agentSnapshot as unknown as { runtime_binding?: unknown } | null)
        ?.runtime_binding;
      const result = runtimeBinding && deps.lifecycle?.appendLocalRuntimeEvent
        ? await deps.lifecycle.appendLocalRuntimeEvent({
            tenantId: t,
            sessionId: id,
            agentId: (sess as unknown as { agent_id: string }).agent_id,
            agentSnapshot: agentSnapshot as AgentConfig,
            event: outgoing,
          })
        : await router.appendEvent(id, outgoing);
      if (result.status >= 400) {
        return new Response(result.body, {
          status: result.status,
          headers: { "content-type": "application/json" },
        });
      }
      if (!result.duplicate && deps.lifecycle?.onEventAccepted) {
        await deps.lifecycle.onEventAccepted({
          tenantId: t,
          environmentId: (sess as unknown as { environment_id: string }).environment_id,
          sessionId: id,
          eventType: outgoing.type,
        });
      }
    }
    return c.body(null, 202);
  });

  // ── Messages convenience (one-shot user.message + stream) ─────────────
  app.post("/:id/messages", async (c) => {
    const services = resolveServices(deps.services, c);
    const router = resolveRouter(deps.router, c);
    const id = c.req.param("id");
    const t = c.var.tenant_id;
    const sess = await services.sessions.get({ tenantId: t, sessionId: id });
    if (!sess) return c.json({ error: "Session not found" }, 404);
    if ((sess as unknown as { agent_snapshot?: { runtime_binding?: unknown } | null })
      .agent_snapshot?.runtime_binding) {
      return c.json({
        error: {
          type: "unsupported_for_local_runtime",
          message: "/messages is not supported for ACP local runtime sessions; use /events and /events/stream.",
        },
      }, 409);
    }
    const body = await c.req
      .json<{ content: string | ContentBlock[] }>()
      .catch(() => ({ content: "" as string | ContentBlock[] }));
    const content: ContentBlock[] = typeof body.content === "string"
      ? [{ type: "text", text: body.content } as ContentBlock]
      : Array.isArray(body.content) ? body.content : [];
    if (content.length === 0) {
      return c.json({ error: "content is required (string or ContentBlock[])" }, 400);
    }
    const userMessageId = generateEventId();
    const ev = {
      type: "user.message",
      id: userMessageId,
      content,
    } as unknown as UserMessageEvent;

    // /messages is OMA-only sugar (Anthropic spec doesn't have it). Always
    // open the underlying stream with chunks admitted so the in-turn matcher
    // below sees the full chunk lifecycle and the SDK's onText/onThinking
    // hooks fire. **Open the stream BEFORE appending the user.message** —
    // post-stream-split the default streamEvents doesn't replay history,
    // so a user.message broadcast before the stream attaches would be
    // lost and inTurn would never trigger.
    const handle = await router.streamEvents(id, { include: ["chunks"] });
    const append = await router.appendEvent(id, ev);
    if (append.status >= 400) {
      handle.close();
      return new Response(append.body, {
        status: append.status,
        headers: { "content-type": "application/json" },
      });
    }
    if (deps.lifecycle?.onEventAccepted) {
      await deps.lifecycle.onEventAccepted({
        tenantId: t,
        environmentId: (sess as unknown as { environment_id: string }).environment_id,
        sessionId: id,
        eventType: ev.type,
      });
    }
    const enc = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        let inTurn = false;
        let acceptedFrame: string | undefined;
        let closed = false;
        const closeOnce = () => {
          if (closed) return;
          closed = true;
          handle.close();
          try {
            controller.close();
          } catch {
            /* already closed */
          }
        };
        try {
          for await (const frame of handle) {
            let parsed: { type?: string; id?: string; seq?: number; ts?: number } | null = null;
            try {
              parsed = JSON.parse(frame.data) as { type?: string; id?: string; seq?: number; ts?: number };
            } catch {
              /* ignore */
            }
            // Same SSE-named-event format as openSse() — Anthropic SDKs
            // discriminate on the SSE event name field, not on data.type.
            const eventLine = parsed?.type ? `event: ${parsed.type}\n` : "";
            if (!inTurn) {
              if (parsed?.type === "user.message" && parsed.id === userMessageId) {
                acceptedFrame = `${eventLine}data: ${frame.data}\n\n`;
                if (!append.matchTurnStart) {
                  inTurn = true;
                  controller.enqueue(enc.encode(acceptedFrame));
                }
                continue;
              }
              const match = parsed && append.matchTurnStart ? await append.matchTurnStart(parsed) : undefined;
              if (!match) continue;
              if (acceptedFrame) controller.enqueue(enc.encode(acceptedFrame));
              if (match === "failed") {
                controller.enqueue(enc.encode(`${eventLine}data: ${frame.data}\n\n`));
                closeOnce();
                return;
              }
              inTurn = true;
            }
            controller.enqueue(enc.encode(`${eventLine}data: ${frame.data}\n\n`));
            if (parsed?.type === "session.status_idle") {
              closeOnce();
              return;
            }
          }
        } finally {
          closeOnce();
        }
      },
      cancel: () => handle.close(),
    });
    return new Response(stream, {
      headers: {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
        connection: "keep-alive",
      },
    });
  });

  app.get("/:id/events", async (c) => {
    const services = resolveServices(deps.services, c);
    const router = resolveRouter(deps.router, c);
    const id = c.req.param("id");
    const accept = c.req.header("Accept") || "";
    const sess = await services.sessions.get({
      tenantId: c.var.tenant_id,
      sessionId: id,
    });
    if (!sess) return c.json({ error: "Session not found" }, 404);
    if (accept.includes("text/event-stream")) {
      return openSse(c, router, id);
    }
    const after = c.req.query("after_seq");
    const limit = c.req.query("limit");
    const order = c.req.query("order") as "asc" | "desc" | undefined;
    const page = await router.getEvents(id, {
      afterSeq: after !== undefined ? Number(after) : undefined,
      limit: limit !== undefined ? Number(limit) : undefined,
      order,
    });
    return c.json(page);
  });

  app.get("/:id/stream", async (c) => {
    const services = resolveServices(deps.services, c);
    const router = resolveRouter(deps.router, c);
    const id = c.req.param("id");
    const sess = await services.sessions.get({
      tenantId: c.var.tenant_id,
      sessionId: id,
    });
    if (!sess) return c.json({ error: "Session not found" }, 404);
    return openSse(c, router, id);
  });

  app.get("/:id/events/stream", async (c) => {
    const services = resolveServices(deps.services, c);
    const router = resolveRouter(deps.router, c);
    const id = c.req.param("id");
    const sess = await services.sessions.get({
      tenantId: c.var.tenant_id,
      sessionId: id,
    });
    if (!sess) return c.json({ error: "Session not found" }, 404);
    return openSse(c, router, id);
  });

  // ── Trajectory ────────────────────────────────────────────────────────
  app.get("/:id/trajectory", async (c) => {
    const services = resolveServices(deps.services, c);
    const router = resolveRouter(deps.router, c);
    const id = c.req.param("id");
    const sess = await services.sessions.get({
      tenantId: c.var.tenant_id,
      sessionId: id,
    });
    if (!sess) return c.json({ error: "Session not found" }, 404);
    try {
      const trajectory = await router.getTrajectory(sess as never, {
        fetchEnvironmentConfig: () =>
          deps.loadEnvironment
            ? deps.loadEnvironment({
                tenantId: c.var.tenant_id,
                environmentId: (sess as unknown as { environment_id: string }).environment_id,
              })
            : Promise.resolve(null),
      });
      return c.json(trajectory);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return c.json({ error: msg }, 500);
    }
  });

  // ── Pending events (AMA) ──────────────────────────────────────────────
  // GET /v1/sessions/:id/pending — list user.* events enqueued but not
  // yet drained by the harness. Forwards opaque query string (?session_
  // thread_id, ?include_cancelled) to the SessionRouter.
  app.get("/:id/pending", async (c) => {
    const services = resolveServices(deps.services, c);
    const router = resolveRouter(deps.router, c);
    const tenantId = c.var.tenant_id;
    const sessionId = c.req.param("id");
    const sess = await services.sessions.get({ tenantId, sessionId });
    if (!sess) return c.json({ error: "Session not found" }, 404);
    const url = new URL(c.req.url);
    const result = await router.getPending(sessionId, { rawSearch: url.search });
    return new Response(result.body, {
      status: result.status,
      headers: { "content-type": "application/json" },
    });
  });

  // ── LLM call body fetch ───────────────────────────────────────────────
  // GET /v1/sessions/:id/llm-calls/:event_id — read the persisted full
  // LLM request/response body for one span.model_request_end event.
  // CF reads from R2 (FILES_BUCKET); other runtimes return 501.
  app.get("/:id/llm-calls/:event_id", async (c) => {
    const services = resolveServices(deps.services, c);
    const router = resolveRouter(deps.router, c);
    const tenantId = c.var.tenant_id;
    const sessionId = c.req.param("id");
    const eventId = c.req.param("event_id");
    const sess = await services.sessions.get({ tenantId, sessionId });
    if (!sess) return c.json({ error: "Session not found" }, 404);
    const result = await router.getLlmCallBody(tenantId, sessionId, eventId);
    return new Response(result.body, {
      status: result.status,
      headers: {
        "content-type": result.contentType,
        ...(("contentLength" in result && result.contentLength != null)
          ? { "content-length": String(result.contentLength) }
          : {}),
      },
    });
  });

  // ── Debug recovery ────────────────────────────────────────────────────
  app.post("/:id/__debug_recovery__", async (c) => {
    if (!deps.debugRecoveryToken) return c.json({ error: "not found" }, 404);
    const provided =
      c.req.header("x-debug-token") ??
      (c.req.header("authorization") ?? "").replace(/^Bearer\s+/i, "");
    if (provided !== deps.debugRecoveryToken) {
      return c.json({ error: "Forbidden" }, 403);
    }
    const services = resolveServices(deps.services, c);
    const router = resolveRouter(deps.router, c);
    const id = c.req.param("id");
    const sess = await services.sessions.get({
      tenantId: c.var.tenant_id,
      sessionId: id,
    });
    if (!sess) return c.json({ error: "Session not found" }, 404);
    const r = await router.triggerDebugRecovery(id, provided);
    return new Response(r.body, {
      status: r.status,
      headers: { "content-type": "application/json" },
    });
  });

  // ── Exec ──────────────────────────────────────────────────────────────
  app.post("/:id/exec", async (c) => {
    const services = resolveServices(deps.services, c);
    const router = resolveRouter(deps.router, c);
    const id = c.req.param("id");
    const sess = await services.sessions.get({
      tenantId: c.var.tenant_id,
      sessionId: id,
    });
    if (!sess) return c.json({ error: "Session not found" }, 404);
    const body = await c.req
      .json<{ command: string; timeout_ms?: number }>()
      .catch(() => ({ command: "" }));
    if (!body.command) return c.json({ error: "command is required" }, 400);
    try {
      const r = await router.exec(id, body);
      return c.json(r);
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : String(err) },
        500,
      );
    }
  });

  // ── Files (sandbox path → file_id promotion) ──────────────────────────
  app.post("/:id/files", async (c) => {
    const services = resolveServices(deps.services, c);
    const router = resolveRouter(deps.router, c);
    const id = c.req.param("id");
    const t = c.var.tenant_id;
    const sess = await services.sessions.get({ tenantId: t, sessionId: id });
    if (!sess) return c.json({ error: "Session not found" }, 404);
    const body = await c.req.json<{
      path: string;
      filename?: string;
      media_type?: string;
      downloadable?: boolean;
    }>();
    if (!body.path) return c.json({ error: "path is required" }, 400);
    if (!deps.lifecycle?.promoteSandboxFile) {
      return c.json({ error: "filesBlob not configured on this server" }, 500);
    }
    const buf = await router.readSandboxFile(id, body.path);
    if (!buf) return c.json({ error: "Cannot read sandbox path" }, 400);
    const filename = body.filename || body.path.split("/").pop() || "file";
    const ext = filename.toLowerCase().split(".").pop() || "";
    const guess: Record<string, string> = {
      pdf: "application/pdf", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg",
      gif: "image/gif", webp: "image/webp", txt: "text/plain", md: "text/markdown",
      csv: "text/csv", json: "application/json",
    };
    const mediaType = body.media_type || guess[ext] || "application/octet-stream";
    const downloadable = body.downloadable === undefined ? true : body.downloadable === true;
    const row = await deps.lifecycle.promoteSandboxFile({
      tenantId: t,
      sessionId: id,
      createdBy: c.var.auth_actor ?? (c.var.user_id
        ? { type: "user", id: c.var.user_id }
        : { type: "system", id: "legacy" }),
      sandboxPath: body.path,
      filename,
      mediaType,
      downloadable,
      bytes: buf,
    });
    return c.json(row, 201);
  });

  // ── Resources ─────────────────────────────────────────────────────────
  app.post("/:id/resources", async (c) => {
    const services = resolveServices(deps.services, c);
    const sessionId = c.req.param("id");
    const t = c.var.tenant_id;
    const body = await c.req.json<{
      type: "file" | "memory_store" | "paperless_document";
      connection_id?: string;
      document_id?: number;
      version_id?: number;
      variant?: "original" | "archive";
      file_id?: string;
      memory_store_id?: string;
      mount_path?: string;
      access?: "read_write" | "read_only";
      instructions?: string;
    }>();
    if (!body.type) return c.json({ error: "type is required" }, 400);
    if (body.type === "file") {
      if (!body.file_id) return c.json({ error: "file_id is required for file resources" }, 400);
    }
    if (body.type === "memory_store" && !body.memory_store_id) {
      return c.json({ error: "memory_store_id is required for memory_store resources" }, 400);
    }
    if (body.type === "paperless_document" && !deps.resolvePaperlessDocument) return c.json({ error: "Paperless document resources are unavailable" }, 422);
    const mountPathError = body.type === "memory_store"
      ? validateMemoryMountPath(body.mount_path)
      : undefined;
    if (mountPathError) return c.json({ error: mountPathError }, 400);
    try {
      let fileId = body.file_id;
      if (body.type === "file" && body.file_id && deps.lifecycle?.fileExists) {
        const exists = await deps.lifecycle.fileExists({
          tenantId: t,
          fileId: body.file_id,
        });
        if (!exists) return c.json({ error: "File not found" }, 404);
      }
      if (body.type === "file" && body.file_id && deps.validateSessionFile) {
        const limitError = await deps.validateSessionFile({ tenantId: t, sessionId, fileId: body.file_id });
        if (limitError) return c.json({ error: limitError }, 400);
      }
      let paperless: SessionResource | null = null;
      if (body.type === "paperless_document") {
        try {
          paperless = await deps.resolvePaperlessDocument!({ tenantId: t, actor: c.var.auth_actor,
            resource: body as Parameters<NonNullable<SessionRoutesDeps["resolvePaperlessDocument"]>>[0]["resource"] });
        } catch (error) {
          return c.json({ error: error instanceof Error ? error.message : "Paperless document binding failed" }, error instanceof Error && error.name === "PaperlessSelectionConflict" ? 409 : 422);
        }
      }
      const added = await services.sessions.addResource({
        tenantId: t,
        sessionId,
        resource: paperless ?? {
          type: body.type,
          file_id: fileId,
          memory_store_id: body.memory_store_id,
          mount_path: body.mount_path,
          access:
            body.type === "memory_store"
              ? body.access === "read_only"
                ? "read_only"
                : "read_write"
              : undefined,
          instructions:
            body.type === "memory_store" && typeof body.instructions === "string"
              ? body.instructions.slice(0, 4096)
              : undefined,
        } as never,
      });
      return c.json(added.resource, 201);
    } catch (err) {
      return mapSessionError(c, err);
    }
  });

  app.get("/:id/file-quota", async (c) => {
    if (!deps.getSessionFileQuota) return c.json({ error: "Session file quota is unavailable" }, 501);
    try {
      const quota = await deps.getSessionFileQuota({ tenantId: c.var.tenant_id, sessionId: c.req.param("id") });
      if (!quota) return c.json({ error: "Session not found" }, 404);
      return c.json(quota);
    } catch (err) {
      return mapSessionError(c, err);
    }
  });

  app.get("/:id/resources", async (c) => {
    const services = resolveServices(deps.services, c);
    try {
      const rs = await services.sessions.listResources({
        tenantId: c.var.tenant_id,
        sessionId: c.req.param("id"),
      });
      return c.json({
        data: rs.map((r) => r.resource),
        ...(deps.anthropicSdkCompat ? { next_page: null } : {}),
      });
    } catch (err) {
      return mapSessionError(c, err);
    }
  });

  app.get("/:id/resources/:resource_id", async (c) => {
    const services = resolveServices(deps.services, c);
    try {
      const row = await services.sessions.getResource({
        tenantId: c.var.tenant_id,
        sessionId: c.req.param("id"),
        resourceId: c.req.param("resource_id"),
      });
      if (!row) return c.json({ error: "Resource not found" }, 404);
      return c.json(row.resource);
    } catch (err) {
      return mapSessionError(c, err);
    }
  });

  app.post("/:id/resources/:resource_id", async (c) => {
    const services = resolveServices(deps.services, c);
    try {
      const body = await c.req.json<SessionResource>();
      if (!body || typeof body !== "object" || !body.type) {
        return c.json({ error: "resource body with `type` field is required" }, 400);
      }
      if (body.type === "paperless_document") return c.json({ error: "Pinned Paperless resources cannot be changed; remove and rebind" }, 422);
      const existing = await services.sessions.getResource({ tenantId: c.var.tenant_id, sessionId: c.req.param("id"), resourceId: c.req.param("resource_id") });
      if (existing?.type === "paperless_document") return c.json({ error: "Pinned Paperless resources cannot be changed; remove and rebind" }, 422);
      if (body.type === "file" && body.file_id && deps.validateSessionFile) {
        const limitError = await deps.validateSessionFile({ tenantId: c.var.tenant_id, sessionId: c.req.param("id"), fileId: body.file_id, excludeResourceId: existing?.id });
        if (limitError) return c.json({ error: limitError }, 400);
      }
      const mountPathError = body.type === "memory_store"
        ? validateMemoryMountPath(body.mount_path)
        : undefined;
      if (mountPathError) return c.json({ error: mountPathError }, 400);
      const row = await services.sessions.updateResource({
        tenantId: c.var.tenant_id,
        sessionId: c.req.param("id"),
        resourceId: c.req.param("resource_id"),
        resource: body,
      });
      return c.json(row.resource);
    } catch (err) {
      return mapSessionError(c, err);
    }
  });

  app.delete("/:id/resources/:resource_id", async (c) => {
    const services = resolveServices(deps.services, c);
    try {
      await services.sessions.deleteResource({
        tenantId: c.var.tenant_id,
        sessionId: c.req.param("id"),
        resourceId: c.req.param("resource_id"),
      });
      return c.json({
        type: deps.anthropicSdkCompat ? "session_resource_deleted" : "resource_deleted",
        id: c.req.param("resource_id"),
      });
    } catch (err) {
      return mapSessionError(c, err);
    }
  });

  // ── Threads ───────────────────────────────────────────────────────────
  app.get("/:id/threads", async (c) => {
    const services = resolveServices(deps.services, c);
    const router = resolveRouter(deps.router, c);
    const id = c.req.param("id");
    const sess = await services.sessions.get({
      tenantId: c.var.tenant_id,
      sessionId: id,
    });
    if (!sess) return c.json({ error: "Session not found" }, 404);
    const list = await router.listThreads(id);
    return c.json(list);
  });

  app.get("/:id/threads/:thread_id", async (c) => {
    const services = resolveServices(deps.services, c);
    const router = resolveRouter(deps.router, c);
    const id = c.req.param("id");
    const sess = await services.sessions.get({
      tenantId: c.var.tenant_id,
      sessionId: id,
    });
    if (!sess) return c.json({ error: "Session not found" }, 404);
    const r = await router.getThread(id, c.req.param("thread_id"));
    return new Response(r.body, {
      status: r.status,
      headers: { "content-type": "application/json" },
    });
  });

  app.post("/:id/threads/:thread_id/archive", async (c) => {
    const services = resolveServices(deps.services, c);
    const router = resolveRouter(deps.router, c);
    const id = c.req.param("id");
    const sess = await services.sessions.get({
      tenantId: c.var.tenant_id,
      sessionId: id,
    });
    if (!sess) return c.json({ error: "Session not found" }, 404);
    const r = await router.archiveThread(id, c.req.param("thread_id"));
    return new Response(r.body, {
      status: r.status,
      headers: { "content-type": "application/json" },
    });
  });

  app.get("/:id/threads/:thread_id/events", async (c) => {
    const services = resolveServices(deps.services, c);
    const router = resolveRouter(deps.router, c);
    const id = c.req.param("id");
    const sess = await services.sessions.get({
      tenantId: c.var.tenant_id,
      sessionId: id,
    });
    if (!sess) return c.json({ error: "Session not found" }, 404);
    const after = c.req.query("after_seq");
    const limit = c.req.query("limit");
    const page = await router.getThreadEvents(id, c.req.param("thread_id"), {
      afterSeq: after !== undefined ? Number(after) : undefined,
      limit: limit !== undefined ? Number(limit) : undefined,
    });
    return c.json(page);
  });

  const openThreadStream = async (c: Context) => {
    const services = resolveServices(deps.services, c);
    const sessionId = c.req.param("id")!;
    const session = await services.sessions.get({
      tenantId: c.var.tenant_id,
      sessionId,
    });
    if (!session) return c.json({ error: "Session not found" }, 404);
    return openSse(
      c,
      resolveRouter(deps.router, c),
      sessionId,
      c.req.param("thread_id"),
    );
  };
  app.get("/:id/threads/:thread_id/stream", openThreadStream);
  app.get("/:id/threads/:thread_id/events/stream", openThreadStream);

  // ── Outputs (R2 / local FS — adapter-driven) ──────────────────────────
  app.get("/:id/outputs", async (c) => {
    if (!deps.outputs) return c.json({
      data: [],
      has_more: false,
      session_outputs: { mode: "unsupported" as const },
    });
    const services = resolveServices(deps.services, c);
    const id = c.req.param("id");
    const t = c.var.tenant_id;
    const sess = await services.sessions.get({ tenantId: t, sessionId: id });
    if (!sess) return c.json({ error: "Session not found" }, 404);
    const data = await deps.outputs.list(t, id);
    const artifacts = deps.outputs.listArtifacts ? await deps.outputs.listArtifacts(t, id) : undefined;
    const collection = deps.outputs.readCollection ? await deps.outputs.readCollection(t, id) : undefined;
    const deliveries = sess.environment_id && deps.listArtifactDeliveries
      ? await deps.listArtifactDeliveries({ tenantId: t, sessionId: id, environmentId: sess.environment_id }) : undefined;
    const session_outputs = deps.sessionOutputsCapability
      ? await deps.sessionOutputsCapability({ tenantId: t, session: sess })
      : { mode: "unknown" as const };
    return c.json({ data: data ?? [], ...(artifacts ? { artifacts } : {}), ...(collection ? { collection } : {}), ...(deliveries ? { deliveries } : {}), has_more: false, session_outputs });
  });

  app.post("/:id/outputs/collect-directory", async (c) => {
    if (!deps.collectOutputDirectory) return c.json({ error: "Output collection is unsupported" }, 501);
    const tenantId = c.var.tenant_id;
    const sessionId = c.req.param("id");
    const services = resolveServices(deps.services, c);
    const session = await services.sessions.get({ tenantId, sessionId });
    if (!session) return c.json({ error: "Session not found" }, 404);
    if (!session.environment_id) return c.json({ error: "Session has no external environment" }, 409);
    return c.json(await deps.collectOutputDirectory({ tenantId, sessionId, environmentId: session.environment_id }));
  });

  app.post("/:id/outputs/collect", async (c) => {
    if (!deps.collectOutput || !deps.outputs?.listArtifacts) return c.json({ error: "Output collection is unsupported" }, 501);
    const body = await c.req.json().catch(() => null) as { relative_path?: unknown; scope?: unknown; response_seq?: unknown; attach_to_response_seq?: unknown } | null;
    const relativePath = body?.relative_path;
    const workspace = body?.scope === "workspace";
    const responseSeq = body?.response_seq;
    const attachToResponseSeq = body?.attach_to_response_seq;
    if ((body?.scope !== undefined && !workspace && body.scope !== "outputs") ||
        (responseSeq !== undefined && attachToResponseSeq !== undefined) ||
        [responseSeq, attachToResponseSeq].some((seq) => seq !== undefined &&
          (!workspace || typeof seq !== "number" || !Number.isSafeInteger(seq) || seq < 1))) {
      return c.json({ error: "Invalid output scope or response_seq" }, 400);
    }
    if (workspace && !isWorkspaceArtifactRelativePath(relativePath)) return c.json({ error: "Invalid workspace output path" }, 400);
    if (typeof relativePath !== "string" || relativePath.length < 1 || relativePath.length > 512 ||
        relativePath.startsWith("/") || relativePath.includes("\\") || /[\x00-\x1f\x7f]/.test(relativePath) ||
        relativePath === "__oma_inventory__" || relativePath.split("/").some((part) => !part || part === "." || part === "..")) {
      return c.json({ error: "Invalid output relative_path" }, 400);
    }
    const sessionId = c.req.param("id");
    const tenantId = c.var.tenant_id;
    const services = resolveServices(deps.services, c);
    const session = await services.sessions.get({ tenantId, sessionId });
    if (!session) return c.json({ error: "Session not found" }, 404);
    if (!session.environment_id) return c.json({ error: "Session has no external environment" }, 409);
    try {
      const artifact = await deps.collectOutput({ tenantId, sessionId, environmentId: session.environment_id, relativePath,
        ...(workspace ? { workspace: true } : {}), ...(typeof responseSeq === "number" ? { responseSeq } : {}),
        ...(typeof attachToResponseSeq === "number" ? { attachToResponseSeq } : {}) });
      return c.json(artifact, 201);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const status = /invalid workspace output path/i.test(message) ? 400
        : /unsupported|no live sandbox|changed since|unknown output candidate/i.test(message) ? 409 : /limit|large|exceed/i.test(message) ? 413 : 502;
      return c.json({ error: message }, status);
    }
  });

  app.get("/:id/outputs/publications", async (c) => {
    if (!deps.paperlessPublications) return c.json({ error: "Publication unavailable" }, 501);
    if (!c.var.auth_actor) return c.json({ error: "Authenticated principal required" }, 403);
    return c.json({ data: await deps.paperlessPublications.list({ tenantId: c.var.tenant_id, sessionId: c.req.param("id"), actor: c.var.auth_actor }) });
  });
  app.post("/:id/outputs/publications", async (c) => {
    if (!deps.paperlessPublications) return c.json({ error: "Publication unavailable" }, 501);
    if (!c.var.auth_actor) return c.json({ error: "Authenticated principal required" }, 403);
    try {
      const result = await deps.paperlessPublications.publish({ tenantId: c.var.tenant_id, sessionId: c.req.param("id"), actor: c.var.auth_actor, body: await c.req.json().catch(() => null) });
      return c.json(result, 202);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return c.json({ error: message }, /^(Invalid|Only mode|Expected)/i.test(message) ? 400 : /authorized|credential|principal/i.test(message) ? 403 : 409);
    }
  });
  app.get("/:id/outputs/publications/:publicationId", async (c) => {
    if (!deps.paperlessPublications) return c.json({ error: "Publication unavailable" }, 501);
    if (!c.var.auth_actor) return c.json({ error: "Authenticated principal required" }, 403);
    try {
      const result = await deps.paperlessPublications.retrieve({ tenantId: c.var.tenant_id, sessionId: c.req.param("id"), actor: c.var.auth_actor, id: c.req.param("publicationId") });
      return result ? c.json(result) : c.json({ error: "Publication not found" }, 404);
    } catch (error) {
      return c.json({ error: error instanceof Error ? error.message : String(error) }, 403);
    }
  });

  app.get("/:id/outputs/artifacts/:artifactId", async (c) => {
    if (!deps.outputs?.readArtifact) return c.json({ error: "Artifact download is unsupported" }, 404);
    const artifactId = c.req.param("artifactId");
    if (!/^artifact-[a-f0-9]{64}$/.test(artifactId)) {
      return c.json({ error: "Invalid artifact ID" }, 400);
    }
    const sessionId = c.req.param("id");
    const obj = await deps.outputs.readArtifact(c.var.tenant_id, sessionId, artifactId);
    if (!obj) return c.json({ error: "Artifact not found" }, 404);
    const headers = new Headers({ "Content-Type": obj.contentType, "Content-Length": String(obj.size) });
    if (obj.attachmentFilename) {
      const filename = encodeURIComponent(obj.attachmentFilename).replace(/['()*]/g, (char) => "%" + char.charCodeAt(0).toString(16).toUpperCase());
      headers.set("Content-Disposition", "attachment; filename*=UTF-8''" + filename);
      headers.set("X-Content-Type-Options", "nosniff");
    }
    return new Response(obj.body, { headers });
  });

  app.get("/:id/outputs/:filename", async (c) => {
    if (!deps.outputs) return c.json({ error: "outputs not configured" }, 404);
    const services = resolveServices(deps.services, c);
    const id = c.req.param("id");
    const filename = c.req.param("filename");
    if (filename.includes("..") || filename.includes("/") || filename.includes("\\")) {
      return c.json({ error: "Invalid filename" }, 400);
    }
    const sess = await services.sessions.get({
      tenantId: c.var.tenant_id,
      sessionId: id,
    });
    if (!sess) return c.json({ error: "Session not found" }, 404);
    const obj = await deps.outputs.read(c.var.tenant_id, id, filename);
    if (!obj) return c.json({ error: "Output file not found" }, 404);
    return new Response(obj.body, {
      headers: {
        "Content-Type": obj.contentType,
        "Content-Length": String(obj.size),
        "Content-Disposition": `attachment; filename="${filename}"`,
      },
    });
  });

  // Re-export utility imports referenced only when no path hits — keeps
  // the bundler from tree-shaking shared/file-storage symbols that
  // CF callers expect at runtime.
  void generateFileId;
  void guessSessionOutputMime;
  void nanoid;

  return app;
}

function validateMemoryMountPath(path: string | undefined): string | undefined {
  if (path === undefined || path === "") return undefined;
  if (path.includes("\\") || path.includes("\0")) {
    return "mount_path must be a POSIX path";
  }
  if (path.split("/").some((part) => part === "." || part === "..")) {
    return "mount_path must not contain . or .. path segments";
  }
  if (path.length > 512) return "mount_path must be at most 512 characters";
  return undefined;
}

async function openSse(
  c: Context<Vars>,
  router: SessionRouter,
  sessionId: string,
  threadId?: string,
): Promise<Response> {
  const lastEventId = parseInt(c.req.header("Last-Event-ID") ?? "", 10);
  // Spec-vs-extension opt-in (default = Anthropic-spec wire behavior):
  //   ?include=chunks  → admit OMA extension events (chunks, lifecycle,
  //                      system.*, session.warning, extra spans)
  //   ?replay=1        → replay full persisted history before tailing
  //                      (Last-Event-ID also implies replay-from-seq, so
  //                      callers can resume cleanly without flag awareness)
  // See SPEC_EVENT_TYPES in @open-managed-agents/api-types for the spec set.
  const include = (c.req.query("include") ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const replay = c.req.query("replay") === "1";
  const handle = await router.streamEvents(sessionId, {
    threadId,
    lastEventId: Number.isFinite(lastEventId) ? lastEventId : undefined,
    replay,
    include,
  });
  const enc = new TextEncoder();
  let closed = false;
  const closeHandle = () => {
    if (closed) return;
    closed = true;
    handle.close();
  };
  const safeEnqueue = (controller: ReadableStreamDefaultController<Uint8Array>, chunk: string) => {
    if (closed) return false;
    try {
      controller.enqueue(enc.encode(chunk));
      return true;
    } catch {
      closeHandle();
      return false;
    }
  };
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        if (!safeEnqueue(controller, "retry: 1000\n\n")) return;
        for await (const frame of handle) {
          let seq: number | undefined;
          let evType: string | undefined;
          try {
            const parsed = JSON.parse(frame.data) as { seq?: number; type?: string };
            seq = parsed.seq;
            evType = parsed.type;
          } catch {
            /* ignore */
          }
          // Emit SSE-named events ("event: <type>") in addition to the
          // data line. Anthropic's official SDKs use the SSE event-name
          // field as the discriminator (see anthropic-sdk-python
          // _streaming.py:84-130) and never yield frames where it's
          // missing — without this line the SDK's iterator hangs forever
          // even though the wire is delivering events.
          const eventLine = evType ? `event: ${evType}\n` : "";
          const idLine = seq !== undefined ? `id: ${seq}\n` : "";
          if (!safeEnqueue(controller, `${eventLine}${idLine}data: ${frame.data}\n\n`)) return;
        }
      } finally {
        closeHandle();
        try {
          controller.close();
        } catch {
          /* ignore */
        }
      }
    },
    cancel: () => closeHandle(),
  });
  c.req.raw.signal?.addEventListener("abort", () => closeHandle());
  return new Response(stream, {
    headers: {
      "content-type": "text/event-stream",
      "cache-control": "no-cache, no-transform",
      "x-accel-buffering": "no",
    },
  });
}
