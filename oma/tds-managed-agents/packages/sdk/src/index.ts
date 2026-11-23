import { Client, type ClientOptions } from "./client.js";
import { AgentsResource } from "./resources/agents.js";
import { EnvironmentsResource } from "./resources/environments.js";
import { SessionsResource } from "./resources/sessions.js";
import { MemoryStoresResource } from "./resources/memory-stores.js";
import { DreamsResource } from "./resources/dreams.js";
import { WebhookSubscriptionsResource } from "./resources/webhook-subscriptions.js";
import { AppsResource } from "./resources/apps.js";
import { ArtifactsResource } from "./resources/artifacts.js";
import { FilesResource } from "./resources/files.js";
import { SkillsResource } from "./resources/skills.js";
import { VaultsResource } from "./resources/vaults.js";
import { AnalyticsResource } from "./resources/analytics.js";
import { ModelCardsResource } from "./resources/model-cards.js";
import { ApiKeysResource } from "./resources/api-keys.js";
import { EvaluationPlansResource } from "./resources/evaluation-plans.js";
import { AgentSchedulesResource } from "./resources/agent-schedules.js";
import { WorkflowRunsResource } from "./resources/workflow-runs.js";
import { AskOmaBuilderResource } from "./resources/ask-oma-builder.js";
import { AskOmaResource } from "./resources/ask-oma.js";
import { AskOmaSettingsResource } from "./resources/ask-oma-settings.js";
import { NotificationSettingsResource } from "./resources/notification-settings.js";
import { AgentPackagesResource } from "./resources/agent-packages.js";
import { EvalsResource } from "./resources/evals.js";
import { AccessResource } from "./resources/access.js";
import { HarnessesResource } from "./resources/harnesses.js";
import { McpResource, McpRegistryResource } from "./resources/mcp.js";
import { ModelsResource } from "./resources/models.js";
import { PaperlessConnectionsResource } from "./resources/paperless-connections.js";

export { OpenMAError } from "./errors.js";
export { parseSSE } from "./sse.js";
export type { ClientOptions } from "./client.js";
export type * from "./types.js";
export type * from "./package-types.js";
export type * from "./eval-types.js";
export type * from "./resources/access.js";
export type * from "./generated/ask-oma-builder.js";
export type * from "./generated/ask-oma.js";
export type * from "./resources/ask-oma-settings.js";
export type * from "./resources/harnesses.js";
export type * from "./resources/mcp.js";
export type * from "./resources/models.js";
export type * from "./resources/paperless-connections.js";
export type { StartPackageTestInput, PackageTestResponse } from "./resources/agent-packages.js";
export type {
  CreateAgentInput,
  UpdateAgentInput,
  ListAgentsOptions,
  AgentExtensionsInput,
  AgentPresentationInput,
  AgentMcpRequirementsOptions,
  AgentMcpRequirement,
} from "./resources/agents.js";
export type {
  CreateSessionInput,
  CreateSessionOptions,
  SessionUserEvent,
  ListPendingSessionEventsOptions,
  PendingSessionEvent,
  SessionOutput,
  CollectedSessionArtifact,
  SessionOutputCollection,
  SessionArtifactDelivery,
  SessionOutputDeliveryPolicy,
  CollectSessionOutputInput,
  ListSessionOutputsResponse,
  DownloadSessionOutputOptions,
  PublishSessionArtifactInput,
  SessionArtifactPublication,
  UpdateSessionInput,
  SessionAgentReference,
  SessionResourceInput,
  AddSessionResourceInput,
  UpdateSessionResourceInput,
  ListSessionsOptions,
  ListEventsOptions,
  ChatOptions,
  ChatCompleteOptions,
  ChatCompleteResult,
  TailOptions,
  ShareSessionResponseInput,
  CreateSessionBranchResponse,
  SetSessionIterationBaselineResponse,
  SessionBranchSummary,
} from "./resources/sessions.js";
export type {
  NotificationChannel,
  SmtpSecurity,
  NotificationSmtp,
  NotificationEndpoint,
  CreateNotificationSmtpInput,
  CreateNotificationEndpointInput,
} from "./resources/notification-settings.js";
export type {
  CreateEnvironmentInput,
  UpdateEnvironmentInput,
  ListEnvironmentsOptions,
} from "./resources/environments.js";
export type {
  MemoryStore,
  Memory,
  MemoryListItem,
  MemoryVersion,
  MemoryVersionListItem,
  WritePrecondition,
  CreateMemoryStoreInput,
  UpdateMemoryStoreInput,
  ListMemoryStoresOptions,
  CreateMemoryInput,
  ListMemoriesOptions,
  UpdateMemoryInput,
  ListMemoryVersionsOptions,
} from "./resources/memory-stores.js";
export type {
  CreateDreamInput,
  Dream,
  DreamError,
  DreamInput,
  DreamModel,
  DreamOutput,
  DreamStatus,
  DreamUsage,
  ListDreamsOptions,
  ListDreamsResponse,
} from "./resources/dreams.js";
export type {
  WebhookSessionEventType,
  WebhookSubscription,
  WebhookDelivery,
  CreatedWebhookSubscription,
  CreateWebhookSubscriptionInput,
  UpdateWebhookSubscriptionInput,
} from "./resources/webhook-subscriptions.js";
export type {
  App,
  AppOverview,
  AppUsageSummary,
  AppListItem,
  UnattributedSession,
  CreateAppInput,
  UpdateAppInput,
} from "./resources/apps.js";
export type {
  BuilderEvidenceSource,
  BuilderEvidenceDiscussion,
  BuilderEvidenceDiscussionList,
  BuilderEvidenceDiscussionSummary,
  BuilderEvidenceSubmissionInput,
  BuilderEvidencePreview,
  BuilderEvidenceDiscussionEvidence,
  BuilderEvidenceArtifact,
  BuilderEvidenceReply,
  BuilderEvidenceTrajectoryEvent,
  BuilderEvidenceTurn,
  BuilderEvidenceTurnInput,
  BuilderImprovement,
  BuilderImprovementTarget,
  BuilderImprovementProposalDraft,
  CreateBuilderImprovementProposalInput,
  BuilderImprovementRetest,
  BuilderImprovementProposal,
  BuilderImprovementDecision,
} from "./generated/api-types.js";
export type { ArtifactBundleManifest, ArtifactPreviewGrant } from "./generated/api-types.js";
export type { SavedArtifact, ListArtifactsOptions, ListArtifactsResponse } from "./resources/artifacts.js";
export type { CreateFileInput, FileMetadata, ListFilesOptions } from "./resources/files.js";
export type {
  CreateSkillInput,
  CreateSkillFromFilesInput,
  SkillFileInput,
  SkillFileEntry,
  SkillVersion,
  GithubSkillPreview,
  GithubSkillInstallInput,
  SkillVersionSummary,
  SkillMetadata,
  SkillGovernance,
  SkillGovernanceFinding,
} from "./resources/skills.js";
export type {
  Vault,
  Credential,
  CreateVaultInput,
  UpdateVaultInput,
  ListVaultsOptions,
  CreateCredentialInput,
  UpdateCredentialInput,
} from "./resources/vaults.js";
export type {
  AnalyticsGroup,
  AnalyticsReportOptions,
  UsageReportRow,
  AnalyticsReport,
  ResourceUsageWindow,
  ResourceUsageRecord,
  WorkspaceResourceUsage,
  WorkspaceAgentUsage,
  WorkspaceSessionExample,
  WorkspaceSessionExamples,
} from "./resources/analytics.js";
export type {
  ProbeModelCardInput,
  CreateModelCardInput,
  UpdateModelCardInput,
  ModelCardProbeResult,
  CreatedModelCard,
} from "./resources/model-cards.js";
export type { ApiKeyRole, ApiKeyMetadata, CreatedApiKey } from "./resources/api-keys.js";
export type { CreateEvaluationPlanInput, CreateEvaluationPlanRevisionInput } from "./resources/evaluation-plans.js";
export type { AgentSchedule, ScheduleStatus, ScheduleResource, ScheduleNotification, CreateAgentScheduleInput, UpdateAgentScheduleInput } from "./resources/agent-schedules.js";
export type { WorkflowRun, WorkflowRunStatus, CreateWorkflowRunInput } from "./resources/workflow-runs.js";

/**
 * Official TypeScript SDK for openma — typed REST + SSE streaming.
 *
 * ```ts
 * import { OpenMA } from "@openma/sdk";
 *
 * const oma = new OpenMA({ apiKey: process.env.OMA_API_KEY! });
 *
 * // Streaming chat — async iterator over typed events
 * for await (const ev of oma.sessions.chat(sessionId, "Hello")) {
 *   if (ev.type === "agent.message_chunk") process.stdout.write(ev.delta);
 * }
 *
 * // Or the high-level helper that returns assembled text + tool history
 * const reply = await oma.sessions.chatComplete(sessionId, "Hello");
 * console.log(reply.text);
 *
 * // Long-lived tail — never closes; replays history on connect
 * for await (const ev of oma.sessions.tail(sessionId)) { ... }
 *
 * // Memory store CRUD (Anthropic Managed Agents Memory contract)
 * const store = await oma.memoryStores.create({ name: "User Preferences" });
 * await oma.memoryStores.memories.create(store.id, {
 *   path: "/preferences/formatting.md",
 *   content: "Always use tabs.",
 * });
 *
 * // Dreams (memory curation)
 * const dream = await oma.dreams.create({
 *   inputs: [{ type: "memory_store", memory_store_id: store.id }],
 *   model: "claude-sonnet-4-6",
 * });
 * ```
 *
 * Runs anywhere `fetch` exists: Node ≥ 20, Bun, Deno, browsers,
 * Cloudflare Workers. Auth is `x-api-key` (or cookie `bearer` when
 * embedded in the Console). Errors throw `OpenMAError` with
 * `{ status, body, raw }` for switching on.
 */
export class OpenMA {
  readonly client: Client;
  readonly agents: AgentsResource;
  readonly sessions: SessionsResource;
  readonly environments: EnvironmentsResource;
  readonly memoryStores: MemoryStoresResource;
  readonly dreams: DreamsResource;
  readonly webhookSubscriptions: WebhookSubscriptionsResource;
  readonly apps: AppsResource;
  readonly artifacts: ArtifactsResource;
  readonly files: FilesResource;
  readonly skills: SkillsResource;
  readonly vaults: VaultsResource;
  readonly analytics: AnalyticsResource;
  readonly modelCards: ModelCardsResource;
  readonly apiKeys: ApiKeysResource;
  readonly evaluationPlans: EvaluationPlansResource;
  readonly agentSchedules: AgentSchedulesResource;
  readonly workflowRuns: WorkflowRunsResource;
  readonly askOmaBuilder: AskOmaBuilderResource;
  readonly askOma: AskOmaResource;
  readonly askOmaSettings: AskOmaSettingsResource;
  readonly notificationSettings: NotificationSettingsResource;
  readonly agentPackages: AgentPackagesResource;
  readonly evals: EvalsResource;
  readonly access: AccessResource;
  readonly harnesses: HarnessesResource;
  readonly mcp: McpResource;
  readonly mcpRegistry: McpRegistryResource;
  readonly models: ModelsResource;
  readonly paperlessConnections: PaperlessConnectionsResource;

  constructor(opts: ClientOptions) {
    this.client = new Client(opts);
    this.agents = new AgentsResource(this.client);
    this.sessions = new SessionsResource(this.client);
    this.environments = new EnvironmentsResource(this.client);
    this.memoryStores = new MemoryStoresResource(this.client);
    this.dreams = new DreamsResource(this.client);
    this.webhookSubscriptions = new WebhookSubscriptionsResource(this.client);
    this.apps = new AppsResource(this.client);
    this.artifacts = new ArtifactsResource(this.client);
    this.files = new FilesResource(this.client);
    this.skills = new SkillsResource(this.client);
    this.vaults = new VaultsResource(this.client);
    this.analytics = new AnalyticsResource(this.client);
    this.modelCards = new ModelCardsResource(this.client);
    this.apiKeys = new ApiKeysResource(this.client);
    this.evaluationPlans = new EvaluationPlansResource(this.client);
    this.agentSchedules = new AgentSchedulesResource(this.client);
    this.workflowRuns = new WorkflowRunsResource(this.client);
    this.askOmaBuilder = new AskOmaBuilderResource(this.client);
    this.askOma = new AskOmaResource(this.client);
    this.askOmaSettings = new AskOmaSettingsResource(this.client);
    this.notificationSettings = new NotificationSettingsResource(this.client);
    this.agentPackages = new AgentPackagesResource(this.client);
    this.evals = new EvalsResource(this.client);
    this.access = new AccessResource(this.client);
    this.harnesses = new HarnessesResource(this.client);
    this.mcp = new McpResource(this.client);
    this.mcpRegistry = new McpRegistryResource(this.client);
    this.models = new ModelsResource(this.client);
    this.paperlessConnections = new PaperlessConnectionsResource(this.client);
  }

  /** Supported escape hatch for stable OMA endpoints without a dedicated wrapper. */
  raw(method: string, path: string, init?: Parameters<Client["raw"]>[2]): Promise<Response> {
    return this.client.raw(method, path, init);
  }
}
