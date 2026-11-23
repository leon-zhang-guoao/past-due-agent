import { useEffect, useMemo, useState, useRef } from "react";
import { useParams, Link, useLocation, useNavigate } from "react-router";
import {
  ArrowUpIcon,
  CopyIcon,
  MoreHorizontalIcon,
  FilesIcon,
  PencilIcon,
  MailIcon,
  MessageCircleIcon,
  Share2Icon,
  SparklesIcon,
  GitBranchIcon,
} from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { useApi } from "../lib/api";
import { ResponseFeedbackActions } from "./session-detail/ResponseFeedbackActions";
import { SessionAgentVersionStatus } from "./session-detail/SessionAgentVersionStatus";
import { useApiQuery } from "../lib/useApiQuery";
import { useWorkspaceRole } from "../hooks/useWorkspaceRole";
import { sessionEventKey } from "../lib/session-event-key";
import { toast } from "sonner";
import { Markdown } from "../components/Markdown";
import { AskOmaScopeNotice, type AskOmaScope } from "../components/AskOmaScopeNotice";
import { PresentationBlocks, consolePresentationRegistry } from "../components/presentation/PresentationBlocks";
import { formatDuration, formatRelative, shortenId } from "../lib/format";
import { Badge, StatusPill } from "../components/Badge";
import { Modal } from "../components/Modal";
import { Button } from "@/components/ui/button";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  AgentIcon,
  ClockIcon,
  DurationIcon,
  EnvIcon,
  HarnessIcon,
  SlackIcon,
  VaultIcon,
} from "../components/icons";
import { ArtifactDownloadLink, canPreviewArtifact, collectedArtifactPreview, FilesPanel, ResourcePanel, formatOutputBytes, type ArtifactDelivery, type ArtifactPublication, type CollectedArtifact } from "./session-detail/Panels";
import { ArtifactPreview } from "./session-detail/ArtifactPreview";
import { SaveArtifactButton } from "./session-detail/SaveArtifactButton";
import { PaperlessDocumentPicker } from "./session-detail/PaperlessDocumentPicker";
import { ActionPanel } from "./session-detail/ActionPanel";
import { deriveActionRequests, type ActionRequest } from "./session-detail/action-requests";
import { consoleActionRendererRegistry } from "./session-detail/console-action-renderer-registry";
import {
  resolveHarnessManifest,
  supportsHarnessCapability,
  type HarnessRegistryResponse,
} from "../lib/harnesses";
import {
  assignDeepAgentsReviewerOutputThreads,
  deepAgentsThreadIdForTask,
  labelDeepAgentsThreads,
  type SessionThreadSummary,
} from "./session-detail/deepagents-thread-label";
import {
  TrajectoryOutcomeChip,
  TrajectoryRewardChip,
  TrajectoryViewerModal,
} from "./session-detail/Trajectory";
import { EventsView } from "./session-detail/EventsView";
import { TimelineView } from "../components/timeline/TimelineView";
import type { Event } from "../lib/events";
import {
  countByCategory,
  filterByCategory,
  CATEGORY_LABELS,
  EVENT_CATEGORIES,
  type EventCategory,
} from "../lib/event-classify";
import type { Trajectory, TrajectoryOutcome } from "../lib/trajectory";
import { rewardHeadline, outcomeToStatusTone } from "../lib/trajectory";
// ai-elements primitives — used to render the chat surface (messages,
// reasoning blocks, tool calls, prompt input). The components/ai-elements/
// directory is shadcn-style copy-paste so we own + customize them locally.
import {
  Conversation,
  ConversationContent,
  ConversationScrollButton,
} from "../components/ai-elements/conversation";
import { Message, MessageContent } from "../components/ai-elements/message";
import {
  Reasoning,
  ReasoningTrigger,
  ReasoningContent,
} from "../components/ai-elements/reasoning";
import {
  Tool,
  ToolHeader,
  ToolContent,
  ToolInput,
  ToolOutput,
} from "../components/ai-elements/tool";
import {
  PromptInput,
  PromptInputTextarea,
  PromptInputHeader,
  PromptInputFooter,
  PromptInputTools,
  PromptInputSubmit,
  PromptInputButton,
  usePromptInputAttachments,
} from "../components/ai-elements/prompt-input";
import { CodeBlock } from "../components/ai-elements/code-block";
import { SESSION_FILE_LIMITS, type FileRecord, type ListSessionResponseFeedbackResponse, type SessionFileQuota, type SessionResource, type SessionResponseFeedback } from "@open-managed-agents/api-types";
import {
  agentPreparationStage,
  isNewerSessionStatusEvent,
  nextAwaitingAgentActivity,
  shouldShowAgentBusyIndicator,
} from "./session-detail/agent-activity";
import {
  deriveDeepAgentsTodoPlans,
  sessionEventProjectionKey,
} from "./session-detail/deepagents-todo-plan";
import { DeepAgentsTodoPlanCard } from "./session-detail/DeepAgentsTodoPlanCard";
import { deriveDeepAgentsRuntimeEvidence } from "./session-detail/deepagents-runtime-evidence";

interface MessageAttachmentDisplay {
  file_id?: string;
  resource_id?: string;
  filename: string;
  source?: "paperless";
  version_id?: number;
  variant?: string;
  checksum?: string;
}

type View = "chat" | "debug" | "resources";
type DebugView = "events" | "timeline";
export const SESSION_MESSAGE_FILE_ACCEPT = "image/*,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.openxmlformats-officedocument.presentationml.presentation,application/zip,application/x-zip-compressed,text/html,text/plain,text/markdown,text/csv,message/rfc822,application/xml,text/xml,application/json,.txt,.md,.pdf,.doc,.docx,.xls,.xlsx,.pptx,.csv,.eml,.xml,.json,.zip,.html,.htm";
export type AskOmaAction =
  | "identify_errors"
  | "analyze_performance"
  | "trace_conversation_flow"
  | "suggest_improvements"
  | "root_cause_analysis"
  | "compare_configurations"
  | "custom";

export interface AskOmaModelInfo {
  id: string;
  provider: string;
  source: "org_default" | "deployment_default" | "legacy_anthropic";
}

export const ASSISTANT_CTA_CLASS =
  "border-amber-300/70 bg-linear-to-r from-amber-400 via-amber-300 to-orange-300 text-amber-950 shadow-sm shadow-amber-500/20 hover:from-amber-300 hover:via-amber-200 hover:to-orange-200 hover:shadow-md hover:shadow-amber-500/25";

type SandboxExecutionContext = NonNullable<Event["execution_context"]>;

interface SessionSandboxRecord {
  id: string;
  name: string;
  session_id: string;
  status: "spawning" | "running" | "exited" | "failed";
  provider: string;
  image: string;
  generation?: number;
  created_at: string;
  observed_at?: string;
}

/** The primary output may be a normal message or a renderer-backed presentation. */
export function latestAgentResponseKind(
  events: readonly Event[],
): "message" | "presentation" | undefined {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    if (events[index].type === "agent.message") return "message";
    if (events[index].type === "agent.presentation") return "presentation";
  }
  return undefined;
}

/** Explain an immediate model retry after a rejected presentation tool call. */
function isPresentationToolRetry(events: readonly Event[], index: number): boolean {
  const retry = events[index] as { type?: unknown; name?: unknown } | undefined;
  const result = events[index - 1] as { type?: unknown; is_error?: unknown; tool_use_id?: unknown } | undefined;
  const initial = events[index - 2] as { type?: unknown; name?: unknown; id?: unknown } | undefined;
  return retry?.type === "agent.tool_use"
    && retry.name === "present_response_blocks"
    && result?.type === "agent.tool_result"
    && result.is_error === true
    && initial?.type === "agent.tool_use"
    && initial.name === "present_response_blocks"
    && typeof initial.id === "string"
    && result.tool_use_id === initial.id;
}

/** A user.* event sitting in the server-side pending_events queue.
 *  Maintained client-side via system.user_message_pending /
 *  _promoted / _cancelled SSE frames. Server is authoritative on what's
 *  pending; client mirrors the row for outbox rendering only. */
interface PendingEntry {
  event_id: string;
  pending_seq: number;
  enqueued_at: number;
  session_thread_id: string;
  /** The full canonical user.* event the server enqueued. */
  event: Event;
}

interface MessageStreamState {
  text: string;
  threadId: string;
  indexedChunks?: Map<number, string>;
}

function isAskOmaSessionMetadata(metadata?: Record<string, unknown>): boolean {
  return metadata?.internal === true && (
    metadata.ask_oma_diagnostic === true
    || metadata.ask_oma_builder === true
    || metadata.ask_oma_read === "explain"
    || metadata.ask_oma_read === "inspect"
  );
}

function isEvalSessionMetadata(metadata?: Record<string, unknown>):
  | { runId: string; taskId?: string; trialIndex?: number }
  | undefined {
  const evalMetadata = metadata?.eval;
  if (!evalMetadata || typeof evalMetadata !== "object") return undefined;
  const value = evalMetadata as Record<string, unknown>;
  if (typeof value.run_id !== "string" || !value.run_id) return undefined;
  return {
    runId: value.run_id,
    ...(typeof value.task_id === "string" && value.task_id ? { taskId: value.task_id } : {}),
    ...(typeof value.trial_index === "number" ? { trialIndex: value.trial_index } : {}),
  };
}

export function SessionDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const fromApp = new URLSearchParams(location.search).get("from_app");
  const [showWorkspaceFiles, setShowWorkspaceFiles] = useState(false);
  const [attachingWorkspaceFileId, setAttachingWorkspaceFileId] = useState<string | null>(null);
  const applicationReturnPath = fromApp && /^app_[A-Za-z0-9_-]+$/.test(fromApp) ? `/apps/${fromApp}` : null;
  const { api, streamEvents } = useApi();
  const queryClient = useQueryClient();
  const responseFeedbackPath = id ? `/v1/sessions/${encodeURIComponent(id)}/response-feedback` : null;
  const {
    data: responseFeedback,
    isError: responseFeedbackError,
    isPlaceholderData: responseFeedbackPlaceholder,
    refetch: refetchResponseFeedback,
  } = useApiQuery<ListSessionResponseFeedbackResponse>(responseFeedbackPath, undefined, { quiet: true, staleTime: 0 });
  const feedbackByResponse = useMemo(() => new Map(
    responseFeedbackError || responseFeedbackPlaceholder ? [] :
      (responseFeedback?.responses ?? []).map(({ response_seq, feedback }) => [response_seq, feedback]),
  ), [responseFeedback, responseFeedbackError, responseFeedbackPlaceholder]);
  const updateResponseFeedback = (saved: SessionResponseFeedback) => {
    queryClient.setQueryData<ListSessionResponseFeedbackResponse>([responseFeedbackPath, {}], (current) =>
      current && {
        responses: current.responses.map((response) =>
          response.response_seq === saved.response_seq ? { ...response, feedback: saved } : response),
      },
    );
    void refetchResponseFeedback();
  };
  const renderResponseActions = (event: Event) => {
    if (!id || event.type !== "agent.message" || event.seq === undefined) return null;
    const feedback = feedbackByResponse.get(event.seq);
    return (
      <div className="flex flex-wrap items-center gap-2">
        {feedback !== undefined && <ResponseFeedbackActions key={`${id}:${event.seq}`} sessionId={id} responseSeq={event.seq}
          feedback={feedback} onSaved={updateResponseFeedback} />}
      </div>
    );
  };
  const { data: childBranchesResponse } = useApiQuery<{ data: Array<{ id: string; source_response_seq: number }> }>(id ? `/v1/sessions/${id}/branches` : null);
  const { canManage: canManageWorkspace } = useWorkspaceRole();
  const { data: workspaceFilesResponse, isLoading: workspaceFilesLoading } = useApiQuery<{
    data: FileRecord[];
  }>("/v1/files", { limit: "1000" });
  const { data: sessionResourcesResponse, refetch: refetchSessionResources } = useApiQuery<{
    data: SessionResource[];
  }>(id ? `/v1/sessions/${id}/resources` : null);
  const { data: sessionFileQuota, refetch: refetchSessionFileQuota } = useApiQuery<SessionFileQuota>(id ? `/v1/sessions/${id}/file-quota` : null);
  const { data: harnessesResponse } = useApiQuery<HarnessRegistryResponse>("/v1/harnesses");
  const workspaceFiles = useMemo(
    () => (workspaceFilesResponse?.data ?? []).filter((file) => !file.scope_id),
    [workspaceFilesResponse],
  );
  const attachedWorkspaceFileIds = useMemo(
    () => new Set(
      (sessionResourcesResponse?.data ?? [])
        .filter((resource) => resource.type === "file" && resource.file_id)
        .map((resource) => resource.file_id!),
    ),
    [sessionResourcesResponse],
  );
  const sessionFileUsage = {
    count: sessionFileQuota?.files_count ?? 0,
    totalBytes: sessionFileQuota?.total_bytes ?? 0,
  };
  const [stagedMessageFiles, setStagedMessageFiles] = useState<MessageAttachmentDisplay[]>([]);
  useEffect(() => {
    setStagedMessageFiles([]);
    setShowWorkspaceFiles(false);
  }, [id]);
  const stageMessageFiles = (files: MessageAttachmentDisplay[]) => {
    setStagedMessageFiles((current) => [
      ...current,
      ...files.filter((file) => !current.some((item) =>
        (item.resource_id ?? item.file_id) === (file.resource_id ?? file.file_id))),
    ]);
  };
  const stagePaperlessFiles = (resources: SessionResource[]) => {
    stageMessageFiles(resources.map((resource) => ({
      resource_id: resource.id, filename: resource.filename ?? `Document ${resource.document_id}`,
      source: "paperless", version_id: resource.version_id, variant: resource.variant, checksum: resource.checksum,
    })));
  };
  const [events, setEvents] = useState<Event[]>([]);
  /** In-flight assistant streams keyed by message_id. Each entry holds
   *  the deltas accumulated so far. Wiped on the matching agent.message
   *  (same message_id), which becomes the canonical render. */
  const [streams, setStreams] = useState<Map<string, MessageStreamState>>(new Map());
  /** In-flight reasoning streams keyed by thinking_id. Same lifecycle
   *  as messages — drained on matching agent.thinking. */
  const [thinkingStreams, setThinkingStreams] = useState<Map<string, { text: string; threadId: string }>>(new Map());
  /** In-flight tool-input streams keyed by tool_use_id. Wiped when the
   *  canonical agent.tool_use / mcp_tool_use / custom_tool_use lands
   *  with the same id (toolCallId on the AI SDK side). The accumulated
   *  string is partial JSON — render as a code block, not Markdown. */
  const [toolInputStreams, setToolInputStreams] = useState<Map<string, { name?: string; partial: string; threadId: string }>>(new Map());
  const [view, setView] = useState<View>("chat");
  const [debugView, setDebugView] = useState<DebugView>("events");
  // Category filter shared across Conversation and Debug views.
  // `null` = show all events (default). Non-null narrows the render to
  // one category. State lives on SessionDetail so the tab bar and every
  // consuming view see the same value — switching views doesn't reset
  // the filter, matching the AMA console UX.
  const [eventFilter, setEventFilter] = useState<EventCategory | null>(null);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  /** Keeps the Console activity cue alive between queue promotion and the
   * next visible harness event; session.status alone is too coarse here. */
  const [awaitingAgentActivity, setAwaitingAgentActivity] = useState(false);
  /** Set only for the current operator-submitted turn. It prevents an
   * eventually-consistent outbox from reviving Thinking after idle. */
  const [turnIsTerminal, setTurnIsTerminal] = useState(true);
  /** Latest live preparation status for the active turn. Historical events
   * remain available in Debug but never reappear as Conversation activity. */
  const [provisioningActivity, setProvisioningActivity] = useState<{
    detail: string;
    tone: "running" | "completed" | "degraded" | "failed";
  } | null>(null);
  /** Short live model-stage cue shown after preparation hands the turn to the
   * harness and before the first visible model/tool event. */
  const [modelActivity, setModelActivity] = useState<string | null>(null);
  const [activityStartedAt, setActivityStartedAt] = useState<number | null>(null);
  // Optimistic outbox slot — what the user typed, between hitting Send
  // and the server-side pending broadcast (system.user_message_pending)
  // arriving over SSE. Without this, hitting Send clears the input
  // field instantly and the user stares at a blank conversation for the
  // 100-500ms POST → SSE roundtrip. With it, the message appears in the
  // queued-state EventBubble immediately and is replaced by the server's
  // pending row the moment SSE delivers it. Single slot is intentional
  // (we never let two POSTs be in flight at once — Send is disabled
  // while `sending`). Set to null when SSE confirms or POST settles.
  const [localPending, setLocalPending] = useState<string | null>(null);
  const [localPendingAttachments, setLocalPendingAttachments] = useState<MessageAttachmentDisplay[]>([]);
  const [agentId, setAgentId] = useState("");
  const [sessionTitle, setSessionTitle] = useState("Untitled");
  const [editingSessionTitle, setEditingSessionTitle] = useState(false);
  const [sessionTitleDraft, setSessionTitleDraft] = useState("");
  const [savingSessionTitle, setSavingSessionTitle] = useState(false);
  const [agentHarness, setAgentHarness] = useState<string | null>(null);
  const [agentHarnessConfig, setAgentHarnessConfig] = useState<
    Record<string, { tools?: Record<string, boolean> }>
  >({});
  const [sessionMeta, setSessionMeta] = useState<{
    environmentId?: string;
    vaultIds?: string[];
    vaults?: Array<{ id: string; display_name?: string }>;
    createdAt?: string;
    agentSnapshot?: { id?: string; name?: string; model?: string | { id: string }; description?: string; version?: number };
    isAskOma?: boolean;
    readOnly?: boolean;
    envSnapshot?: { id?: string; name?: string; description?: string };
    evaluation?: { runId: string; taskId?: string; trialIndex?: number };
    branch?: { source_session_id?: string; source_response_seq?: number };
  }>({});
  const [sessionSandboxes, setSessionSandboxes] = useState<SessionSandboxRecord[]>([]);
  const [resourcePanel, setResourcePanel] = useState<
    | { kind: "agent"; id: string }
    | { kind: "environment"; id: string }
    | { kind: "vault"; id: string }
    | null
  >(null);
  const [showFiles, setShowFiles] = useState(() => new URLSearchParams(window.location.search).get("panel") === "outputs");
  const [preview, setPreview] = useState<{ sessionId: string; artifact: CollectedArtifact }>();
  const activePreview = preview?.sessionId === id ? preview : undefined;
  const [outputsResponse, setOutputsResponse] = useState<number>();
  const [publicationArtifact, setPublicationArtifact] = useState<CollectedArtifact>();
  const [conversationOutputs, setConversationOutputs] = useState<{
    sessionId: string; deliveries: ArtifactDelivery[]; artifacts: CollectedArtifact[]; publications: ArtifactPublication[];
  }>();
  const [paperlessAvailable, setPaperlessAvailable] = useState(false);
  const [outputsRevision, setOutputsRevision] = useState(0);
  const latestResponse = useMemo(() => {
    for (let i = events.length - 1; i >= 0; i--) {
      const event = events[i];
      if (event.type === "agent.message" || event.type === "agent.presentation") return event;
    }
  }, [events]);
  const responseTimestamp = Number(latestResponse?.ts) || Date.parse(latestResponse?.ts ?? "");
  const outputApi = useRef(api);
  outputApi.current = api;
  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    setPaperlessAvailable(false);
    void outputApi.current<{ data: unknown[] }>("/v1/paperless-connections/available")
      .then((response) => { if (!cancelled) setPaperlessAvailable(response.data.length > 0); }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [id]);
  const hasPendingPublications = conversationOutputs && conversationOutputs.sessionId === id &&
    conversationOutputs.publications.some((publication) => publication.status === "pending");
  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    let reading = false;
    const refresh = async () => {
      if (reading) return;
      reading = true;
      try {
        const outputs = await outputApi.current<{ deliveries?: ArtifactDelivery[]; artifacts?: CollectedArtifact[] }>(`/v1/sessions/${id}/outputs`);
        const deliveries = outputs.deliveries ?? [];
        const publicationList = deliveries.some((row) => row.artifact_id)
          ? await outputApi.current<{ data: ArtifactPublication[] }>(`/v1/sessions/${id}/outputs/publications`).then((value) => value.data).catch(() => [])
          : [];
        const publications = await Promise.all(publicationList.map((publication) => publication.status === "pending"
          ? outputApi.current<ArtifactPublication>(`/v1/sessions/${id}/outputs/publications/${publication.id}`).catch(() => publication)
          : publication));
        if (!cancelled) setConversationOutputs({ sessionId: id, deliveries, artifacts: outputs.artifacts ?? [], publications });
      } catch {
        // The outputs panel remains the place to see request errors.
      } finally {
        reading = false;
      }
    };
    void refresh();
    const timer = hasPendingPublications || Date.now() - responseTimestamp < 240_000
      ? window.setInterval(() => {
        if (!hasPendingPublications && Date.now() - responseTimestamp >= 240_000) window.clearInterval(timer);
        else if (!document.hidden) void refresh();
      }, 4_000)
      : undefined;
    return () => { cancelled = true; if (timer !== undefined) window.clearInterval(timer); };
  }, [id, latestResponse?.id, responseTimestamp, outputsRevision, hasPendingPublications]);
  const openResponseOutputs = (responseSeq?: number, artifact?: CollectedArtifact) => {
    setPreview(undefined);
    setOutputsResponse(responseSeq);
    setPublicationArtifact(artifact);
    setShowFiles(true);
  };
  const [showAskOma, setShowAskOma] = useState(false);
  const openArtifactPreview = (artifact: CollectedArtifact) => {
    if (!id) return;
    setResourcePanel(null);
    setShowAskOma(false);
    setPreview({ sessionId: id, artifact });
  };
  const [askOmaLoading, setAskOmaLoading] = useState(false);
  const [askOmaAnswer, setAskOmaAnswer] = useState("");
  const [askOmaQuestion, setAskOmaQuestion] = useState("");
  const [askOmaAction, setAskOmaAction] = useState<AskOmaAction>("trace_conversation_flow");
  const [askOmaMessages, setAskOmaMessages] = useState<AskOmaPanelMessage[]>([]);
  const [askOmaSelection, setAskOmaSelection] = useState<AskOmaIntentSelection | null>(null);
  const [askOmaModel, setAskOmaModel] = useState<AskOmaModelInfo | null>(null);
  const [linear, setLinear] = useState<{
    issueId?: string;
    issueIdentifier?: string;
    workspaceId?: string;
  } | null>(null);
  const [slack, setSlack] = useState<{
    channelId?: string;
    threadTs?: string;
    workspaceId?: string;
    eventKind?: string;
    publicationId?: string;
  } | null>(null);
  const [status, setStatus] = useState("idle");
  const [isQueued, setIsQueued] = useState(false);
  /** Lazy-fetched Trajectory v1 envelope. Drives the outcome + reward
   *  chips in the header strip and the Trajectory viewer modal. We don't
   *  block initial render on this — chips render as `—` until it lands.
   *  Sentinels mirror EvalRunDetail: "loading" while in flight, "error"
   *  if the fetch failed (404 = trajectory not built yet, 5xx = sandbox
   *  flaky); both keep the trigger from re-firing every render. */
  const [trajectory, setTrajectory] = useState<Trajectory | "loading" | "error" | undefined>(undefined);
  /** Sub-agent threads in this session. Primary is implicit at index 0
   *  (label "Main"). Empty when the session has only the primary thread,
   *  in which case the selector UI is hidden entirely. Refreshed on
   *  `session.thread_created` events arriving over SSE.
   *  parent_thread_id powers the tree view (coordinator → worker → sub-
   *  worker); missing parents fall back to the primary root. */
  const [threads, setThreads] = useState<
    SessionThreadSummary[]
  >([]);
  /** Currently-active thread id. Defaults to 'sthr_primary'. Filters
   *  the events array at render time. SSE-driven new threads don't
   *  auto-switch — the operator stays on whatever they're watching. */
  const [activeThreadId, setActiveThreadId] = useState<string>("sthr_primary");
  /** Server-mirrored pending queue, keyed by event_id. Populated from
   *  the initial GET /pending plus live system.user_message_pending /
   *  _promoted / _cancelled SSE frames. Pending entries render as a
   *  separate "outbox" section at the bottom of the timeline; once the
   *  server promotes the row (system.user_message_promoted), the entry
   *  is removed from this map and the canonical user.* event takes its
   *  place in the events array via the regular SSE broadcast. */
  const [pendingByEventId, setPendingByEventId] = useState<Map<string, PendingEntry>>(new Map());
  /** Prevent a double approval while the queued confirmation catches up over SSE. */
  const [submittedActionIds, setSubmittedActionIds] = useState<Set<string>>(new Set());
  const [showTrajectory, setShowTrajectory] = useState(false);
  const seenKeys = useRef(new Set<string>());
  const latestStatusSeq = useRef(-1);
  const liveStatusVersion = useRef(0);
  /** Console loads durable history and opens replaying SSE concurrently.
   * Suppress provisioning activity from either initial replay source. */
  const isLoadingHistory = useRef(false);
  /** Provisioning is a live cue for a message the operator just sent, never
   * a replayed observation while opening an existing session. */
  const isActiveProvisioningTurn = useRef(false);
  const abortRef = useRef<AbortController | null>(null);

  const addEvent = (e: Record<string, unknown>, options?: { historical?: boolean }) => {
    const ev = e as Event;
    const isFreshStatus = isNewerSessionStatusEvent(latestStatusSeq.current, ev.seq);
    const isNewLiveEvent = !options?.historical
      && !isLoadingHistory.current
      && !seenKeys.current.has(sessionEventKey(ev));
    setAwaitingAgentActivity((current) => nextAwaitingAgentActivity(current, ev.type));
    if (isNewLiveEvent && ev.type === "system.user_message_pending"
      && ((ev as { session_thread_id?: string }).session_thread_id ?? "sthr_primary") === "sthr_primary") {
      setTurnIsTerminal(false);
      if (!isActiveProvisioningTurn.current) setActivityStartedAt(Date.now());
      isActiveProvisioningTurn.current = true;
      setModelActivity(agentPreparationStage("user.message"));
    }
    if (isNewLiveEvent && ev.type === "user.message" && !isActiveProvisioningTurn.current) {
      setTurnIsTerminal(false);
      setActivityStartedAt(Number.isFinite(Date.parse(ev.ts ?? "")) ? Date.parse(ev.ts!) : Date.now());
      isActiveProvisioningTurn.current = true;
    }
    if (isNewLiveEvent && isFreshStatus && ev.type === "session.status_running") {
      setTurnIsTerminal(false);
      setProvisioningActivity(null);
      if (!isActiveProvisioningTurn.current) setActivityStartedAt(Date.now());
      isActiveProvisioningTurn.current = true;
    }
    if (isNewLiveEvent && isActiveProvisioningTurn.current) {
      const stage = agentPreparationStage(ev.type);
      if (stage) setModelActivity(stage);
    }

    if (isNewLiveEvent && ev.type === "session.provisioning_completed") {
      // Completion marks the hand-off to request preparation. Showing
      // "Session ready" after that point makes setup look like ongoing work.
      setProvisioningActivity(null);
      if (isActiveProvisioningTurn.current) setModelActivity("Preparing model request");
    } else if (shouldShowProvisioningActivity(ev, {
      historical: options?.historical === true,
      loadingHistory: isLoadingHistory.current,
      activeTurn: isActiveProvisioningTurn.current,
      alreadySeen: !isNewLiveEvent,
    })) {
      setProvisioningActivity(provisioningPresentation(ev));
    }
    if (isNewLiveEvent && [
      "span.model_first_token",
      "agent.message_stream_start",
      "agent.thinking_stream_start",
      "agent.tool_use_input_stream_start",
      "agent.message",
      "agent.thinking",
      "agent.tool_use",
      "agent.custom_tool_use",
      "agent.mcp_tool_use",
    ].includes(ev.type)) {
      setProvisioningActivity(null);
      setModelActivity(null);
      isActiveProvisioningTurn.current = false;
    }
    if (isNewLiveEvent
      && ev.type === "span.model_request_start"
      && isActiveProvisioningTurn.current) {
      setModelActivity("Waiting for model response");
    }

    // Streaming chunk lifecycle. None of these go into the events list
    // (would pollute history once the canonical agent.message lands);
    // they drive the `streams` map that the renderer overlays after
    // committed events. The matching agent.message arrives with the
    // same message_id and replaces the in-flight render.
    if (ev.type === "agent.message_stream_start" && ev.message_id) {
      const mid = ev.message_id;
      const threadId = (ev as { session_thread_id?: string }).session_thread_id ?? "sthr_primary";
      setStreams((prev) => {
        if (prev.has(mid)) return prev;
        const next = new Map(prev);
        next.set(mid, { text: "", threadId });
        return next;
      });
      return;
    }
    if (ev.type === "agent.message_chunk" && ev.message_id && typeof ev.delta === "string") {
      const mid = ev.message_id;
      const delta = ev.delta;
      const chunkIndex = typeof ev.chunk_index === "number" ? ev.chunk_index : undefined;
      const threadId = (ev as { session_thread_id?: string }).session_thread_id ?? "sthr_primary";
      setStreams((prev) => {
        const next = new Map(prev);
        const cur = next.get(mid) ?? { text: "", threadId };
        if (chunkIndex !== undefined) {
          const indexedChunks = new Map(cur.indexedChunks ?? []);
          indexedChunks.set(chunkIndex, delta);
          const text = Array.from(indexedChunks.entries())
            .sort(([a], [b]) => a - b)
            .map(([, chunk]) => chunk)
            .join("");
          next.set(mid, { ...cur, text, indexedChunks });
        } else {
          next.set(mid, { ...cur, text: cur.text + delta, indexedChunks: cur.indexedChunks });
        }
        return next;
      });
      return;
    }
    if (ev.type === "agent.message_stream_end") {
      // Hold the in-flight render until the canonical agent.message
      // arrives — keeps UI stable through the brief gap between the
      // SSE stream_end and the events-log commit. If the run was
      // aborted/interrupted, the canonical event will land via the
      // recovery path and clean up the same way.
      return;
    }

    // Thinking stream lifecycle. Same pattern as message stream:
    // start opens an entry, chunk appends, end is held, canonical
    // agent.thinking with same thinking_id closes it.
    if (ev.type === "agent.thinking_stream_start" && typeof ev.thinking_id === "string") {
      const tid = ev.thinking_id;
      const threadId = (ev as { session_thread_id?: string }).session_thread_id ?? "sthr_primary";
      setThinkingStreams((prev) => {
        if (prev.has(tid)) return prev;
        const next = new Map(prev);
        next.set(tid, { text: "", threadId });
        return next;
      });
      return;
    }
    if (ev.type === "agent.thinking_chunk" && typeof ev.thinking_id === "string" && typeof ev.delta === "string") {
      const tid = ev.thinking_id;
      const delta = ev.delta;
      const threadId = (ev as { session_thread_id?: string }).session_thread_id ?? "sthr_primary";
      setThinkingStreams((prev) => {
        const next = new Map(prev);
        const current = next.get(tid) ?? { text: "", threadId };
        next.set(tid, { ...current, text: current.text + delta });
        return next;
      });
      return;
    }
    if (ev.type === "agent.thinking_stream_end") return;

    // Tool-input stream lifecycle. The accumulated string is partial
    // JSON; once tool_use lands with the same id, drop the in-flight
    // render and let the EventBubble's collapsed tool widget take over.
    if (ev.type === "agent.tool_use_input_stream_start" && ev.tool_use_id) {
      const tid = ev.tool_use_id;
      const name = (ev as { tool_name?: string }).tool_name;
      const threadId = (ev as { session_thread_id?: string }).session_thread_id ?? "sthr_primary";
      setToolInputStreams((prev) => {
        if (prev.has(tid)) return prev;
        const next = new Map(prev);
        next.set(tid, { name, partial: "", threadId });
        return next;
      });
      return;
    }
    if (ev.type === "agent.tool_use_input_chunk" && ev.tool_use_id && typeof ev.delta === "string") {
      const tid = ev.tool_use_id;
      const delta = ev.delta;
      setToolInputStreams((prev) => {
        const cur = prev.get(tid);
        if (!cur) return prev;
        const next = new Map(prev);
        next.set(tid, { ...cur, partial: cur.partial + delta });
        return next;
      });
      return;
    }
    if (ev.type === "agent.tool_use_input_stream_end") return;

    // Canonical agent.message lands → drop the in-flight render so
    // we don't double-show the same content.
    if (ev.type === "agent.message" && ev.message_id) {
      const mid = ev.message_id;
      setStreams((prev) => {
        if (!prev.has(mid)) return prev;
        const next = new Map(prev);
        next.delete(mid);
        return next;
      });
    }

    // Canonical agent.thinking → drop the in-flight reasoning entry.
    // If the canonical event has thinking_id we use it; otherwise we
    // bail-clear all live thinking streams (multi-stream-per-step is
    // rare and safer to err on closing them all).
    if (ev.type === "agent.thinking") {
      const tid = typeof ev.thinking_id === "string" ? ev.thinking_id : undefined;
      setThinkingStreams((prev) => {
        if (prev.size === 0) return prev;
        if (tid && !prev.has(tid)) return prev;
        const next = new Map(prev);
        if (tid) next.delete(tid);
        else next.clear();
        return next;
      });
    }

    // Canonical tool_use of any kind (built-in, MCP, custom) → drop
    // in-flight tool input. The canonical id field equals the AI SDK
    // toolCallId we used as tool_use_id.
    if ((ev.type === "agent.tool_use"
      || ev.type === "agent.mcp_tool_use"
      || ev.type === "agent.custom_tool_use") && ev.id) {
      const tid = ev.id;
      setToolInputStreams((prev) => {
        if (!prev.has(tid)) return prev;
        const next = new Map(prev);
        next.delete(tid);
        return next;
      });
    }

    const key = sessionEventKey(ev);
    if (seenKeys.current.has(key)) return;
    seenKeys.current.add(key);

    if (isFreshStatus && ev.type === "session.status_running") {
      if (typeof ev.seq === "number") latestStatusSeq.current = ev.seq;
      setStatus("running");
      if (isNewLiveEvent) {
        liveStatusVersion.current += 1;
        setIsQueued(false);
      }
      // Restore the elapsed activity clock from the durable event when the
      // operator returns to an already-running session.
      if (!isNewLiveEvent) {
        const startedAt = Date.parse(ev.ts ?? "");
        if (Number.isFinite(startedAt)) setActivityStartedAt(startedAt);
      }
    }
    if (isFreshStatus && ev.type === "session.status_idle") {
      if (typeof ev.seq === "number") latestStatusSeq.current = ev.seq;
      setStatus("idle");
      if (isNewLiveEvent) {
        liveStatusVersion.current += 1;
        setIsQueued(false);
        setOutputsRevision((value) => value + 1);
        void refetchResponseFeedback();
      }
      if (isNewLiveEvent) {
        setProvisioningActivity(null);
        setModelActivity(null);
        isActiveProvisioningTurn.current = false;
        setTurnIsTerminal(true);
        setLocalPending(null);
        setPendingByEventId(new Map());
      }
    }
    // session.error → idle: defense-in-depth for the catch-all status_idle
    // emit (processUserMessage finally) in case a future code path forgets
    // to pair status_running with status_idle. Note: do NOT also map
    // status_rescheduled — that's a transient retry-pending state, not a
    // terminal one. Mapping it caused observed pill flicker
    // running→idle→running→idle×3 during exponential-backoff retries
    // (sess-y2bfxm1de4e1zqxm 2026-05-11). The next status_running event
    // for the retry attempt naturally restores the pill.
    if (isFreshStatus && ev.type === "session.error") {
      if (typeof ev.seq === "number") latestStatusSeq.current = ev.seq;
      setStatus("idle");
      if (isNewLiveEvent) {
        liveStatusVersion.current += 1;
        setIsQueued(false);
      }
      if (isNewLiveEvent) {
        setProvisioningActivity(null);
        setModelActivity(null);
        isActiveProvisioningTurn.current = false;
        setTurnIsTerminal(true);
      }
      // session.error implies the active turn is dead; the harness won't
      // pick anything else off the queue until the next user.message.
      // Drop the outbox so the user doesn't see ghosts of inputs that
      // can never run on this session state.
      setPendingByEventId(new Map());
    }

    // AMA-spec pending-queue notifications. The server is authoritative
    // on what's queued; we mirror its state into pendingByEventId so the
    // outbox renders without polling /pending.
    if (ev.type === "system.user_message_pending") {
      const p = ev as unknown as {
        event_id: string;
        pending_seq: number;
        enqueued_at: number;
        session_thread_id: string;
        event: Event;
      };
      // Server claimed our optimistic outbox slot — drop the client-only
      // mirror so we don't double-render the same user message (server
      // entry has more metadata + a stable event_id; ours has neither).
      const inner = p.event;
      const innerText =
        inner && (inner as { content?: Array<{ type?: string; text?: string }> }).content
          ?.find((c) => c.type === "text")?.text;
      if (innerText) setLocalPending((cur) => (cur === innerText ? null : cur));
      if (p.event_id) {
        setPendingByEventId((prev) => {
          const next = new Map(prev);
          next.set(p.event_id, {
            event_id: p.event_id,
            pending_seq: p.pending_seq,
            enqueued_at: p.enqueued_at,
            session_thread_id: p.session_thread_id ?? "sthr_primary",
            event: p.event,
          });
          return next;
        });
      }
      // System frame — don't add to events list. The canonical user.*
      // event arrives separately at drain time.
      return;
    }
    if (ev.type === "system.user_message_promoted") {
      const p = ev as unknown as { event_id?: string };
      if (p.event_id) {
        setPendingByEventId((prev) => {
          if (!prev.has(p.event_id!)) return prev;
          const next = new Map(prev);
          next.delete(p.event_id!);
          return next;
        });
      }
      return;
    }
    if (ev.type === "system.user_message_cancelled") {
      const p = ev as unknown as { event_id?: string };
      if (p.event_id) {
        setPendingByEventId((prev) => {
          if (!prev.has(p.event_id!)) return prev;
          const next = new Map(prev);
          next.delete(p.event_id!);
          return next;
        });
      }
      return;
    }
    // user.interrupt also clears the outbox client-side (server emits
    // _cancelled per row above; this is defensive for the case where the
    // SDK posts user.interrupt without a thread filter and we want to
    // drop everything for the active thread).
    if (ev.type === "user.interrupt") {
      const tid = (ev as { session_thread_id?: string }).session_thread_id ?? "sthr_primary";
      setPendingByEventId((prev) => {
        if (prev.size === 0) return prev;
        const next = new Map(prev);
        for (const [k, v] of prev) {
          if (v.session_thread_id === tid) next.delete(k);
        }
        return next;
      });
    }
    // Live-update the thread selector when a sub-agent spawns. We don't
    // auto-switch the operator's view — they stay on whatever they're
    // watching; the new tab just appears alongside.
    if (ev.type === "session.thread_created") {
      const tc = ev as {
        session_thread_id?: string;
        agent_name?: string;
        agent_version?: number;
        parent_thread_id?: string | null;
      };
      if (tc.session_thread_id && tc.session_thread_id !== "sthr_primary") {
        setThreads((prev) =>
          prev.some((t) => t.id === tc.session_thread_id)
            ? prev
            : [
                ...prev,
                {
                  id: tc.session_thread_id!,
                  agent_name: tc.agent_name,
                  agent_version: tc.agent_version,
                  // SessionDO emits thread_created with parent_thread_id;
                  // older sessions (pre-Phase 1) may not — fall back to
                  // primary so the tree stays well-formed.
                  parent_thread_id: tc.parent_thread_id ?? "sthr_primary",
                },
              ],
        );
      }
    }
    // Don't return — Timeline's bucketIntoTurns uses these as the close
    // boundary of a turn. Conversation view's EventBubble switch silently
    // skips unknown types so leaving them in `events` is harmless there.
    // Previously this dropped every span.* and agent.thinking event before
    // they reached `events` state, so Timeline saw none of model/wakeup/
    // compaction/outcome spans (entire reason waterfall looked empty).
    // Conversation view's EventBubble silently ignores unknown types via
    // its switch — keeping the events here costs the chat view nothing
    // and gives Timeline the full trajectory it needs.

    // Tag streamed events with arrival time so the timeline has a usable ts
    // even before the server-side stored copy round-trips.
    if (!ev.ts) ev.ts = new Date().toISOString();

    setEvents((prev) => [...prev, ev]);
  };

  useEffect(() => {
    if (!id) return;
    // Full per-session state reset before loading the new id. The
    // canonical bug this fixes: clicking from /sessions/A to /sessions/B
    // re-runs this effect with a new id, but `events` (and the other
    // session-scoped state below) was retained from session A. Same
    // SessionDetail component instance handles both routes — React only
    // re-runs the effect, doesn't unmount/remount — so without an
    // explicit reset the user sees session A's content under session B's
    // URL until the SSE refill catches up. Hard refresh works because
    // it re-mounts the whole tree from a fresh state. Reported 2026-05-13.
    seenKeys.current.clear();
    latestStatusSeq.current = -1;
    liveStatusVersion.current = 0;
    isLoadingHistory.current = true;
    isActiveProvisioningTurn.current = false;
    setEvents([]);
    setStreams(new Map());
    setThinkingStreams(new Map());
    setToolInputStreams(new Map());
    setAgentId("");
    setSessionTitle("Untitled");
    setEditingSessionTitle(false);
    setSessionTitleDraft("");
    setAgentHarness(null);
    setAgentHarnessConfig({});
    setSessionMeta({});
    setSessionSandboxes([]);
    setStatus("idle");
    setIsQueued(false);
    setTrajectory(undefined);
    setThreads([]);
    setActiveThreadId("sthr_primary");
    setPendingByEventId(new Map());
    setSubmittedActionIds(new Set());
    setLocalPending(null);
    setAttachingWorkspaceFileId(null);
    setAwaitingAgentActivity(false);
    setTurnIsTerminal(true);
    setProvisioningActivity(null);
    setModelActivity(null);
    setActivityStartedAt(null);
    setShowAskOma(false);
    setAskOmaLoading(false);
    setAskOmaAnswer("");
    setAskOmaQuestion("");
    setAskOmaAction("trace_conversation_flow");
    setAskOmaMessages([]);

    const abort = new AbortController();
    abortRef.current = abort;

    // Load session info
    const queueStatusVersion = liveStatusVersion.current;
    const sessionInfo = api<{
      title?: string;
      environment_id?: string;
      vault_ids?: string[];
      created_at?: string;
      agent?: { id?: string; name?: string; model?: string | { id: string }; description?: string; version?: number; harness?: string; harness_config?: Record<string, { tools?: Record<string, boolean> }> };
      metadata?: Record<string, unknown>;
      is_queued?: boolean;
      read_only?: boolean;
    }>(`/v1/sessions/${id}`);
    void sessionInfo
        .then((s) => {
          if (abort.signal.aborted) return;
          if (liveStatusVersion.current === queueStatusVersion) setIsQueued(s.is_queued === true);
          setAgentId(s.agent?.id || "");
          setSessionTitle(normalizeSessionTitle(s.title) ?? "Untitled");
          setAgentHarness(s.agent?.harness ?? "default");
          setAgentHarnessConfig(s.agent?.harness_config ?? {});
          setSessionMeta({
            environmentId: s.environment_id,
            vaultIds: s.vault_ids,
            createdAt: s.created_at,
            agentSnapshot: s.agent,
            isAskOma: isAskOmaSessionMetadata(s.metadata),
            readOnly: s.read_only,
            evaluation: isEvalSessionMetadata(s.metadata),
            branch: (s.metadata?.branch && typeof s.metadata.branch === "object" ? s.metadata.branch : undefined) as { source_session_id?: string; source_response_seq?: number } | undefined,
        });

        // Live-resolve env + vault names by id. Per the id-only ref decision
        // (memory: session-resource-refs), the session API does not pre-bake
        // display data — clients fetch resources on demand. Names appear a
        // tick later than the badge frame; until then the badge falls back
        // to the short-id label.
        if (s.environment_id) {
          api<{ id: string; name?: string; description?: string }>(`/v1/environments/${s.environment_id}`)
            .then((env) => setSessionMeta((prev) => ({ ...prev, envSnapshot: env })))
            .catch(() => {});
        }
          if (s.vault_ids?.length) {
            Promise.all(
              s.vault_ids.map((vid) =>
                api<{ id: string; display_name?: string }>(`/v1/vaults/${vid}`)
                  .then((v) => ({ id: v.id, display_name: v.display_name }))
                  .catch(() => ({ id: vid })),
              ),
            ).then((vaults) => setSessionMeta((prev) => ({ ...prev, vaults })));
          }
          const linearMeta = s.metadata?.linear as
            | { issueId?: string; issueIdentifier?: string; workspaceId?: string }
            | undefined;
        if (linearMeta && (linearMeta.issueId || linearMeta.issueIdentifier)) {
          setLinear(linearMeta);
        }
        const slackMeta = s.metadata?.slack as
          | { channelId?: string; threadTs?: string; workspaceId?: string; eventKind?: string; publicationId?: string }
          | undefined;
        if (slackMeta && (slackMeta.channelId || slackMeta.threadTs)) {
          setSlack(slackMeta);
        }
      })
      .catch(() => {});

    if (canManageWorkspace) {
      api<{ data?: SessionSandboxRecord[] }>("/v1/sandboxes")
        .then((res) => {
          const rows = (res.data ?? [])
            .filter((sb) => sb.session_id === id)
            .sort((a, b) => {
              const gen = (b.generation ?? 0) - (a.generation ?? 0);
              if (gen !== 0) return gen;
              return new Date(b.observed_at ?? b.created_at).getTime() -
                new Date(a.observed_at ?? a.created_at).getTime();
            });
          setSessionSandboxes(rows);
        })
        .catch(() => setSessionSandboxes([]));
    }

    // Load history. The /events endpoint wraps each event as { seq, type, ts,
    // data }; promote seq + ts onto the inner event so timeline has them.
    // Paginate ASC from seq 0 in pages of 200 — long sessions stream older
    // events progressively rather than blocking the UI on a single 1000-row
    // payload (the legacy `limit=1000` would also silently truncate at the
    // hard ceiling for ultra-long histories). Each page is added as it
    // arrives, so the timeline starts populating after the first roundtrip.
    void (async () => {
      let afterSeq = 0;
      const pageLimit = 200;
      // Bound the loop so a malformed `next_page` never spins forever.
      // Even at 200/page this covers 100k events, well past anything the
      // sandbox SQL store retains in practice.
      try {
        for (let i = 0; i < 500; i++) {
          const res = await api<{
            data: Array<{ seq?: number; type: string; ts?: string; data: Event }>;
            has_more?: boolean;
            next_page?: string | null;
          }>(`/v1/sessions/${id}/events?limit=${pageLimit}&order=asc&after_seq=${afterSeq}`);
          for (const e of res.data) {
            const inner = e.data || (e as unknown as Event);
            if (e.ts && !inner.ts) inner.ts = e.ts;
            if (e.seq !== undefined && inner.seq === undefined) inner.seq = e.seq;
            addEvent(inner, { historical: true });
          }
          if (!res.has_more) break;
          // CF returns a seq cursor; older Node responses only returned
          // has_more, so continue from the last row in either case.
          const m = res.next_page ? /^seq_(\d+)$/.exec(res.next_page) : null;
          const nextAfter = m ? parseInt(m[1], 10) : res.data.at(-1)?.seq;
          if (typeof nextAfter !== "number" || !Number.isFinite(nextAfter) || nextAfter <= afterSeq) break;
          afterSeq = nextAfter;
        }
      } catch {
        // The SSE stream may still supply the event log after a transient
        // history fetch failure.
      } finally {
        isLoadingHistory.current = false;
      }
    })();

    // Shared viewers load paginated history without a live subscription.
    void sessionInfo.then((session) => {
      if (!session.read_only && !abort.signal.aborted) streamEvents(id, addEvent, abort.signal);
    }, () => {
      if (!abort.signal.aborted) streamEvents(id, addEvent, abort.signal);
    });

    // Lazy-fetch the Trajectory envelope so the header chips have the
    // outcome + reward to show. Decoupled from session/events fetches —
    // trajectory builds on-demand off the events log, so a 5xx here is
    // independent of session metadata loading. We do this once per
    // session id and let the user reopen the page to refresh. Live
    // sessions intentionally don't poll: trajectory.outcome === "running"
    // is fine, the StatusPill already shows the live status.
    setTrajectory("loading");
    api<Trajectory>(`/v1/sessions/${id}/trajectory`)
      .then((t) => setTrajectory(t))
      .catch(() => setTrajectory("error"));

    // Threads list (primary + sub-agent). Primary is always present
    // (seeded by SessionDO on /init). Filter to non-primary so the
    // selector only renders when there's something to switch between
    // — single-thread sessions get zero UI clutter.
    api<{
      data: SessionThreadSummary[];
    }>(`/v1/sessions/${id}/threads`)
      .then((res) => {
        const subThreads = (res.data ?? []).filter((t) => t.id !== "sthr_primary");
        setThreads(subThreads);
      })
      .catch(() => setThreads([]));

    // Initial pending queue snapshot. The SSE bridge picks up live
    // changes from system.user_message_{pending,promoted,cancelled}
    // frames; this fetch seeds the map so a page-reload during an
    // in-flight queue still shows the outbox correctly. Best-effort —
    // a 404/5xx leaves pendingByEventId empty (the SSE will repopulate
    // when the next pending event lands).
    api<{
      data: Array<{
        pending_seq: number;
        enqueued_at: number;
        type: string;
        event_id: string;
        session_thread_id: string;
        cancelled_at: number | null;
        data: Event;
      }>;
    }>(`/v1/sessions/${id}/pending`)
      .then((res) => {
        const next = new Map<string, PendingEntry>();
        for (const r of res.data ?? []) {
          if (!r.event_id) continue;
          next.set(r.event_id, {
            event_id: r.event_id,
            pending_seq: r.pending_seq,
            enqueued_at: r.enqueued_at,
            session_thread_id: r.session_thread_id,
            event: r.data,
          });
        }
        if (next.size > 0) setPendingByEventId(next);
      })
      .catch(() => {/* leave empty */});

    return () => { abort.abort(); };
  }, [id, canManageWorkspace]);

  // Encode a File as base64 (no data: URL prefix) for inline content
  // blocks. Used so OMA backend's userContentToParts can forward the
  // bytes straight to the AI SDK (image vision / PDF parsing) without
  // needing to async-resolve file_id sources.
  const fileToBase64 = (file: File): Promise<string> =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const r = reader.result as string;
        const idx = r.indexOf(",");
        resolve(idx >= 0 ? r.slice(idx + 1) : r);
      };
      reader.onerror = () => reject(reader.error ?? new Error("FileReader failed"));
      reader.readAsDataURL(file);
    });

  const addWorkspaceFile = async (file: FileRecord) => {
    if (!id || attachingWorkspaceFileId) return;
    if (file.size_bytes > SESSION_FILE_LIMITS.maxFileBytes) {
      toast.error("Session files must be 10 MiB or smaller");
      return;
    }
    if (!attachedWorkspaceFileIds.has(file.id) && sessionFileUsage.count >= SESSION_FILE_LIMITS.maxFiles) {
      toast.error("A Session can contain at most 25 files");
      return;
    }
    if (!attachedWorkspaceFileIds.has(file.id) && sessionFileUsage.totalBytes + file.size_bytes > SESSION_FILE_LIMITS.maxTotalBytes) {
      toast.error("Session files can total at most 150 MiB");
      return;
    }
    const attachment = { file_id: file.id, filename: file.filename };
    if (attachedWorkspaceFileIds.has(file.id)) {
      stageMessageFiles([attachment]);
      return;
    }
    const sessionSignal = abortRef.current?.signal;
    setAttachingWorkspaceFileId(file.id);
    try {
      await api(`/v1/sessions/${id}/resources`, {
        method: "POST",
        body: JSON.stringify({ type: "file", file_id: file.id }),
      });
      if (sessionSignal?.aborted) return;
      await refetchSessionResources();
      await refetchSessionFileQuota();
      if (sessionSignal?.aborted) return;
      stageMessageFiles([attachment]);
      toast.success(`Added \"${file.filename}\" to this session`);
    } catch {
      // useApi surfaces the error toast.
    } finally {
      if (!sessionSignal?.aborted) setAttachingWorkspaceFileId(null);
    }
  };

  const send = async (
    overrideText?: string,
    files?: File[],
    options?: { presentationAction?: "render_latest_response"; pendingLabel?: string },
  ) => {
    const text = (overrideText ?? input).trim();
    const stagedFiles = options?.presentationAction ? [] : stagedMessageFiles;
    if (!text && !files?.length && !stagedFiles.length) return;
    if (!id) return;
    setInput("");
    const attachmentCount = (files?.length ?? 0) + stagedFiles.length;
    const pendingLabel = options?.pendingLabel
      ?? (text || (attachmentCount === 1 ? "📎 Attachment" : `📎 ${attachmentCount} attachments`));
    setLocalPending(pendingLabel);
    setLocalPendingAttachments([...(files ?? []).map((file, index) => ({ file_id: `local-${index}`, filename: file.name })), ...stagedFiles]);
    setAwaitingAgentActivity(true);
    setProvisioningActivity({
      detail: files?.length ? `Uploading files (0/${files.length})` : "Sending message",
      tone: "running",
    });
    setModelActivity(null);
    setActivityStartedAt(Date.now());
    isActiveProvisioningTurn.current = true;
    setTurnIsTerminal(false);
    setSending(true);
    try {
      // Upload attachments first so the user.message can reference them
      // by file_id. Each file is scoped to this session via scope_id so
      // it appears in the session's Files panel + the agent's mount.
      // We mark them downloadable so the operator can re-download from
      // the panel. Per-file failures don't block the others — the text
      // still goes out and the user can retry the failed upload.
      const uploaded: Array<{ id: string; filename: string; media_type: string }> = [];
      if (files?.length) {
        for (const [index, file] of files.entries()) {
          try {
            const fd = new FormData();
            fd.append("file", file);
            fd.append("scope_id", id);
            fd.append("downloadable", "true");
            const r = await api<{ id: string; filename: string; media_type: string }>(
              `/v1/files`,
              { method: "POST", body: fd },
            );
            uploaded.push({ id: r.id, filename: r.filename, media_type: r.media_type });
          } catch (e) {
            console.error("file upload failed", file.name, e);
            toast.error(`Could not upload ${file.name}: ${e instanceof Error ? e.message : "upload failed"}`);
          }
          setProvisioningActivity({ detail: `Uploading files (${index + 1}/${files.length})`, tone: "running" });
        }
      }
      if (files?.length) await refetchSessionFileQuota();
      setProvisioningActivity({ detail: "Waiting for session to start", tone: "running" });

      // Build content blocks from text + uploaded files. Images become
      // `image` blocks (vision); documents (PDF, Word, Excel, PowerPoint,
      // CSV, EML, XML, JSON) become `document` blocks with a file_id reference.
      const content: Array<
        | { type: "text"; text: string }
        | { type: "image"; source: { type: "file"; file_id: string } }
        | { type: "document"; source: { type: "file"; file_id: string; media_type: string }; title?: string }
      > = [];
      if (text) content.push({ type: "text", text });
      for (const u of uploaded) {
        if (u.media_type.startsWith("image/")) {
          content.push({
            type: "image",
            source: { type: "file", file_id: u.id },
          });
        } else {
          content.push({
            type: "document",
            source: { type: "file", file_id: u.id, media_type: u.media_type },
            title: u.filename,
          });
        }
      }
      if (!text && uploaded.length) {
        const imageCount = uploaded.filter((u) => u.media_type.startsWith("image/")).length;
        const docCount = uploaded.length - imageCount;
        const parts: string[] = [];
        if (imageCount) parts.push(imageCount === 1 ? "1 image" : `${imageCount} images`);
        if (docCount) parts.push(docCount === 1 ? "1 document" : `${docCount} documents`);
        content.unshift({ type: "text", text: `Attached ${parts.join(" and ")}.` });
      }

      if (!content.length && stagedFiles.length) {
        const attachmentText = stagedFiles.every((file) => file.source === "paperless")
          ? "Please process the attached Paperless files mounted in this Session."
          : `Please process the attached files mounted in this Session: ${stagedFiles.map((file) => file.filename).join(", ")}.`;
        content.push({ type: "text", text: attachmentText });
      }
      await api(`/v1/sessions/${id}/events`, {
        method: "POST",
        body: JSON.stringify({
          events: [{
            type: "user.message",
            content,
            metadata: {
              presentation: {
                // Capability negotiation is per turn: the server may only
                // expose a renderer also approved by this Agent.
                renderers: consolePresentationRegistry.capabilities(),
                attachments: [...uploaded.map(({ id, filename }) => ({ file_id: id, filename })), ...stagedFiles],
                ...(options?.presentationAction ? { action: options.presentationAction } : {}),
              },
            },
          }],
        }),
      });
      setStagedMessageFiles((current) => current.filter((file) => !stagedFiles.includes(file)));
      // POST resolved → server already inserted the row + broadcast
      // system.user_message_pending. The outbox map will pick it up
      // (and likely already has by the time await unblocks here).
      // Clear our local slot so we don't double-render with the server
      // entry — but only if the server's pending hasn't already cleared
      // it via the system.user_message_pending handler.
      setLocalPending(null);
      const queueStatusVersion = liveStatusVersion.current;
      void api<{ is_queued?: boolean }>(`/v1/sessions/${id}`)
        .then((session) => {
          if (liveStatusVersion.current === queueStatusVersion) {
            setIsQueued(session.is_queued === true);
          }
        })
        .catch(() => {/* The live status stream still updates the badge. */});
    } catch {
      // api() already toasted the error; clear the optimistic slot so
      // the user doesn't keep seeing a "stuck" pending row that will
      // never actually run.
      setLocalPending(null);
      setProvisioningActivity(null);
      setModelActivity(null);
      isActiveProvisioningTurn.current = false;
      setTurnIsTerminal(true);
    }
    setSending(false);
  };

  const visualizeLatestResponse = async () => {
    const latestResponse = latestAgentResponseKind(events);
    if (!latestResponse) {
      toast.error("There is no Agent response to visualize yet.");
      return;
    }
    if (latestResponse === "presentation") {
      toast.info("The latest response is already rendered.");
      return;
    }
    await send(
      "Render the immediately preceding response as a presentation. Use only facts already present in the conversation. You MUST call present_response_blocks once, include at least one enabled renderer extension, and provide Markdown fallback for every extension.",
      undefined,
      { presentationAction: "render_latest_response", pendingLabel: "Visualizing latest response…" },
    );
  };

  // Interrupt button — posts user.interrupt to abort whatever turn(s) are
  // running on the active thread. Server-side this triggers the
  // thread-scoped AbortController, marks pending events cancelled, and
  // emits status_idle. Recovery path for the "stuck Running" failure
  // mode where a DO eviction killed an in-flight stream and no clean
  // status_idle was ever broadcast.
  const [interrupting, setInterrupting] = useState(false);
  const interrupt = async () => {
    if (!id) return;
    setInterrupting(true);
    try {
      await api(`/v1/sessions/${id}/events`, {
        method: "POST",
        body: JSON.stringify({
          events: [{
            type: "user.interrupt",
            ...(activeThreadId !== "sthr_primary" ? { session_thread_id: activeThreadId } : {}),
          }],
        }),
      });
    } catch (e) {
      console.error("interrupt failed", e);
    }
    setInterrupting(false);
  };

  const saveSessionTitle = async () => {
    if (!id || savingSessionTitle) return;
    const nextTitle = normalizeSessionTitle(sessionTitleDraft);
    if (!nextTitle) {
      toast.error("Session name cannot be empty.");
      return;
    }
    if (nextTitle === sessionTitle) {
      setEditingSessionTitle(false);
      return;
    }
    setSavingSessionTitle(true);
    try {
      const updated = await api<{ title?: string }>(`/v1/sessions/${id}`, {
        method: "POST",
        body: JSON.stringify({ title: nextTitle }),
      });
      setSessionTitle(normalizeSessionTitle(updated.title) ?? nextTitle);
      setEditingSessionTitle(false);
      toast.success("Session name updated.");
    } catch {
      // `api` already surfaces the server-provided error in a toast.
    } finally {
      setSavingSessionTitle(false);
    }
  };

  const askOma = async (action: AskOmaAction, question?: string, selectedIntent?: string) => {
    if (!id) return;
    setShowAskOma(true);
    setAskOmaAction(action);
    setAskOmaLoading(true);
    setAskOmaAnswer("");
    setAskOmaSelection(null);
    try {
      const res = await api<{ status?: string; answer?: string; model?: AskOmaModelInfo; question?: string; result?: { route?: { reason?: string; candidates?: Array<{ id: string; description: string }> } }; report?: { observations?: Array<{ evidence_refs?: string[] }>; hypotheses?: Array<{ evidence_refs?: string[] }>; recommendations?: Array<{ evidence_refs?: string[] }> } }>(`/v1/sessions/${id}/ask_oma`, {
        method: "POST",
        body: JSON.stringify({
          action,
          question: question?.trim() || undefined,
          selected_intent: selectedIntent,
        }),
      });
      if (res.status === "selection_required" && res.result?.route?.candidates) {
        setAskOmaSelection({ question: res.question ?? question?.trim() ?? "", reason: res.result.route.reason ?? "needs_clarification", candidates: res.result.route.candidates });
        setAskOmaModel(res.model ?? null);
        return;
      }
      const answer = res.answer || "Ask OMA returned an empty answer.";
      setAskOmaAnswer(answer);
      setAskOmaModel(res.model ?? null);
      setAskOmaMessages((messages) => [...messages, {
        id: `${Date.now()}-${messages.length}`,
        question: question?.trim() || ASK_OMA_ACTIONS.find((item) => item.action === action)?.description,
        answer,
        evidenceRefs: [...new Set([...(res.report?.observations ?? []).flatMap((item) => item.evidence_refs ?? []), ...(res.report?.hypotheses ?? []).flatMap((item) => item.evidence_refs ?? []), ...(res.report?.recommendations ?? []).flatMap((item) => item.evidence_refs ?? [])])],
      }]);
      setAskOmaQuestion("");
    } catch (err) {
      const answer = err instanceof Error ? err.message : "Ask OMA failed.";
      setAskOmaAnswer(answer);
      setAskOmaMessages((messages) => [...messages, { id: `${Date.now()}-${messages.length}`, question: question?.trim(), answer }]);
    } finally {
      setAskOmaLoading(false);
    }
  };

  const deepAgentsReviewerOutputThreads = useMemo(
    () => agentHarness === "deepagents" ? assignDeepAgentsReviewerOutputThreads(events) : new Map<number, string>(),
    [agentHarness, events],
  );

  const activeThreadEvents = useMemo(
    () =>
      events.filter((e, index) => {
        const tid = (e as { session_thread_id?: string }).session_thread_id ?? "sthr_primary";
        return (deepAgentsReviewerOutputThreads.get(index) ?? tid) === activeThreadId;
      }),
    [events, activeThreadId, deepAgentsReviewerOutputThreads],
  );

  const filteredEvents = useMemo(
    () => filterByCategory(activeThreadEvents, eventFilter),
    [activeThreadEvents, eventFilter],
  );

  // Node sessions created before thread metadata persistence may return only
  // IDs after a reload. The canonical task call is still in the event log, so
  // use it to recover a readable reviewer label without changing history.
  const labeledThreads = useMemo(
    () => labelDeepAgentsThreads(threads, events),
    [threads, events],
  );

  // write_todos is a DeepAgents-intrinsic planning tool. This is a purely
  // Console-side projection of its canonical tool events: no tool result,
  // agent response, or server event is altered or hidden.
  const deepAgentsTodoPlansByAnchorEventKey = useMemo(() => {
    if (agentHarness !== "deepagents" || activeThreadId !== "sthr_primary") {
      return new Map();
    }
    return new Map(
      deriveDeepAgentsTodoPlans(activeThreadEvents).map((plan) => [plan.anchorEventKey, plan]),
    );
  }, [activeThreadEvents, activeThreadId, agentHarness]);

  const activePendingOutbox = useMemo(
    () =>
      Array.from(pendingByEventId.values())
        .filter((p) => p.session_thread_id === activeThreadId)
        .sort((a, b) => a.pending_seq - b.pending_seq),
    [pendingByEventId, activeThreadId],
  );

  const harnessManifest = useMemo(
    () => resolveHarnessManifest(harnessesResponse?.data, agentHarness ?? "default"),
    [agentHarness, harnessesResponse],
  );
  const toolConfirmationSupported = supportsHarnessCapability(
    harnessManifest,
    agentHarness ?? "default",
    "tool_confirmation",
  );
  const actionRequests = useMemo(
    () => deriveActionRequests({
      events,
      harnessId: agentHarness ?? "default",
      toolConfirmationSupported,
    }).map((action) => submittedActionIds.has(action.id)
      ? { ...action, status: "submitted" as const }
      : action),
    [agentHarness, events, submittedActionIds, toolConfirmationSupported],
  );
  const activeActionRequests = useMemo(
    () => actionRequests.filter((action) => action.sessionThreadId === activeThreadId),
    [actionRequests, activeThreadId],
  );

  const submitToolConfirmation = async (
    action: (typeof activeActionRequests)[number],
    decision: string,
    content?: string,
    structuredResult?: unknown,
  ) => {
    if (!id || !action.toolUseId) return;
    if (action.kind === "custom_tool_result") {
      let resultContent = structuredResult === undefined
        ? content ?? ""
        : JSON.stringify(structuredResult, null, 2);
      try {
        JSON.parse(resultContent);
        resultContent = JSON.stringify(JSON.parse(resultContent), null, 2);
      } catch {
        // Plain text is a supported custom-tool result form.
      }
      await api(`/v1/sessions/${id}/events`, {
        method: "POST",
        body: JSON.stringify({
          events: [{
            type: "user.custom_tool_result",
            custom_tool_use_id: action.toolUseId,
            content: [{ type: "text", text: resultContent }],
          }],
        }),
      });
      setSubmittedActionIds((current) => new Set(current).add(action.id));
      toast.success("Custom tool result submitted");
      return;
    }
    if (action.kind !== "tool_confirmation" || (decision !== "allow" && decision !== "deny")) return;
    await api(`/v1/sessions/${id}/events`, {
      method: "POST",
      body: JSON.stringify({
        events: [{
          type: "user.tool_confirmation",
          tool_use_id: action.toolUseId,
          result: decision,
          ...(decision === "deny" && content ? { deny_message: content } : {}),
        }],
      }),
    });
    setSubmittedActionIds((current) => new Set(current).add(action.id));
    toast.success(decision === "allow" ? "Approval submitted" : "Denial submitted");
  };

  const showAgentBusyIndicator = shouldShowAgentBusyIndicator({
    turnIsTerminal,
    awaitingAgentActivity,
    hasProvisioningActivity: Boolean(provisioningActivity),
    hasModelActivity: Boolean(modelActivity),
    status,
    sending,
    hasLocalPending: activeThreadId === "sthr_primary" && Boolean(localPending),
    hasPendingOutbox: activePendingOutbox.length > 0,
    hasStreams: streams.size > 0,
    hasThinkingStreams: thinkingStreams.size > 0,
    hasToolInputStreams: toolInputStreams.size > 0,
  });

  const latestExecutionContext = useMemo(() => {
    for (let i = events.length - 1; i >= 0; i--) {
      const ctx = events[i].execution_context;
      if (ctx?.type === "sandbox") return ctx;
    }
    return null;
  }, [events]);

  const latestSandbox = sessionSandboxes[0] ?? (latestExecutionContext
    ? {
        id: latestExecutionContext.sandbox_id,
        name: latestExecutionContext.sandbox_name ?? latestExecutionContext.sandbox_id,
        session_id: id ?? "",
        status: "running" as const,
        provider: latestExecutionContext.provider,
        image: "",
        generation: latestExecutionContext.generation,
        created_at: "",
      }
    : null);

  if (sessionMeta.readOnly) {
    return (
      <section className="h-full space-y-4 overflow-y-auto p-4">
        <h1 className="text-lg font-semibold">{sessionTitle}</h1>
        <p className="text-sm text-fg-muted">Workspace · Read only</p>
        {events.filter((event) => event.type === "user.message" || event.type === "agent.message").map((event, index) => (
          <article key={event.seq ?? index} className="space-y-1 rounded-lg border border-border p-3">
            <h2 className="text-sm font-medium">{event.type === "user.message" ? "User" : "Agent"}</h2>
            <p className="whitespace-pre-wrap break-words">{agentMessageText(event)}</p>
            {renderResponseActions(event)}
          </article>
        ))}
      </section>
    );
  }

  return (
    <div className={`flex flex-col h-full ${showAskOma ? "lg:pr-[420px]" : ""}`}>
      {/* Header — badges row + page-specific action buttons.
          The redundant `← Sessions / sess-xxx` back-link + id heading
          was removed; AppBreadcrumb above the page now carries the
          trail and the entity id. Interrupt + Files actions live at the
          right (`ml-auto`) of the badges row so the page-level chrome
          stays one band tall. */}
      <div className="pl-3 pr-4 py-3 flex flex-col gap-2 shrink-0">
        {applicationReturnPath && <Link to={applicationReturnPath} className="w-fit text-sm text-brand hover:underline">← Back to Application</Link>}
        <div className="flex items-center gap-2 min-w-0">
          {editingSessionTitle ? (
            <>
              <input
                autoFocus
                aria-label="Session name"
                value={sessionTitleDraft}
                onChange={(event) => setSessionTitleDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") void saveSessionTitle();
                  if (event.key === "Escape") setEditingSessionTitle(false);
                }}
                className="h-8 min-w-0 max-w-xl flex-1 rounded-md border border-border bg-bg px-2 text-base font-semibold text-fg outline-none focus:border-brand"
              />
              <Button size="sm" onClick={() => void saveSessionTitle()} disabled={savingSessionTitle}>
                {savingSessionTitle ? "Saving…" : "Save"}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={savingSessionTitle}
                onClick={() => setEditingSessionTitle(false)}
              >
                Cancel
              </Button>
            </>
          ) : (
            <>
              <h1 className="min-w-0 truncate text-lg font-semibold text-fg">{sessionTitle}</h1>
              <button
                type="button"
                onClick={() => {
                  setSessionTitleDraft(sessionTitle === "Untitled" ? "" : sessionTitle);
                  setEditingSessionTitle(true);
                }}
                className="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-fg-muted hover:bg-bg-surface hover:text-fg"
                title="Rename this session"
              >
                <PencilIcon className="size-3.5" />
                {sessionTitle === "Untitled" ? "Name session" : "Rename"}
              </button>
            </>
          )}
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
          <StatusPill
            status={actionRequests.some((action) => action.status === "awaiting")
              ? "awaiting"
              : isQueued && status === "idle" ? "queued"
              : status as "idle" | "running" | "terminated" | "error" | string}
            label={actionRequests.some((action) => action.status === "awaiting")
              ? "Awaiting approval"
              : isQueued && status === "idle" ? "queued" : undefined}
          />
          {/* Trajectory outcome chip — only when the trajectory has actually
              finished. While the session is still running we let StatusPill
              carry the "Running…" signal alone (per Phase 3 spec) instead of
              double-pilling. */}
          <TrajectoryOutcomeChip trajectory={trajectory} />
          {sessionMeta.branch?.source_session_id && (
            <Link className="text-xs text-brand hover:underline" to={`/sessions/${sessionMeta.branch.source_session_id}`}>
              Source response #{sessionMeta.branch.source_response_seq ?? "?"}
            </Link>
          )}
          {(childBranchesResponse?.data ?? []).map((branch) => (
            <Link key={branch.id} className="text-xs text-brand hover:underline" to={`/sessions/${branch.id}`}>
              Branch from response #{branch.source_response_seq}
            </Link>
          ))}
          {/* Reward chip — final_reward + verifier_id tooltip. Hidden when
              the verifier hasn't run (no trajectory.reward) so we don't
              imply "no reward = score 0". */}
          <TrajectoryRewardChip trajectory={trajectory} />
          {/* Always render env + agent + vault badges so an operator can
              see what makes up this session at a glance. Name falls back
              to a short ID slice if the snapshot didn't carry one — better
              "agent_…XYZ" than nothing. */}
          {(sessionMeta.agentSnapshot?.id || agentId) && (
            <Badge
              icon={<AgentIcon />}
              label={<span className="inline-flex items-center gap-2">
                <span>{sessionMeta.agentSnapshot?.name || shortenId(sessionMeta.agentSnapshot?.id || agentId)} · v{sessionMeta.agentSnapshot?.version ?? "?"}</span>
                {!sessionMeta.isAskOma && <SessionAgentVersionStatus agentId={sessionMeta.agentSnapshot?.id || agentId} boundVersion={sessionMeta.agentSnapshot?.version} placement="badge" />}
              </span>}
              onClick={sessionMeta.isAskOma ? undefined : () =>
                setResourcePanel({ kind: "agent", id: sessionMeta.agentSnapshot?.id || agentId })
              }
            />
          )}
          {agentHarness && (
            <Badge
              icon={<HarnessIcon />}
              label={`harness: ${agentHarness}`}
              title={`Harness: ${agentHarness}`}
            />
          )}
          {sessionMeta.environmentId && (
            <Badge
              icon={<EnvIcon />}
              label={sessionMeta.envSnapshot?.name || shortenId(sessionMeta.environmentId)}
              onClick={() =>
                setResourcePanel({ kind: "environment", id: sessionMeta.environmentId! })
              }
            />
          )}
          {latestSandbox && (
            <SandboxContextChip
              context={{
                type: "sandbox",
                provider: latestSandbox.provider,
                sandbox_id: latestSandbox.id,
                sandbox_name: latestSandbox.name,
                generation: latestSandbox.generation ?? latestExecutionContext?.generation ?? 1,
                environment_id: sessionMeta.environmentId,
              }}
              status={latestSandbox.status}
            />
          )}
          {(sessionMeta.vaults ?? sessionMeta.vaultIds?.map((id) => ({ id, display_name: undefined })) ?? []).map((v) => (
            <Badge
              key={v.id}
              icon={<VaultIcon />}
              label={v.display_name || shortenId(v.id)}
              onClick={() => setResourcePanel({ kind: "vault", id: v.id })}
            />
          ))}
          {sessionMeta.evaluation && (
            <Link
              to={`/evals/${sessionMeta.evaluation.runId}${sessionMeta.evaluation.taskId ? `?task=${encodeURIComponent(sessionMeta.evaluation.taskId)}` : ""}`}
              className="text-xs text-brand hover:underline"
              title={`Eval Run ${sessionMeta.evaluation.runId}${sessionMeta.evaluation.taskId ? `, task ${sessionMeta.evaluation.taskId}` : ""}`}
            >
              Eval task{sessionMeta.evaluation.taskId ? `: ${sessionMeta.evaluation.taskId}` : ""}{typeof sessionMeta.evaluation.trialIndex === "number" ? ` · trial ${sessionMeta.evaluation.trialIndex}` : ""}
            </Link>
          )}
          <SessionDurationBadge events={events} />
          {sessionMeta.createdAt && <RelativeTimeBadge iso={sessionMeta.createdAt} />}
          </div>
          <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
            {/* Interrupt — only while the session is actively running.
                Posts user.interrupt scoped to the active thread; server fires
                thread AbortController + flushes pending events + emits
                status_idle. Recovery path for stuck-Running sessions where a
                DO eviction killed the stream and no clean status_idle ever
                landed. */}
            {status === "running" && (
              <button
                onClick={() => void interrupt()}
                disabled={interrupting}
                className="inline-flex items-center justify-center px-2.5 py-1 min-h-11 sm:min-h-0 rounded-md text-xs font-medium bg-bg-surface/60 text-fg-muted hover:bg-bg-surface hover:text-fg disabled:opacity-50 transition-colors duration-[var(--dur-quick)] ease-[var(--ease-soft)]"
                title="Interrupt the active turn on this thread"
              >
                {interrupting ? "Interrupting…" : "Interrupt"}
              </button>
            )}
            <Button
              onClick={() => {
                setPreview(undefined);
                setShowAskOma(true);
                setAskOmaLoading(false);
                setAskOmaAnswer("");
                setAskOmaQuestion("");
                setAskOmaAction("trace_conversation_flow");
              }}
              variant="outline"
              size="sm"
              className={ASSISTANT_CTA_CLASS}
              title="Ask OMA to analyze this session"
            >
              <SparklesIcon className="size-3.5" />
              Ask OMA
            </Button>
            <button
              onClick={() => {
                if (!activePreview && showFiles && outputsResponse === undefined) setShowFiles(false);
                else openResponseOutputs();
              }}
              className={`inline-flex items-center justify-center px-2.5 py-1 min-h-11 sm:min-h-0 rounded-md text-xs font-medium transition-colors duration-[var(--dur-quick)] ease-[var(--ease-soft)] ${
                showFiles
                  ? "bg-bg-surface text-fg"
                  : "bg-bg-surface/60 text-fg-muted hover:bg-bg-surface hover:text-fg"
              }`}
              title="Session outputs"
            >
              Session outputs
            </button>
          </div>
        </div>
        {agentHarness === "deepagents" && (
          <DeepAgentsHarnessPanel events={events} />
        )}
      </div>

      {/* Thread selector — only when sub-agent threads exist. Primary
          is implicit at index 0 ("Main"); sub-agent tabs appear as new
          threads spawn (live-updated by session.thread_created handler).
          Selecting a thread filters both Conversation and Timeline views.
          Renders as a depth-indented tree when sub-agents themselves
          spawn sub-workers — flat horizontal row for the common case
          (single layer of workers under primary). */}
      {threads.length > 0 && view !== "resources" && (
        <ThreadTree
          threads={labeledThreads}
          activeThreadId={activeThreadId}
          onSelect={setActiveThreadId}
        />
      )}

      {/* View tabs */}
      <div role="tablist" aria-label="Session view" className="pl-3 pr-4 flex items-center gap-1 shrink-0">
        <ViewTab label="Conversation" active={view === "chat"} onClick={() => setView("chat")} />
        <ViewTab label="Resources" active={view === "resources"} onClick={() => setView("resources")} />
        <ViewTab label="Debug" active={view === "debug"} onClick={() => setView("debug")} />
        {view === "debug" && (
          <span className="ml-auto text-xs text-fg-subtle font-mono">{filteredEvents.length} events</span>
        )}
        {/* Trajectory viewer trigger — pushed to the right edge of the tab
            row. Disabled until the lazy fetch resolves so the click never
            opens an empty modal. Errors keep the button enabled (the modal
            shows the error). */}
        <button
          onClick={() => setShowTrajectory(true)}
          disabled={trajectory === undefined || trajectory === "loading"}
          className={`${view === "debug" ? "ml-3" : "ml-auto"} inline-flex items-center min-h-11 sm:min-h-0 text-xs text-fg-muted hover:text-fg disabled:opacity-40 disabled:cursor-not-allowed bg-bg-surface/60 hover:bg-bg-surface rounded px-2 py-1 transition-colors duration-[var(--dur-quick)] ease-[var(--ease-soft)] my-1.5`}
          title={
            trajectory === "loading"
              ? "Loading trajectory…"
              : trajectory === "error"
              ? "Trajectory unavailable — click to inspect error"
              : "View raw Trajectory v1 envelope"
          }
        >
          Trajectory
        </button>
      </div>

      {/* Filter tabs — narrow the timeline / conversation / events view
          by event category. Counts recompute per render off `events`
          (cheap: single pass, ~O(n) at typical session sizes < 5k rows).
          Selecting the currently-active filter clears it — matches the
          faceted-filter UX in AgentsList. */}
      {view !== "resources" && <EventFilterTabs
        events={activeThreadEvents}
        activeFilter={eventFilter}
        onSelect={(cat) => setEventFilter(eventFilter === cat ? null : cat)}
      />}
      {view === "debug" && (
        <div className="pl-3 pr-4 py-1.5 border-b border-border/40 flex items-center gap-1 shrink-0">
          <DebugViewTab
            label="Events"
            active={debugView === "events"}
            onClick={() => setDebugView("events")}
          />
          <DebugViewTab
            label="Timeline"
            active={debugView === "timeline"}
            onClick={() => setDebugView("timeline")}
          />
          <span className="ml-2 text-xs text-fg-subtle">
            Same event stream, two debug views.
          </span>
        </div>
      )}

      {/* Linear context (when triggered by a Linear webhook) */}
      {linear && (
        <div className="pl-3 pr-4 py-2 bg-info-subtle text-xs flex items-center gap-2 text-info">
          <span>🔗</span>
          <span className="font-medium">Linear</span>
          <span className="opacity-60">·</span>
          <span>
            issue{" "}
            <span className="font-mono">{linear.issueIdentifier ?? linear.issueId}</span>
          </span>
          {linear.workspaceId && (
            <a
              href={`https://linear.app`}
              target="_blank"
              rel="noreferrer"
              className="ml-auto hover:underline"
            >
              Open in Linear ↗
            </a>
          )}
        </div>
      )}

      {/* Slack context (when triggered by a Slack event) */}
      {slack && (
        <div className="pl-3 pr-4 py-2 bg-accent-violet-subtle text-xs flex items-center gap-2 text-accent-violet flex-wrap">
          <span>💬</span>
          <span className="font-medium">Slack</span>
          <span className="opacity-60">·</span>
          <span>
            {slack.channelId ? (
              slack.workspaceId ? (
                <a
                  href={`slack://channel?team=${slack.workspaceId}&id=${slack.channelId}`}
                  className="font-mono underline hover:no-underline"
                  title="Open in Slack desktop"
                >
                  channel {slack.channelId} ↗
                </a>
              ) : (
                <>
                  channel <span className="font-mono">{slack.channelId}</span>
                </>
              )
            ) : (
              "—"
            )}
            {slack.threadTs && (
              <>
                {" "}thread{" "}
                <span className="font-mono">{slack.threadTs}</span>
              </>
            )}
          </span>
          {slack.eventKind && (
            <span className="opacity-60 font-mono uppercase tracking-wider text-[10px]">
              {slack.eventKind}
            </span>
          )}
          {slack.publicationId && (
            <>
              <span className="opacity-60">·</span>
              <Link
                to={`/integrations/slack/publish?pub=${slack.publicationId}`}
                className="underline hover:no-underline"
                title="Open the Slack publication this session is bound to"
              >
                publication →
              </Link>
            </>
          )}
        </div>
      )}

      {/* Filter by selected thread. Untagged events (legacy + spans
          that haven't been thread-stamped yet) are treated as primary —
          matches the bridge filter in handleSSEStream. */}
      {(() => null)()}
      <div className="flex-1 flex min-h-0">
        <div className="flex-1 flex flex-col min-w-0">
      {view === "resources" ? (
        <div className="flex-1 min-h-0 overflow-y-auto p-4 sm:p-6">
          <div className="mx-auto max-w-5xl space-y-6">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div>
                <h2 className="text-xl font-semibold text-fg">Session resources</h2>
                <p className="mt-1 text-sm text-fg-muted">Session files: {sessionFileUsage.count}/{SESSION_FILE_LIMITS.maxFiles} · {formatBytes(sessionFileUsage.totalBytes)}/{formatBytes(SESSION_FILE_LIMITS.maxTotalBytes)} total · max {formatBytes(SESSION_FILE_LIMITS.maxFileBytes)} per file. Browse Paperless separately.</p>
              </div>
              <Button variant="outline" onClick={() => setShowWorkspaceFiles(true)}>Add workspace file</Button>
            </div>
            {id && <PaperlessDocumentPicker
              sessionId={id}
              attachedResources={sessionResourcesResponse?.data ?? []}
              onAttached={async (resources) => { if (resources?.length) stagePaperlessFiles(resources); await refetchSessionResources(); }}
            />}
            <section className="space-y-2" aria-label="Attached session resources">
              <h3 className="font-semibold text-fg">Attached Paperless files <span className="text-fg-muted">({(sessionResourcesResponse?.data ?? []).filter((resource) => resource.type === "paperless_document").length})</span></h3>
              {(sessionResourcesResponse?.data ?? []).filter((resource) => resource.type === "paperless_document").length === 0
                ? <p className="rounded-lg border border-dashed border-border p-4 text-sm text-fg-muted">No Paperless documents attached to this Session yet.</p>
                : <div className="divide-y divide-border rounded-lg border border-border">
                  {(sessionResourcesResponse?.data ?? []).filter((resource) => resource.type === "paperless_document").map((resource) => (
                    <article key={resource.id} className="grid gap-1 p-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium text-fg" title={resource.filename}>{resource.filename ?? `Paperless document #${resource.document_id}`}</p>
                        <p className="text-xs text-fg-muted">Document {resource.document_id} · version {resource.version_id} · {resource.variant === "archive" ? "Archive PDF" : "Original file"} · {resource.media_type ?? "file"}{typeof resource.size_bytes === "number" ? ` · ${resource.size_bytes.toLocaleString()} bytes` : ""}</p>
                      </div>
                      <Button size="sm" variant="outline" onClick={() => { stagePaperlessFiles([resource]); setView("chat"); }}>Use in next message</Button>
                      <span className="max-w-full break-all font-mono text-[10px] text-fg-subtle">{resource.checksum ? `SHA-256 ${resource.checksum}` : "Pinned Paperless version"}</span>
                    </article>
                  ))}
                </div>}
            </section>
          </div>
        </div>
      ) : view === "chat" ? (
        <>
          {/* Conversation surface. ai-elements <Conversation> wraps
              StickToBottom, which auto-pins to the latest message while
              the user is at the bottom and surfaces a "jump to latest"
              affordance via <ConversationScrollButton> the moment they
              scroll up — replaces the hand-rolled scrollTo effect.

              Render order intentionally mirrors the pre-migration layout:
                1) canonical events (filtered to the active thread)
                2) optimistic outbox slot (instant feedback on Send)
                3) server-mirrored pending outbox (queued user.* events)
                4) in-flight thinking streams
                5) in-flight tool-input streams
                6) in-flight assistant text streams
                7) local busy indicator while Console is waiting for the
                   first assistant stream/tool event and
                   nothing else streaming yet */}
          <Conversation className="flex-1 min-h-0">
            <ConversationContent className="pl-3 pr-4 py-6 gap-4">
              {(() => {
                // Server-returned events are now in canonical drain order
                // (events.seq = INSERT order = what the model saw). The
                // pre-3a3e7ec client-side sort by processed_at_ms is
                // retired; pending events live in a separate outbox below
                // and never mix into this seq-ordered timeline.
                const filtered = filteredEvents;
                // Pre-pair tool_use ↔ result events. Three flavors per the
                // wire spec emitted in default-loop.ts:emitToolCallEvent /
                // emitToolResultEvent:
                //   • builtin tools  → agent.tool_use         + agent.tool_result        (key: tool_use_id)
                //   • custom tools   → agent.custom_tool_use  + agent.tool_result        (key: tool_use_id) ← same result type
                //   • MCP tools      → agent.mcp_tool_use     + agent.mcp_tool_result    (key: mcp_tool_use_id)
                // The previous pairing only covered builtin → custom tools
                // (e.g. general_subagent) showed their result as an "unpaired"
                // orphan block because the use side was custom_tool_use.
                const resultByToolUseId = new Map<string, typeof filtered[number]>();
                // session.error → upstream model_request_end error_message
                // map. session.error's payload from SSE only carries the
                // generic "No output generated. Check the stream for errors."
                // — the actionable cause (e.g. "usage limit exceeded (2056)",
                // "context length", "401 from upstream") is on the preceding
                // span.model_request_end with is_error=true. Walk forward
                // remembering the last failed model end and attach it to the
                // next session.error we hit. Cleared by any model_request_end
                // with finish_reason!=error (succeeded → previous failure is
                // no longer the immediate cause). Keyed by stable event id
                // so EventRender can look it up at render time.
                const sessionErrorCause = new Map<string, { error: string; model?: string }>();
                let pendingModelErr: { error: string; model?: string } | null = null;
                for (const ev of filtered) {
                  if (ev.type === "agent.tool_result") {
                    const id = (ev as { tool_use_id?: string }).tool_use_id;
                    if (id) resultByToolUseId.set(id, ev);
                  } else if (ev.type === "agent.mcp_tool_result") {
                    const id = (ev as { mcp_tool_use_id?: string }).mcp_tool_use_id;
                    if (id) resultByToolUseId.set(id, ev);
                  } else if (ev.type === "span.model_request_end") {
                    const d = (ev as { data?: { finish_reason?: string; error_message?: string; model?: string }; finish_reason?: string; error_message?: string; model?: string });
                    const finish = d.data?.finish_reason ?? d.finish_reason;
                    const errMsg = d.data?.error_message ?? d.error_message;
                    const model = d.data?.model ?? d.model;
                    if (finish === "error" && errMsg) {
                      pendingModelErr = { error: errMsg, model };
                    } else if (finish && finish !== "error") {
                      pendingModelErr = null;
                    }
                  } else if (ev.type === "session.error") {
                    const id = (ev as { id?: string }).id;
                    if (id && pendingModelErr) {
                      sessionErrorCause.set(id, pendingModelErr);
                      pendingModelErr = null;
                    }
                  }
                }
                const pairedResultIds = new Set<string>();
                // Preparation is an ephemeral activity state like live
                // thinking. Successful cards disappear once the model begins
                // responding; failures and degraded states stay in the
                // conversation, while Debug always receives `filtered`.
                const conversationEvents = filtered.filter(
                  (event, index) =>
                    !shouldHideProvisioningInConversation(filtered, index)
                    && shouldRenderConversationEvent(event),
                );
                return conversationEvents.map((e, i) => {
                  // Stable React key — `e.id` (sevt_*) lives on every event
                  // server-side via the stamp callback in session-do.ts, so
                  // SSE-arrived rows already have it. Fall back to seq for
                  // legacy events that pre-date the stamp, and to a synthetic
                  // marker (type + index) as last resort. Index alone broke
                  // because new events appended mid-list re-keyed every later
                  // bubble → React unmount/remount → the entire conversation
                  // appeared to flicker on every chunk delivery.
                  const stableKey =
                    (e as { id?: string }).id
                    ?? (e as { seq?: number }).seq
                    ?? `idx-${e.type}-${i}`;
                  // Tool-result that's been folded into its use card —
                  // skip standalone render. Both wire shapes: agent.tool_result
                  // (covers builtin + custom) keys on tool_use_id;
                  // agent.mcp_tool_result keys on mcp_tool_use_id.
                  if (e.type === "agent.tool_result") {
                    const tuid = (e as { tool_use_id?: string }).tool_use_id;
                    if (tuid && pairedResultIds.has(tuid)) return null;
                  }
                  if (e.type === "agent.mcp_tool_result") {
                    const tuid = (e as { mcp_tool_use_id?: string }).mcp_tool_use_id;
                    if (tuid && pairedResultIds.has(tuid)) return null;
                  }
                  // Tool-use of any flavor: pair with its result if present,
                  // render as one card. All three use-types carry the
                  // call id on EventBase.id (overrides the inherited field
                  // per emitToolCallEvent), so the lookup is uniform.
                  let pairedResult: typeof filtered[number] | undefined;
                  if (
                    e.type === "agent.tool_use"
                    || e.type === "agent.custom_tool_use"
                    || e.type === "agent.mcp_tool_use"
                  ) {
                    const tuid = (e as { id?: string }).id;
                    if (tuid && resultByToolUseId.has(tuid)) {
                      pairedResult = resultByToolUseId.get(tuid);
                      pairedResultIds.add(tuid);
                    }
                  }
                  const presentationRetry = isPresentationToolRetry(conversationEvents, i);
                  const todoPlan = deepAgentsTodoPlansByAnchorEventKey.get(
                    sessionEventProjectionKey(e),
                  );
                  const taskThreadId = activeThreadId === "sthr_primary"
                    && e.type === "agent.tool_use"
                    && e.name === "task"
                    && typeof e.id === "string"
                    ? deepAgentsThreadIdForTask(e.id)
                    : undefined;
                  const actionRequest = typeof e.id === "string"
                    ? activeActionRequests.find((action) => action.toolUseId === e.id)
                    : undefined;
                  const responseSeq = (e as { seq?: number }).seq;
                  const output = conversationOutputs?.sessionId === id ? conversationOutputs : undefined;
                  const deliveries = (e.type === "agent.message" || e.type === "agent.presentation" || e.type === "user.message")
                    ? output?.deliveries.filter((row) => row.response_seq === responseSeq) ?? [] : [];
                  return (
                    <div
                      id={typeof (e as { seq?: unknown }).seq === "number"
                        ? `session-event-${(e as { seq: number }).seq}`
                        : undefined}
                      key={stableKey}
                    >
                      {todoPlan && <DeepAgentsTodoPlanCard plan={todoPlan} />}
                      <EventRender
                        event={e}
                        livePending={false}
                        pairedResult={pairedResult}
                        actionRequest={actionRequest}
                        presentationRetry={presentationRetry}
                        taskThreadId={taskThreadId}
                        onOpenTaskThread={taskThreadId ? setActiveThreadId : undefined}
                        modelErrorCause={
                          e.type === "session.error"
                            ? sessionErrorCause.get((e as { id?: string }).id ?? "")
                            : undefined
                        }
                      />
                      {actionRequest && (
                        <ActionPanel action={actionRequest} onDecision={submitToolConfirmation} rendererRegistry={consoleActionRendererRegistry} />
                      )}
                      {deliveries.filter((item) => item.declared || item.artifact_id).map((item) => {
                        const artifact = output?.artifacts.find((value) => value.id === item.artifact_id);
                        const publication = output?.publications.find((value) => value.artifact_id === item.artifact_id && value.status === "succeeded");
                        return <div key={item.path} className="my-1 flex max-w-xl flex-wrap items-center gap-x-3 gap-y-1 rounded border border-border px-3 py-2 text-xs">
                          <FilesIcon className="size-4 shrink-0" />
                          <span className="min-w-0 flex-1 truncate font-medium" title={artifact?.filename ?? item.path.split("/").at(-1)}>{artifact?.filename ?? item.path.split("/").at(-1)}</span>
                          {(artifact?.kind ?? item.kind) === "bundle" && <span className="shrink-0 whitespace-nowrap text-fg-subtle">Bundle</span>}
                          {artifact ? <>
                            <span className="shrink-0 whitespace-nowrap text-fg-subtle">{formatOutputBytes(artifact.size_bytes)}</span>
                            {canPreviewArtifact(artifact.filename) && <button type="button" onClick={() => openArtifactPreview(artifact)} className="shrink-0 whitespace-nowrap text-info hover:underline">Preview</button>}
                            <SaveArtifactButton sessionId={id ?? ""} artifactId={artifact.id} className="shrink-0 whitespace-nowrap text-info hover:underline" />
                            <ArtifactDownloadLink sessionId={id ?? ""} artifact={artifact} className="shrink-0 whitespace-nowrap text-info hover:underline">Download</ArtifactDownloadLink>
                            {id && !sessionMeta.readOnly && !sessionMeta.isAskOma && <UseOutputForNextTurnButton
                              sessionId={id}
                              artifact={artifact}
                              status={status}
                              sandboxLive={latestSandbox?.status === "running" || latestSandbox?.status === "spawning"}
                            />}
                            {!publication && paperlessAvailable && <DropdownMenu>
                              <DropdownMenuTrigger asChild>
                                <button type="button" aria-label="More artifact actions" title="More actions"
                                  className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-fg-muted hover:bg-bg-surface hover:text-fg">
                                  <MoreHorizontalIcon aria-hidden="true" className="size-4" />
                                </button>
                              </DropdownMenuTrigger>
                              <DropdownMenuContent align="end" className="w-52">
                                <DropdownMenuItem onSelect={() => openResponseOutputs(responseSeq, artifact)}>
                                  Archive to Paperless…
                                </DropdownMenuItem>
                              </DropdownMenuContent>
                            </DropdownMenu>}
                          </> : <span className="text-fg-subtle">{item.artifact_id ? "OMA download expired" : item.error ??
                            (item.sandbox_available ? "Awaiting collection" : "Sandbox unavailable")}</span>}
                          {publication?.document_url && <a href={publication.document_url} target="_blank" rel="noopener noreferrer"
                            className="text-info hover:underline">Open in Paperless</a>}
                        </div>;
                      })}
                      <ConversationEventTimestamp event={e} pairedResult={pairedResult} sessionId={id ?? ""}
                        feedbackActions={renderResponseActions(e)} outputCount={deliveries.length} onOpenOutputs={() => openResponseOutputs(responseSeq)} />
                    </div>
                  );
                });
              })()}
              {/* Optimistic outbox slot — what the user just typed before
                  the server's system.user_message_pending broadcast lands.
                  Rendered above the server-mirrored outbox so the typed
                  text appears INSTANTLY (no 100-500ms void after Send).
                  Cleared by the SSE handler the moment the server picks it
                  up; rendered with the same hourglass treatment as the
                  server-side rows so the UI is visually consistent. */}
              {localPending && activeThreadId === "sthr_primary" && (
                <EventRender
                  key="local-pending"
                  event={{
                    type: "user.message",
                    content: [{ type: "text", text: localPending }],
                    metadata: { presentation: { attachments: localPendingAttachments } },
                  } as Event}
                  livePending={true}
                />
              )}
              {/* Pending outbox — server-mirrored queue rows that haven't
                  been drained yet. Keyed by event_id; rendered below the
                  timeline, never inline. The hourglass treatment is the
                  visual tell ("queued, not yet ingested by the agent").
                  Filtered to the active thread. */}
              {activePendingOutbox.map((p) => (
                <EventRender
                  key={`pending-${p.event_id}`}
                  event={p.event}
                  livePending={true}
                />
              ))}
              {/* In-flight thinking streams. Render before message/tool
                  streams so the visual order roughly matches what the
                  LLM produced (Anthropic emits reasoning before text/tool).
                  <Reasoning isStreaming> auto-opens, shows a shimmering
                  "Thinking…" trigger, computes the duration when streaming
                  ends, and auto-collapses on completion. */}
              {Array.from(thinkingStreams.entries()).filter(([, stream]) => stream.threadId === activeThreadId).map(([tid, stream]) => (
                <Reasoning key={`think-${tid}`} isStreaming defaultOpen>
                  <ReasoningTrigger />
                  <ReasoningContent>{stream.text}</ReasoningContent>
                </Reasoning>
              ))}
              {/* In-flight tool inputs — partial JSON shown in a code box
                  inside a Tool card with state="input-streaming" ("Pending"
                  badge). Replaced by the canonical tool_use card the
                  moment the matching agent.tool_use lands. */}
              {Array.from(toolInputStreams.entries()).filter(([, stream]) => stream.threadId === activeThreadId).map(([tid, { name, partial }]) => (
                <Tool key={`tin-${tid}`} defaultOpen>
                  <ToolHeader
                    type="dynamic-tool"
                    toolName={name ?? "tool"}
                    state="input-streaming"
                  />
                  <ToolContent>
                    {partial && (
                      <div className="space-y-2 overflow-hidden">
                        <h4 className="font-medium text-muted-foreground text-xs uppercase tracking-wide">
                          Streaming input
                        </h4>
                        <div className="rounded-md bg-muted/50">
                          <CodeBlock code={partial} language="json" />
                        </div>
                      </div>
                    )}
                  </ToolContent>
                </Tool>
              ))}
              {/* In-flight assistant message text streams — rendered as a
                  regular assistant Message whose body grows as chunks
                  arrive. Cursor block keeps the "still writing" cue from
                  the old StreamingBubble. */}
              {Array.from(streams.entries()).filter(([, stream]) => stream.threadId === activeThreadId).map(([mid, stream]) => (
                <Message key={`stream-${mid}`} from="assistant">
                  <MessageContent>
                    <Markdown>{stream.text}</Markdown>
                    <span className="inline-block w-1.5 h-3.5 bg-fg-subtle/50 align-middle ml-0.5 animate-pulse" />
                  </MessageContent>
                </Message>
              ))}
              {/* Console-only activity indicator. It is derived from local
                  submit state + existing session status, so it does not add
                  events or affect SDK consumers. */}
              {showAgentBusyIndicator && (
                <Message from="assistant" className="max-w-fit">
                  <MessageContent className="rounded-lg bg-bg-surface/70 px-3 py-2 text-fg-muted">
                    <span className="inline-flex items-center gap-2 text-sm">
                      <span>Working...</span>
                      {(provisioningActivity || modelActivity) && (
                        <span className="text-fg-subtle">· {provisioningActivity?.detail ?? modelActivity}</span>
                      )}
                      {activityStartedAt && <ElapsedActivity startedAt={activityStartedAt} />}
                      <span className="inline-flex items-center gap-1" aria-hidden="true">
                        <span className="h-1.5 w-1.5 rounded-full bg-fg-subtle animate-pulse" style={{ animationDelay: "0ms" }} />
                        <span className="h-1.5 w-1.5 rounded-full bg-fg-subtle animate-pulse" style={{ animationDelay: "150ms" }} />
                        <span className="h-1.5 w-1.5 rounded-full bg-fg-subtle animate-pulse" style={{ animationDelay: "300ms" }} />
                      </span>
                    </span>
                  </MessageContent>
                </Message>
              )}
            </ConversationContent>
            <ConversationScrollButton />
          </Conversation>

          {/* Prompt input. ai-elements <PromptInput> wraps a <form> with
              an InputGroup-based textarea + attachment lifecycle; we
              hand it our own onSubmit so the existing send() (POST
              /events) stays the source of truth. The + button only
              accepts images, documents, and text files — images go inline to the model as vision
              inputs. Non-image attachments belong on the mount-based
              session resources path, not this button.

              Wireless treatment: composer sits flush against the
              conversation above on a `bg-bg` (white) surface — no
              line, no top padding, just `pb-4` for breathing room
              below. */}
          <div className="pl-3 pr-4 pb-4 bg-bg shrink-0">
            <PromptInput
              accept={SESSION_MESSAGE_FILE_ACCEPT}
              multiple
              maxFiles={Math.max(0, SESSION_FILE_LIMITS.maxFiles - sessionFileUsage.count)}
              maxFileSize={SESSION_FILE_LIMITS.maxFileBytes}
              maxTotalFileSize={SESSION_FILE_LIMITS.maxTotalBytes}
              existingTotalFileSize={sessionFileUsage.totalBytes}
              onError={(err) => toast.error(err.message)}
              globalDrop
              onSubmit={async ({ text, files }) => {
                // PromptInput captured the textarea's value into `text`
                // and the picked/dropped files into `files`, then
                // form.reset() before this handler runs. send() owns
                // clearing the mirrored `input` state, the optimistic
                // outbox slot, and the file uploads.
                //
                // Locally selected files retain their original File object.
                // Provider-backed attachments fall back to reconstruction
                // from their URL before send() uploads them via FormData.
                const rawFiles = await Promise.all(
                  files.map(async (f) => {
                    if (f.originalFile) return f.originalFile;
                    const resp = await fetch(f.url);
                    const blob = await resp.blob();
                    return new File(
                      [blob],
                      f.filename ?? "file",
                      { type: f.mediaType ?? blob.type },
                    );
                  }),
                );
                await send(text, rawFiles);
              }}
            >
              <AttachmentChips />
              {stagedMessageFiles.length > 0 && <PromptInputHeader className="gap-1.5 px-3 pt-2 pb-0" aria-label="Draft message attachments">
                {stagedMessageFiles.map((file) => <span key={file.resource_id ?? file.file_id} className="inline-flex items-center gap-2 rounded-md border border-border bg-bg-surface px-2 py-1 text-xs">
                  <span>📎 {file.filename} <span className="text-fg-muted">{file.source === "paperless" ? `· Paperless · v${file.version_id}` : "· Workspace"}</span></span>
                  <button type="button" aria-label={`Remove ${file.filename} from message`} disabled={sending}
                    onClick={() => setStagedMessageFiles((current) => current.filter((item) => item !== file))}>×</button>
                </span>)}
              </PromptInputHeader>}
              <PromptInputTextarea
                placeholder="Send a message…  (drag files in or click ＋ to attach images, documents, or text files)"
                disabled={sending}
                onChange={(e) => setInput(e.currentTarget.value)}
              />
              <PromptInputFooter>
                <PromptInputTools>
                  <AttachButton
                    onAddFromWorkspace={() => setShowWorkspaceFiles(true)}
                    onBrowsePaperless={() => setView("resources")}
                  />
                  <PromptInputButton
                    type="button"
                    title="Render latest response"
                    aria-label="Render latest response"
                    onClick={() => void visualizeLatestResponse()}
                    disabled={sending}
                  >
                    <SparklesIcon className="size-4" />
                  </PromptInputButton>
                </PromptInputTools>
                <PromptInputSubmit
                  status={sending ? "submitted" : undefined}
                  disabled={sending}
                />
              </PromptInputFooter>
            </PromptInput>
          </div>
        </>
      ) : debugView === "timeline" ? (
        <TimelineView events={filteredEvents} />
      ) : (
        // view === "events" — master/detail wire-event browser. Same
        // thread + category filter pipeline as the other views so the
        // three tabs stay in sync.
        <EventsView events={filteredEvents} />
      )}
        </div>
        {!activePreview && resourcePanel && (
          <ResourcePanel
            panel={resourcePanel}
            onClose={() => setResourcePanel(null)}
            agentBoundVersion={sessionMeta.agentSnapshot?.version}
          />
        )}
        {!activePreview && showFiles && id && (
          <FilesPanel key={`${id}:${outputsResponse ?? "all"}`} sessionId={id} responseSeq={outputsResponse}
            conversationOutputs={conversationOutputs?.sessionId === id ? conversationOutputs : undefined}
            onPreview={openArtifactPreview} publicationArtifact={publicationArtifact} onOutputsChanged={() => setOutputsRevision((value) => value + 1)}
            onClose={() => setShowFiles(false)} />
        )}
        {activePreview && <ArtifactPreview key={`${activePreview.sessionId}:${activePreview.artifact.id}`}
          selection={collectedArtifactPreview(activePreview.sessionId, activePreview.artifact)} onClose={() => setPreview(undefined)} />}
        {!activePreview && showAskOma && (
          <AskOmaPanel
            answer={askOmaAnswer}
            action={askOmaAction}
            question={askOmaQuestion}
            loading={askOmaLoading}
            messages={askOmaMessages}
          model={askOmaModel}
          selection={askOmaSelection}
          onSelectIntent={(intent, question) => void askOma("custom", question, intent)}
            onQuestionChange={setAskOmaQuestion}
            onClose={() => setShowAskOma(false)}
            onAsk={(action, question) => void askOma(action, question)}
            formatEvidenceRef={formatSessionEvidenceRef}
            onEvidenceRefClick={(ref) => {
              const seq = sessionEvidenceSequence(ref, id);
              if (seq === null) return;
              setView("chat");
              setEventFilter(null);
              requestAnimationFrame(() => {
                document.getElementById(`session-event-${seq}`)?.scrollIntoView({
                  behavior: "smooth",
                  block: "center",
                });
              });
            }}
          />
        )}
      </div>
      <TrajectoryViewerModal
        open={showTrajectory}
        onClose={() => setShowTrajectory(false)}
        sessionId={id ?? ""}
        trajectory={trajectory}
      />
      <Modal
        open={showWorkspaceFiles}
        onClose={() => setShowWorkspaceFiles(false)}
        title="Add from workspace"
        subtitle="Choose a workspace file to make available to this session. It is not copied or shared with other sessions."
        maxWidth="max-w-2xl"
        footer={<Button variant="outline" onClick={() => setShowWorkspaceFiles(false)}>Done</Button>}
      >
        {workspaceFilesLoading ? (
          <p className="text-sm text-fg-muted">Loading workspace files…</p>
        ) : workspaceFiles.length === 0 ? (
          <p className="text-sm text-fg-muted">No workspace files yet. Upload one from the Files page first.</p>
        ) : (
          <div className="divide-y divide-border rounded-md border border-border">
            {workspaceFiles.map((file) => {
              const attached = attachedWorkspaceFileIds.has(file.id);
              const attaching = attachingWorkspaceFileId === file.id;
              const staged = stagedMessageFiles.some((item) => item.file_id === file.id);
              const tooLarge = file.size_bytes > SESSION_FILE_LIMITS.maxFileBytes;
              const overQuota = !attached && (sessionFileUsage.count >= SESSION_FILE_LIMITS.maxFiles
                || sessionFileUsage.totalBytes + file.size_bytes > SESSION_FILE_LIMITS.maxTotalBytes);
              return (
                <div key={file.id} className="flex items-center gap-3 px-3 py-2.5">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium text-fg" title={file.filename}>{file.filename}</p>
                    <p className="truncate font-mono text-xs text-fg-subtle">{file.media_type} · {formatBytes(file.size_bytes)}</p>
                    {tooLarge && <p className="text-xs text-danger">This file exceeds the 10 MiB Session limit.</p>}
                    {!tooLarge && overQuota && <p className="text-xs text-danger">Adding this file would exceed the Session file quota.</p>}
                  </div>
                  <Button
                    size="sm"
                    variant={attached ? "outline" : "default"}
                    disabled={staged || attachingWorkspaceFileId !== null || tooLarge || overQuota}
                    onClick={() => void addWorkspaceFile(file)}
                  >
                    {staged ? "Added" : attaching ? "Adding…" : attached ? "Use in next message" : "Add"}
                  </Button>
                </div>
              );
            })}
          </div>
        )}
      </Modal>
    </div>
  );
}

/** Outcome chip rendered in the session header strip. Hidden while
 *  the trajectory is loading / errored / still running so we never
 *  paint an inaccurate state. The "running" outcome is intentionally
 *  squelched here — StatusPill already renders the live status. */

function ViewTab({ label, active, onClick }: { label: string; active: boolean; onClick: () => void }) {
  // Wireless tab marker: picked the ghost-pill option (bg-bg-surface)
  // over an underline or accent dot because the entire session-detail
  // surface drops outer dividers in this refactor — leaving a per-tab
  // underline behind would have re-introduced exactly the stacked-lines
  // look the page is trying to escape. Bold + brand text + a subtle
  // surface fill keeps the active state clearly distinguishable without
  // any line at all.
  return (
    <button
      onClick={onClick}
      role="tab"
      aria-selected={active}
      tabIndex={active ? 0 : -1}
      className={`inline-flex items-center justify-center px-3 py-2 min-h-11 sm:min-h-0 text-sm rounded-md my-1.5 transition-colors duration-[var(--dur-quick)] ease-[var(--ease-soft)] ${
        active
          ? "bg-bg-surface text-brand font-semibold"
          : "text-fg-subtle hover:text-fg-muted hover:bg-bg-surface/60"
      }`}
    >
      {label}
    </button>
  );
}

function DebugViewTab({ label, active, onClick }: { label: string; active: boolean; onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      role="tab"
      aria-selected={active}
      tabIndex={active ? 0 : -1}
      className={`inline-flex items-center justify-center px-2.5 py-1 min-h-11 sm:min-h-0 text-xs rounded-md transition-colors duration-[var(--dur-quick)] ease-[var(--ease-soft)] ${
        active
          ? "bg-bg-surface text-fg font-semibold"
          : "text-fg-subtle hover:text-fg-muted hover:bg-bg-surface/60"
      }`}
    >
      {label}
    </button>
  );
}

function SandboxContextChip({
  context,
  status,
  compact = false,
}: {
  context: SandboxExecutionContext;
  status?: SessionSandboxRecord["status"];
  compact?: boolean;
}) {
  const label = context.sandbox_name ?? context.sandbox_id;
  const title = [
    `Sandbox: ${label}`,
    `Provider: ${context.provider}`,
    `Generation: ${context.generation}`,
    context.environment_id ? `Environment: ${context.environment_id}` : null,
    context.worker_id ? `Worker: ${context.worker_id}` : null,
  ].filter(Boolean).join("\n");
  return (
    <Link
      to={`/sandboxes?sandbox=${encodeURIComponent(context.sandbox_id)}`}
      title={title}
      className={`inline-flex items-center gap-1.5 rounded-md bg-bg-surface/60 text-fg-muted hover:bg-bg-surface hover:text-fg transition-colors duration-[var(--dur-quick)] ease-[var(--ease-soft)] ${
        compact ? "px-2 py-1 text-xs" : "px-2.5 py-1 min-h-11 sm:min-h-0 text-xs"
      }`}
    >
      <span aria-hidden>▣</span>
      <span className="font-mono truncate max-w-[18rem]">{shortenId(label)}</span>
      <span className="text-fg-subtle">g{context.generation}</span>
      {status && <span className="text-fg-subtle">· {status}</span>}
    </Link>
  );
}

export interface AskOmaActionOption {
  action: Exclude<AskOmaAction, "custom">;
  title: string;
  description: string;
}

const ASK_OMA_ACTIONS: AskOmaActionOption[] = [
  {
    action: "identify_errors",
    title: "Identify errors",
    description: "Find failed operations, exceptions, auth failures, and likely causes.",
  },
  {
    action: "analyze_performance",
    title: "Analyze performance",
    description: "Review slow model calls, tool latency, timeouts, and idle gaps.",
  },
  {
    action: "trace_conversation_flow",
    title: "Trace conversation flow",
    description: "Follow user messages through model/tool/sandbox events.",
  },
  {
    action: "suggest_improvements",
    title: "Suggest improvements",
    description: "Recommend prompt, tool, MCP, sandbox, or UX improvements.",
  },
];

export function AskOmaPanel({
  answer,
  action,
  question,
  loading,
  onQuestionChange,
  onAsk,
  onClose,
  contextLabel = "Session-wide debugging assistant",
  scope = "session",
  actions = ASK_OMA_ACTIONS,
  placeholder = "Ask about this session...",
  loadingLabel = "Ask OMA is analyzing this session…",
  messages,
  onEvidenceRefClick,
  formatEvidenceRef,
  model,
  selection,
  onSelectIntent,
}: {
  answer: string;
  action: AskOmaAction;
  question: string;
  loading: boolean;
  onQuestionChange: (value: string) => void;
  onAsk: (action: AskOmaAction, question?: string) => void;
  onClose: () => void;
  contextLabel?: string;
  scope?: AskOmaScope;
  actions?: AskOmaActionOption[];
  placeholder?: string;
  loadingLabel?: string;
  messages?: AskOmaPanelMessage[];
  onEvidenceRefClick?: (ref: string) => void;
  formatEvidenceRef?: (ref: string) => string;
  model?: AskOmaModelInfo | null;
  selection?: AskOmaIntentSelection | null;
  onSelectIntent?: (intent: string, question: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [submittedQuestion, setSubmittedQuestion] = useState<string | null>(null);
  const selectedAction = actions.find((item) => item.action === action);
  const selectedPrompt =
    action === "custom"
      ? question.trim()
      : selectedAction?.description ?? "";
  const visiblePrompt = submittedQuestion ?? selectedPrompt;
  const hasMessages = Boolean(messages?.length);
  // A routing fallback is a deliberate next state, not an empty panel. Keep it
  // ahead of the generic suggestions so the user can make the requested choice.
  const showSuggestions = !loading && !answer && !hasMessages && !selection;

  return (
    <aside className={`fixed inset-y-0 right-0 z-40 w-full ${expanded ? "max-w-[630px]" : "max-w-[420px]"} border-l border-border bg-bg shadow-2xl shadow-black/10 flex flex-col min-h-0 transition-[max-width] duration-200`}>
      <button
        type="button"
        onClick={() => setExpanded((value) => !value)}
        className="absolute -left-8 top-3 flex size-8 items-center justify-center rounded-l-md border border-r-0 border-border bg-bg text-fg-muted hover:text-fg"
        title={expanded ? "Use default width" : "Expand Ask OMA panel"}
      >
        {expanded ? "›‹" : "‹›"}
      </button>
      <div className="px-4 py-3 border-b border-border flex items-center gap-3 shrink-0">
        <div className="min-w-0 flex-1">
          <div className="text-sm font-semibold text-fg">Ask OMA</div>
          <div className="text-xs text-fg-subtle">
            {contextLabel}
          </div>
          <AskOmaScopeNotice scope={scope} />
          {model && (
            <div className="mt-1 font-mono text-[10px] text-fg-subtle" title={`Ask OMA model source: ${model.source}`}>
              Model: {model.id} · {model.provider} · {model.source.replace(/_/g, " ")}
            </div>
          )}
        </div>
        <button
          type="button"
          onClick={onClose}
          className="text-fg-subtle hover:text-fg-muted text-lg leading-none px-2"
          title="Close Ask OMA"
        >
          ×
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-4 min-h-0">
        {!showSuggestions && !hasMessages && visiblePrompt && (
          <div className="mb-4 rounded-lg bg-bg-surface px-4 py-3 text-sm leading-relaxed text-fg">
            {visiblePrompt}
          </div>
        )}
        {showSuggestions ? (
          <div className="min-h-full flex flex-col justify-center gap-4">
            <div className="text-center">
              <div className="text-lg font-semibold text-fg">How can I help?</div>
            </div>
            <div className="grid grid-cols-1 gap-3">
              {actions.map((item) => (
                <button
                  key={item.action}
                  type="button"
                  disabled={loading}
                  onClick={() => onAsk(item.action)}
                  className="text-left rounded-lg border border-border bg-bg px-4 py-3 transition-colors duration-[var(--dur-quick)] ease-[var(--ease-soft)] hover:bg-bg-surface disabled:opacity-60"
                >
                  <div className="text-sm font-semibold text-fg">{item.title}</div>
                  <div className="text-xs text-fg-subtle mt-1">{item.description}</div>
                </button>
              ))}
            </div>
          </div>
        ) : loading ? (
          <div className="text-sm text-fg-subtle">{loadingLabel}</div>
        ) : selection ? (
          <div className="space-y-3">
            <div className="rounded-lg border border-amber-300/50 bg-amber-50/50 p-3 text-sm text-fg">
              <p className="font-medium">Choose how Ask OMA should help</p>
              <p className="mt-1 text-fg-muted">{selection.reason === "policy_unconfigured" ? "Automatic routing is not configured for this workspace." : "Ask OMA needs you to choose the intended analysis."}</p>
            </div>
            {selection.candidates.map((candidate) => <button key={candidate.id} type="button" className="w-full rounded-lg border border-border bg-bg p-3 text-left hover:bg-bg-surface" onClick={() => onSelectIntent?.(candidate.id, selection.question)}>
              <p className="font-medium text-fg">{candidate.id === "explain" ? "Explain OMA" : candidate.id === "diagnose" ? "Diagnose this Session" : candidate.id === "evaluate" ? "Analyze this Eval Run" : candidate.id === "compare" ? "Compare selected Eval Runs" : "Inspect"}</p>
              <p className="mt-1 text-xs text-fg-subtle">{candidate.description}</p>
            </button>)}
          </div>
        ) : answer || hasMessages ? (
          <div className="space-y-4">
            {(messages?.length ? messages : [{ id: "current", answer }]).map((message) => (
              <div key={message.id} className="space-y-2">
                {message.question && <div className="rounded-lg bg-bg-surface px-3 py-2 text-xs text-fg-muted">{message.question}</div>}
                <div className="prose prose-sm max-w-none text-fg"><Markdown>{message.answer}</Markdown></div>
                {message.evidenceRefs?.length ? <div className="flex flex-wrap gap-1">{message.evidenceRefs.map((ref) => onEvidenceRefClick ? <button key={ref} type="button" onClick={() => onEvidenceRefClick(ref)} title={ref} className="rounded border border-border px-1.5 py-0.5 text-[10px] text-brand hover:bg-bg-surface">{formatEvidenceRef?.(ref) ?? ref}</button> : <span key={ref} title={ref} className="rounded border border-border px-1.5 py-0.5 text-[10px] text-fg-subtle">{formatEvidenceRef?.(ref) ?? ref}</span>)}</div> : null}
              </div>
            ))}
          </div>
        ) : (
          <div className="text-sm text-fg-subtle">
            Choose a prompt above or ask a custom question.
          </div>
        )}
      </div>

      <form
        className="shrink-0 border-t border-border bg-bg px-4 py-3"
        onSubmit={(e) => {
          e.preventDefault();
          const submitted = question.trim();
          if (!loading && submitted) {
            setSubmittedQuestion(submitted);
            onQuestionChange("");
            onAsk("custom", submitted);
          }
        }}
      >
        <div className="flex items-end gap-2 rounded-xl border border-border bg-bg px-3 py-2 shadow-lg shadow-black/5">
          <textarea
            value={question}
            onChange={(e) => {
              setSubmittedQuestion(null);
              onQuestionChange(e.currentTarget.value);
            }}
            placeholder={placeholder}
            rows={1}
            className="min-h-9 max-h-28 flex-1 resize-none bg-transparent py-2 text-sm text-fg placeholder:text-fg-subtle focus:outline-none"
          />
          <button
            type="submit"
            disabled={loading || question.trim().length === 0}
            className="inline-flex size-9 shrink-0 items-center justify-center rounded-lg bg-amber-300 text-amber-950 hover:bg-amber-200 disabled:opacity-50 disabled:cursor-not-allowed"
            title="Ask OMA"
          >
            <ArrowUpIcon className="size-4" />
          </button>
        </div>
      </form>
    </aside>
  );
}

export interface AskOmaPanelMessage {
  id: string;
  question?: string;
  answer: string;
  evidenceRefs?: string[];
}

function sessionEvidenceSequence(ref: string, sessionId: string | undefined): number | null {
  if (!sessionId) return null;
  const match = new RegExp(`^session:${escapeRegExp(sessionId)}:event:(\\d+)$`).exec(ref);
  return match ? Number(match[1]) : null;
}

function formatSessionEvidenceRef(ref: string): string {
  const match = /^session:[^:]+:event:(\d+)$/.exec(ref);
  return match ? `Session event #${match[1]}` : ref;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Category filter chip row rendered below the view tabs. "All" (null
 * filter) plus one chip per EventCategory. Each chip shows a live count
 * derived from the current events array — categories with zero events
 * are still shown but disabled so the layout stays stable as events
 * stream in. Clicking the currently-active chip clears the filter
 * (same UX as clicking an already-selected faceted filter).
 */
function EventFilterTabs({
  events,
  activeFilter,
  onSelect,
}: {
  events: Event[];
  activeFilter: EventCategory | null;
  onSelect: (cat: EventCategory) => void;
}) {
  const counts = countByCategory(events);
  const chipCls = (active: boolean, disabled: boolean) =>
    `inline-flex items-center gap-1 px-2 py-1 text-xs rounded-md transition-colors duration-[var(--dur-quick)] ease-[var(--ease-soft)] ${
      disabled
        ? "text-fg-subtle/50 cursor-not-allowed"
        : active
        ? "bg-bg-surface text-fg font-semibold"
        : "text-fg-subtle hover:text-fg-muted hover:bg-bg-surface/60"
    }`;
  return (
    <div
      role="tablist"
      aria-label="Filter events by category"
      className="pl-3 pr-4 flex items-center gap-1 shrink-0 border-b border-border/40 pb-1.5"
    >
      <button
        type="button"
        role="tab"
        aria-selected={activeFilter === null}
        onClick={() => {
          // Clear filter by re-invoking with the current active — parent
          // toggles null on repeated select. Passing any category also
          // toggles, so use a real one to avoid an "all" placeholder
          // sentinel; when already null, no-op.
          if (activeFilter !== null) onSelect(activeFilter);
        }}
        className={chipCls(activeFilter === null, false)}
      >
        <span>All</span>
        <span className="text-fg-subtle font-mono">({events.length})</span>
      </button>
      {EVENT_CATEGORIES.map((cat) => {
        const count = counts[cat];
        const disabled = count === 0;
        const active = activeFilter === cat;
        return (
          <button
            key={cat}
            type="button"
            role="tab"
            aria-selected={active}
            disabled={disabled}
            onClick={() => onSelect(cat)}
            className={chipCls(active, disabled)}
            title={disabled ? `No ${CATEGORY_LABELS[cat]} events yet` : undefined}
          >
            <span>{CATEGORY_LABELS[cat]}</span>
            <span className="text-fg-subtle font-mono">({count})</span>
          </button>
        );
      })}
    </div>
  );
}

/** Tighter visual than ViewTab — sub-agent tabs typically need to fit
 *  more than the 2-3 view options. Smaller padding + horizontal scroll
 *  in the parent keeps long sub-agent rosters readable. */
function ThreadTab({
  label,
  active,
  onClick,
  depth = 0,
}: {
  label: string;
  active: boolean;
  onClick: () => void;
  depth?: number;
}) {
  return (
    <button
      onClick={onClick}
      role="tab"
      aria-selected={active}
      tabIndex={active ? 0 : -1}
      className={`py-1 min-h-11 sm:min-h-0 text-xs whitespace-nowrap rounded-md my-1 transition-colors duration-[var(--dur-quick)] ease-[var(--ease-soft)] flex items-center gap-1 ${
        active
          ? "bg-bg-surface text-info font-semibold"
          : "text-fg-subtle hover:text-fg-muted hover:bg-bg-surface/60"
      }`}
      style={{ paddingLeft: `${0.75 + depth * 0.75}rem`, paddingRight: "0.75rem" }}
    >
      {/* Tree branch glyph for depth>0 — visual cue that this thread
          was spawned by another (rather than being a sibling of Main).
          Plain text (not a unicode-only flair) so it survives in both
          dark and light themes without needing a separate icon. */}
      {depth > 0 && <span className="text-fg-subtle">└</span>}
      <span>{label}</span>
    </button>
  );
}

function DeepAgentsHarnessPanel({
  events,
}: {
  events: Event[];
}) {
  const handshake = [...events].reverse().find(
    (event) => event.type === "session.harness_configured" && event.harness === "deepagents",
  );
  const evidence = deriveDeepAgentsRuntimeEvidence(events);
  if (evidence.length === 0) return null;

  return (
    <section className="rounded-lg border border-info/30 bg-info-subtle/30 px-3 py-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-semibold text-fg">DeepAgents runtime</span>
            <span className="rounded-full bg-bg px-2 py-0.5 font-mono text-[10px] text-info">
              {typeof handshake?.version === "string" ? handshake.version : "advanced-beta"}
            </span>
          </div>
          <p className="mt-0.5 text-xs text-fg-subtle">
            DeepAgents-only behavior observed in this session.
          </p>
        </div>
        {handshake && <span className="rounded-full bg-success-subtle px-2 py-0.5 text-[10px] text-success">
          runtime handshake observed
        </span>}
      </div>
      <div className="mt-2 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {evidence.map(({ key, label }) => (
          <div key={key} className="rounded-md border border-border/70 bg-bg px-2.5 py-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-fg">{label}</span>
              <span className="size-2 rounded-full bg-success" />
            </div>
            <div className="mt-1 font-mono text-[10px] text-fg-subtle">{key}</div>
            <div className="mt-1 text-[10px] text-fg-muted">observed in events</div>
          </div>
        ))}
      </div>
    </section>
  );
}

/**
 * Depth-indented thread tree. Root = sthr_primary (rendered as "Main");
 * children indented by parent_thread_id. DFS pre-order so the tree
 * reads top-to-bottom like a stack trace: parents above their children.
 *
 * Orphans (parent_thread_id pointing at a thread we don't know about
 * — possible mid-spawn race or stale snapshot) get re-parented to
 * sthr_primary so they stay visible instead of being hidden in a
 * dangling subtree.
 */
function ThreadTree({
  threads,
  activeThreadId,
  onSelect,
}: {
  threads: SessionThreadSummary[];
  activeThreadId: string;
  onSelect: (id: string) => void;
}) {
  const knownIds = new Set<string>(["sthr_primary", ...threads.map((t) => t.id)]);
  const childrenOf = new Map<string, typeof threads>();
  for (const t of threads) {
    const parent =
      t.parent_thread_id && knownIds.has(t.parent_thread_id)
        ? t.parent_thread_id
        : "sthr_primary";
    const arr = childrenOf.get(parent) ?? [];
    arr.push(t);
    childrenOf.set(parent, arr);
  }
  const flat: Array<{ id: string; label: string; depth: number }> = [
    { id: "sthr_primary", label: "Main", depth: 0 },
  ];
  const walk = (parentId: string, depth: number) => {
    const kids = childrenOf.get(parentId) ?? [];
    for (const k of kids) {
      const name = k.agent_name ?? k.id.slice(0, 12);
      flat.push({ id: k.id, label: k.agent_version === undefined ? name : `${name} · v${k.agent_version}`, depth });
      walk(k.id, depth + 1);
    }
  };
  walk("sthr_primary", 1);
  const maxDepth = flat.reduce((m, n) => Math.max(m, n.depth), 0);
  // When the tree is shallow (one layer of workers under Main), keep
  // the original horizontal row for zero visual change vs Phase 3.
  // Deeper trees switch to a vertical stacked layout so the indentation
  // is actually readable.
  const isFlat = maxDepth <= 1;
  const containerClass = isFlat
    ? "pl-3 pr-4 flex items-center gap-1 shrink-0 overflow-x-auto"
    : "pl-3 pr-4 py-1 flex flex-col items-stretch gap-0 shrink-0 overflow-y-auto max-h-40";
  return (
    <div role="tablist" aria-label="Threads" className={containerClass}>
      {flat.map((n) => (
        <ThreadTab
          key={n.id}
          label={n.label}
          depth={isFlat ? 0 : n.depth}
          active={activeThreadId === n.id}
          onClick={() => onSelect(n.id)}
        />
      ))}
    </div>
  );
}

function SessionDurationBadge({ events }: { events: Event[] }) {
  if (events.length === 0) return null;
  let first = Infinity;
  let last = -Infinity;
  for (const e of events) {
    const ts = (e as { processed_at?: string }).processed_at;
    if (typeof ts !== "string") continue;
    const t = new Date(ts).getTime();
    if (!Number.isFinite(t)) continue;
    if (t < first) first = t;
    if (t > last) last = t;
  }
  if (!Number.isFinite(first) || last <= first) return null;
  return (
    <Badge
      icon={<DurationIcon />}
      label={formatDuration(last - first)}
      title="Wall-clock from first to last event"
    />
  );
}

function RelativeTimeBadge({ iso }: { iso: string }) {
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t)) return null;
  return (
    <Badge
      icon={<ClockIcon />}
      label={formatRelative(Date.now() - t)}
      title={new Date(iso).toLocaleString()}
    />
  );
}


/**
 * Renders a single canonical event using ai-elements primitives. Replaces
 * the pre-migration EventBubble + StreamingBubble + ThinkingStreamingBubble
 * + ToolInputStreamingBubble quartet — the in-flight streaming bubbles are
 * now inlined where they're consumed (using Reasoning isStreaming, Tool
 * input-streaming state, and an assistant Message with a cursor) so this
 * function only needs to handle the canonical event shapes.
 *
 * Type mapping:
 *   user.message              → <Message from="user|system">  (system for wakeups)
 *   agent.message             → <Message from="assistant"> + <Markdown>
 *   agent.thinking            → <Reasoning> + <ReasoningContent>
 *   agent.{tool_use,custom_tool_use,mcp_tool_use} → <Tool> + <ToolHeader> + <ToolInput> + <ToolOutput>
 *   agent.tool_result (orphan only, paired ones folded into use above)
 *                             → <Tool state="output-available"> with only ToolOutput
 *   session.error             → red alert div  (no ai-elements equivalent)
 *   session.warning           → amber alert div  (same)
 *   anything else             → null  (timeline-only events that shouldn't appear in chat)
 */

/**
 * Plain "+" button that opens the PromptInput file picker for images.
 * The stock `PromptInputActionAddAttachments` from ai-elements is a
 * DropdownMenuItem — meant to live inside an action-menu — so dropping
 * it directly into PromptInputTools threw "MenuItem must be used within
/**
 * Renders a row of file-name chips above the textarea when files are
 * attached. Each chip has an X button to remove the attachment. Hidden
 * when no files are selected — zero visual footprint until the user
 * picks a file. Uses PromptInputHeader (order-first InputGroupAddon)
 * so it sits above the textarea inside the InputGroup layout.
 */
function AttachmentChips() {
  const attachments = usePromptInputAttachments();
  if (attachments.files.length === 0) return null;

  return (
    <PromptInputHeader className="gap-1.5 px-3 pt-2 pb-0">
      {attachments.files.map((f) => (
        <span
          key={f.id}
          className="inline-flex items-center gap-1 rounded bg-bg-surface px-2 py-0.5 text-xs text-fg-muted max-w-[180px]"
        >
          <span className="truncate">{f.filename || "file"}</span>
          <button
            type="button"
            className="ml-0.5 text-fg-subtle hover:text-fg shrink-0"
            onClick={() => attachments.remove(f.id)}
            aria-label={`Remove ${f.filename}`}
          >
            ×
          </button>
        </span>
      ))}
    </PromptInputHeader>
  );
}

/**
 * Menu" at render. The menu keeps the two attachment scopes explicit:
 * uploading from the computer creates a session-scoped file, while adding
 * from the workspace creates an explicit session resource.
 */
function AttachButton({ onAddFromWorkspace, onBrowsePaperless }: { onAddFromWorkspace: () => void; onBrowsePaperless: () => void }) {
  const attachments = usePromptInputAttachments();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <PromptInputButton type="button" aria-label="Add attachment" title="Add attachment">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M12 5v14M5 12h14" />
          </svg>
        </PromptInputButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-60 whitespace-nowrap">
        <DropdownMenuItem onSelect={() => attachments.openFileDialog()}>
          Upload from computer
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={onAddFromWorkspace}>
          Add workspace file
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={onBrowsePaperless}>
          Browse Paperless documents
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export interface AskOmaIntentSelection {
  question: string;
  reason: string;
  candidates: Array<{ id: string; description: string }>;
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

export function provisioningPresentation(event: Event): {
  detail: string;
  tone: "running" | "completed" | "degraded" | "failed";
} | null {
  const phase = typeof event.phase === "string" ? event.phase : "ready";
  const phaseLabel: Record<string, string> = {
    acquire_sandbox: "Acquiring sandbox",
    mount_skills: "Mounting skill package",
    resolve_dependencies: "Resolving dependencies",
    create_environment: "Preparing workspace",
    install_dependencies: "Installing dependencies",
    activate_environment: "Activating environment",
    run_healthcheck: "Running health check",
    ready: "Workspace ready",
  };

  if (!event.type.startsWith("session.provisioning_")) return null;
  const message = typeof event.message === "string" ? event.message : phaseLabel[phase] ?? "Preparing workspace";
  const elapsed = typeof event.elapsed_ms === "number" ? ` (${(event.elapsed_ms / 1000).toFixed(1)}s)` : "";
  if (event.type === "session.provisioning_failed") return { detail: `${message}${elapsed}`, tone: "failed" };
  if (event.type === "session.provisioning_degraded") return { detail: `${message}${elapsed}`, tone: "degraded" };
  if (event.type === "session.provisioning_completed" || event.status === "completed") {
    return { detail: `${message}${elapsed}`, tone: "completed" };
  }
  return { detail: `${message}${elapsed}`, tone: "running" };
}

/**
 * Provisioning is transient conversation activity, rather than part of the
 * agent's answer. Keep successful preparation visible until the model starts
 * responding, then collapse it from Conversation. The unfiltered event log is
 * still passed to the Debug views, and degraded/failed preparation remains
 * visible as actionable diagnostic context.
 */
export function shouldHideProvisioningInConversation(events: readonly Event[], eventIndex: number): boolean {
  const event = events[eventIndex];
  return Boolean(event?.type.startsWith("session.provisioning_"));
}

/**
 * ConversationContent is a flex column with a gap between every child. Do not
 * add wrapper nodes for spans, lifecycle records, or other debug-only events:
 * an empty wrapper still occupies a gap and made DeepAgents runs look like
 * they contained large blank sections.
 */
export function shouldRenderConversationEvent(event: Event): boolean {
  switch (event.type) {
    case "user.message":
    case "agent.message":
    case "agent.tool_use":
    case "agent.custom_tool_use":
    case "agent.mcp_tool_use":
    case "agent.tool_result":
    case "agent.mcp_tool_result":
    case "session.error":
    case "session.warning":
      return true;
    case "agent.presentation":
      return Array.isArray(event.blocks) && event.blocks.length > 0;
    case "agent.thinking":
      return typeof (event as { text?: unknown }).text === "string"
        && (event as unknown as { text: string }).text.trim().length > 0;
    default:
      return false;
  }
}

export function isBranchableResponse(event: Event): boolean {
  return event.type === "agent.message" && Number.isSafeInteger(event.seq) && (event.seq ?? 0) > 0;
}

/** Whether a provisioning event should replace the current transient activity
 * cue. Durable history and SSE replay are intentionally excluded: opening a
 * session must not look like the platform is preparing it again. */
export function shouldShowProvisioningActivity(
  event: Event,
  context: {
    historical: boolean;
    loadingHistory: boolean;
    activeTurn: boolean;
    alreadySeen: boolean;
  },
): boolean {
  return event.type.startsWith("session.provisioning_")
    && event.type !== "session.provisioning_completed"
    && !context.historical
    && !context.loadingHistory
    && context.activeTurn
    && !context.alreadySeen;
}

function userMessageAttachments(event: Event): Array<{ fileId: string; filename: string; source?: string; versionId?: number }> {
  const metadata = event.metadata as { presentation?: { attachments?: unknown } } | undefined;
  const sentAttachments = metadata?.presentation?.attachments;
  if (Array.isArray(sentAttachments)) {
    return sentAttachments.flatMap((attachment) =>
      attachment && (typeof attachment.file_id === "string" || (attachment.source === "paperless" && typeof attachment.resource_id === "string")) && typeof attachment.filename === "string"
        ? [{ fileId: attachment.file_id ?? attachment.resource_id, filename: attachment.filename, source: attachment.source, versionId: attachment.version_id }]
        : []);
  }
  if (!Array.isArray(event.content)) return [];
  return event.content.flatMap((block) => {
    if (block.type !== "image" && block.type !== "document") return [];
    const source = (block as { source?: { type?: string; file_id?: string }; title?: string }).source;
    if (source?.type !== "file" || typeof source.file_id !== "string") return [];
    return [{
      fileId: source.file_id,
      filename: (block as { title?: string }).title || source.file_id,
    }];
  });
}

function ElapsedActivity({ startedAt }: { startedAt: number }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  return <span className="text-fg-subtle">· Elapsed {formatDuration(Math.max(0, now - startedAt))}</span>;
}

function EventRender({
  event,
  livePending = false,
  pairedResult,
  actionRequest,
  presentationRetry = false,
  taskThreadId,
  onOpenTaskThread,
  modelErrorCause,
}: {
  event: Event;
  /**
   * Caller-derived "no agent.* event has followed this user.* event
   * yet on the same thread" hint. The wire-level processed_at_ms
   * doesn't update live (no SSE re-broadcast on server UPDATE), so
   * we combine: pending iff (livePending AND wire-level says NULL)
   * OR (livePending true and we have no wire info yet). When livePending
   * is false we KNOW the agent has responded — drop the hourglass
   * regardless of wire state, otherwise the bubble would stay pending
   * for the entire turn even while the agent is mid-stream.
   */
  livePending?: boolean;
  /**
   * The matching `agent.tool_result` (or `agent.mcp_tool_result`) for
   * an `agent.tool_use` (or `custom_tool_use` / `mcp_tool_use`) event,
   * when present in the same filtered list. Caller pre-pairs by id and
   * suppresses the orphan tool_result render. Lets the Tool card show
   * input + output in one collapsible block instead of two disconnected
   * bubbles.
  */
  pairedResult?: Event;
  /** A pending operator decision associated with this tool call. */
  actionRequest?: ActionRequest;
  /** True when this is an immediate corrected retry after a rejected presentation call. */
  presentationRetry?: boolean;
  /** Main-thread task results are kept for the coordinator's context, but
   * their full report belongs in the corresponding child thread. */
  taskThreadId?: string;
  onOpenTaskThread?: (threadId: string) => void;
  /**
   * Upstream model error context for `session.error` events. The
   * SSE-delivered session.error payload only carries a generic
   * "No output generated. Check the stream for errors." message; the
   * actionable cause (rate limit, billing, model 4xx, etc.) lives on
   * the preceding `span.model_request_end` with `is_error=true`. Caller
   * walks the events array and pairs them, passing the looked-up cause
   * here so operators see the real reason inline without diving into
   * the timeline tab. Only meaningful when `event.type === "session.error"`.
   */
  modelErrorCause?: { error: string; model?: string };
}) {
  // AMA pending lifecycle (set by event-log adapter from row.processed_at /
  // row.cancelled_at). Cancelled events stay in the log for audit but
  // the LLM never sees them (eventsToMessages skips); show them with
  // strikethrough so operators know the user retracted them.
  const meta = event as { processed_at_ms?: number | null; cancelled_at_ms?: number | null };
  // The hourglass shows when BOTH conditions hold:
  //   1. Caller says no later non-user event has arrived (livePending)
  //   2. Wire-level processed_at_ms agrees (still null)
  // Either condition flipping → no longer pending.
  const isPending =
    livePending &&
    meta.processed_at_ms == null &&
    meta.cancelled_at_ms == null;
  const isCancelled = meta.cancelled_at_ms != null;

  switch (event.type) {
    case "session.provisioning_started":
    case "session.provisioning_progress":
    case "session.provisioning_completed":
    case "session.provisioning_degraded":
    case "session.provisioning_failed": {
      const presentation = provisioningPresentation(event);
      if (!presentation) return null;
      const icon = presentation.tone === "completed" ? "✓" : presentation.tone === "failed" ? "✕" : presentation.tone === "degraded" ? "!" : "⋯";
      const color = presentation.tone === "failed"
        ? "text-danger"
        : presentation.tone === "degraded"
          ? "text-warning"
          : "text-fg-subtle";
      return (
        <div className={`flex items-center gap-2 text-sm ${color}`}>
          <span aria-hidden>{icon}</span>
          <span>{presentation.detail}</span>
        </div>
      );
    }
    case "user.message": {
      // Wakeups synthesized by the schedule tool's onScheduledWakeup callback
      // also wire-type as user.message (per EventBase metadata convention),
      // but the user did NOT send them — visually distinguish so operators
      // don't get confused. metadata.harness === "schedule" + kind === "wakeup"
      // is the contract: see apps/agent/src/runtime/session-do.ts:onScheduledWakeup.
      const metadata = (event as { metadata?: { harness?: string; kind?: string; scheduled_at?: string; presentation?: { action?: string } } }).metadata;
      const isWakeup = metadata?.harness === "schedule" && metadata?.kind === "wakeup";
      const isPresentationCommand = metadata?.presentation?.action === "render_latest_response";
      const text = Array.isArray(event.content) ? event.content[0]?.text ?? "" : "";
      const attachments = userMessageAttachments(event);

      if (isWakeup) {
        // System-origin: left-aligned via from="system" (Message only
        // applies its right-aligned brand bubble for from="user"; anything
        // else lays out as plain assistant text). Layered on top is a
        // small info chip identifying the wakeup + the scheduled time
        // tooltip for traceability.
        const scheduledAt = metadata?.scheduled_at;
        return (
          <Message from="system">
            <div className="flex items-center gap-1.5 text-xs text-fg-subtle mb-1">
              <span
                className="inline-flex items-center gap-1 rounded-full bg-info-subtle text-info px-2 py-0.5 font-medium text-[11px]"
                title={scheduledAt ? `Scheduled at ${scheduledAt}` : undefined}
              >
                <span aria-hidden>🕒</span>
                Scheduled wakeup
              </span>
            </div>
            <MessageContent className="rounded-2xl rounded-bl-sm px-4 py-3 bg-info-subtle text-info">
              {text}
            </MessageContent>
          </Message>
        );
      }

      if (isPresentationCommand) {
        return (
          <Message from="system">
            <MessageContent className="rounded-2xl rounded-bl-sm px-4 py-3 bg-info-subtle text-info">
              Visualizing the latest response…
            </MessageContent>
          </Message>
        );
      }

      // Cancelled: render strikethrough + muted so the audit trail is
      // visible without competing with live messages. Pending: dotted
      // border + hourglass label since drainEventQueue hasn't picked it
      // up yet. Live: default ai-elements user bubble (right-aligned,
      // bg-secondary which we've aliased to OMA's bg-surface).
      // Wireless: dropped the border-border-strong outline on both
      // override states — line-through + opacity (cancelled) and the
      // ⏳/Pending label above the bubble (pending) carry the signal
      // without a per-bubble outline competing with the surrounding
      // air.
      const cancelledOverride = "line-through opacity-70";
      const pendingOverride = "opacity-80";
      return (
        <Message from="user">
          {(isPending || isCancelled) && (
            <div className="text-xs text-fg-subtle text-right flex items-center justify-end gap-1">
              {isPending && <span aria-hidden>⏳</span>}
              {isCancelled && <span aria-hidden>✗</span>}
              <span>{isCancelled ? "Retracted" : "Pending…"}</span>
            </div>
          )}
          <MessageContent
            className={isCancelled ? cancelledOverride : isPending ? pendingOverride : undefined}
          >
            {text && <div className="whitespace-pre-wrap">{text}</div>}
            {attachments.length > 0 && (
              <div className={text ? "mt-2" : undefined}>
                <div className="text-xs opacity-70">Attachments ({attachments.length})</div>
                <ul className="mt-1 space-y-1" aria-label="Message attachments">
                  {attachments.map((attachment, index) => (
                    <li key={`${attachment.fileId}-${index}`} className="break-all text-sm">
                      <span aria-hidden="true" className="mr-1">📎</span>
                      {attachment.filename}
                      {attachment.source === "paperless" && <span className="ml-2 text-xs opacity-70">Paperless{attachment.versionId ? ` · v${attachment.versionId}` : ""}</span>}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </MessageContent>
        </Message>
      );
    }

    case "agent.message": {
      const text = agentMessageText(event);
      return (
        <Message from="assistant">
          <MessageContent>
            <Markdown>{text}</Markdown>
          </MessageContent>
        </Message>
      );
    }

    case "agent.presentation": {
      const blocks = Array.isArray(event.blocks) ? event.blocks : [];
      if (blocks.length === 0) return null;
      return (
        <Message from="assistant">
          <MessageContent className="!w-full">
            <PresentationBlocks blocks={blocks as import("@open-managed-agents/api-types").PresentationBlock[]} />
          </MessageContent>
        </Message>
      );
    }

    case "agent.thinking": {
      // Canonical reasoning block — keep it visible after streaming
      // finishes. <Reasoning> defaults closed unless isStreaming; we
      // pass defaultOpen={false} so committed thoughts don't push the
      // active conversation off-screen but stay one click away.
      const text = (event as { text?: string }).text ?? "";
      if (!text) return null;
      return (
        <Reasoning isStreaming={false} defaultOpen={false}>
          <ReasoningTrigger />
          <ReasoningContent>{text}</ReasoningContent>
        </Reasoning>
      );
    }

    case "agent.tool_use":
    case "agent.custom_tool_use":
    case "agent.mcp_tool_use": {
      // All three use-types share the same shape (id + name + input);
      // MCP additionally carries mcp_server_name which we append to
      // the title so operators can tell built-in vs MCP at a glance.
      const mcpServerName =
        event.type === "agent.mcp_tool_use"
          ? (event as { mcp_server_name?: string }).mcp_server_name
          : undefined;
      const baseName = event.name ?? "tool";
      const title = mcpServerName ? `${baseName} (mcp · ${mcpServerName})` : baseName;
      if (baseName === "task" && taskThreadId) {
        const hasResult = Boolean(pairedResult);
        return (
          <div className="rounded-lg border border-border bg-surface px-3 py-2.5 text-sm">
            <div className="flex items-center justify-between gap-3">
              <div>
                <div className="font-medium">Reviewer task {hasResult ? "completed" : "running"}</div>
                <div className="text-xs text-fg-subtle mt-0.5">
                  The full reviewer report is available in its own thread.
                </div>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!hasResult}
                onClick={() => onOpenTaskThread?.(taskThreadId)}
              >
                View reviewer output
              </Button>
            </div>
          </div>
        );
      }
      // Result text — Tool's <ToolOutput> takes the raw value and will
      // either CodeBlock-stringify an object or render a string in a
      // CodeBlock. We pre-stringify content arrays since they're an
      // OMA-specific shape, not a JSON-friendly object.
      const rawContent = pairedResult
        ? (pairedResult as { content?: unknown }).content
        : undefined;
      const output: unknown = rawContent === undefined
        ? undefined
        : typeof rawContent === "string"
          ? rawContent
          : JSON.stringify(rawContent, null, 2);
      // is_error is set by the agent runtime when a tool call failed
      // (bash non-zero exit + stderr surfaced, mcp tool returned an
      // error envelope, _finalizeStaleTurns injected an abort placeholder
      // for DO-eviction recovery, etc.). When present we route the same
      // payload through ToolOutput.errorText so the Tool block renders
      // in destructive styling, and badge to 'output-error' so the
      // header pill shows Failed instead of Completed. Without this,
      // bash returning "Sandbox container failed to start after 10
      // attempts..." looked identical to a successful run.
      const isError = pairedResult
        ? Boolean((pairedResult as { is_error?: boolean }).is_error)
        : false;
      const errorText = isError
        ? (typeof output === "string" ? output : JSON.stringify(output ?? null))
        : undefined;
      const state = pairedResult
        ? (isError ? "output-error" : "output-available")
        : actionRequest?.status === "awaiting"
          ? "approval-requested"
          : actionRequest?.status === "submitted"
            ? "approval-responded"
            : "input-available";
      const executionContext =
        event.execution_context ?? pairedResult?.execution_context;
      return (
        <>
          {presentationRetry && (
            <div className="mb-1 flex items-center gap-1.5 text-xs text-fg-subtle">
              <span aria-hidden>↻</span>
              <span>Retrying response rendering after the previous presentation input was rejected.</span>
            </div>
          )}
          <Tool>
            <ToolHeader type="dynamic-tool" toolName={title} state={state} />
            <ToolContent>
              {executionContext && (
                <div className="mb-3">
                  <SandboxContextChip context={executionContext} compact />
                </div>
              )}
              <ToolInput input={event.input ?? {}} />
              <ToolOutput
                output={isError ? undefined : output}
                errorText={errorText}
              />
            </ToolContent>
          </Tool>
        </>
      );
    }

    case "agent.tool_result":
    case "agent.mcp_tool_result": {
      // Orphan tool_result — caller couldn't pair it with a tool_use
      // (race / out-of-order delivery, or recovery-injected placeholder).
      // Render a degenerate Tool with output-only so the visual is still
      // a "tool" card (matching the rest of the timeline) but the header
      // signals it stands alone.
      const rawContent = (event as { content?: unknown }).content;
      const output: unknown = rawContent === undefined
        ? undefined
        : typeof rawContent === "string"
          ? rawContent
          : JSON.stringify(rawContent, null, 2);
      return (
        <Tool>
          <ToolHeader
            type="dynamic-tool"
            toolName="tool result (unpaired)"
            state="output-available"
          />
          <ToolContent>
            {event.execution_context && (
              <div className="mb-3">
                <SandboxContextChip context={event.execution_context} compact />
              </div>
            )}
            <ToolOutput output={output} errorText={undefined} />
          </ToolContent>
        </Tool>
      );
    }

    case "session.error":
      {
        // `session.error.message` is written by the server-side execution
        // runner and is the reliable fallback when a provider failed before
        // the model span could be persisted.  Prefer the span because it
        // contains HTTP status/body from AI SDK, but expose either directly
        // in the conversation instead of requiring operators to tail logs.
        const structuredError = typeof event.error === "object" && event.error !== null
          ? event.error as { type?: unknown; message?: unknown; retry_status?: unknown }
          : undefined;
        const serverMessage = typeof (event as { message?: unknown }).message === "string"
          ? (event as { message: string }).message
          : typeof structuredError?.message === "string"
            ? structuredError.message
            : undefined;
        const providerMessage = modelErrorCause?.error ?? serverMessage;
        const modelServiceUnavailable = providerMessage
          ? describeModelServiceUnavailable(providerMessage, modelErrorCause?.model)
          : null;
        const rateLimit = providerMessage && !modelServiceUnavailable
          ? describeRateLimit(providerMessage, modelErrorCause?.model)
          : null;
        const errorTitle = modelServiceUnavailable?.title
          ?? rateLimit?.title
          ?? (typeof structuredError?.type === "string"
            ? `Error: ${structuredError.type}`
            : `Error: ${String(event.error)}`);
        return (
          <div className="max-w-2xl bg-danger-subtle rounded-lg px-4 py-2.5 text-sm text-danger">
            <div className="font-medium">
              {errorTitle}
            </div>
            {structuredError && providerMessage && !modelErrorCause && (
              <div className="mt-1 text-[12px] opacity-90 whitespace-pre-wrap break-words">
                {providerMessage}
              </div>
            )}
            {modelServiceUnavailable && (
              <div className="mt-1 text-[12px] opacity-90">{modelServiceUnavailable.detail}</div>
            )}
            {rateLimit && <div className="mt-1 text-[12px] opacity-90">{rateLimit.detail}</div>}
            {typeof structuredError?.retry_status === "string" && (
              <div className="mt-1 text-[12px] opacity-90">
                Retry: {structuredError.retry_status.replace(/_/g, " ")}
              </div>
            )}
            {providerMessage && (!structuredError || modelErrorCause) && (
              <details className="mt-1.5 pt-1.5 text-[12px] opacity-90">
                <summary className="cursor-pointer font-medium">Provider diagnostic</summary>
                <pre className="mt-1 whitespace-pre-wrap break-words font-mono text-[11px]">{providerMessage}</pre>
              </details>
            )}
          </div>
        );
      }

    case "session.warning":
      return (
        <div className="max-w-2xl bg-warning-subtle rounded-lg px-4 py-2.5 text-sm text-warning">
          <div className="font-medium mb-0.5">Warning ({String(event.source ?? "")})</div>
          <div>{String(event.message ?? "")}</div>
        </div>
      );

    default:
      return null;
  }
}

function ConversationEventTimestamp({
  event,
  pairedResult,
  sessionId,
  feedbackActions,
  outputCount,
  onOpenOutputs,
}: {
  event: Event;
  pairedResult?: Event;
  sessionId: string;
  feedbackActions?: React.ReactNode;
  outputCount?: number;
  onOpenOutputs?: () => void;
}) {
  if (!isTimestampedConversationEvent(event)) return null;
  const start = formatConversationTimestamp(event.ts);
  if (!start) return null;
  const end = pairedResult ? formatConversationTimestamp(pairedResult.ts) : null;
  const display = end && end.time !== start.time ? `${start.time} - ${end.time}` : start.time;
  const isUser = event.type === "user.message";
  const responseText = event.type === "agent.message"
    ? agentMessageText(event)
    : event.type === "agent.presentation" ? agentPresentationText(event) : "";
  return (
    <div
      className={`mt-1 flex items-center gap-1 text-[11px] text-fg-subtle ${isUser ? "justify-end" : "justify-start"}`}
      title={end && end.title !== start.title ? `${start.title} - ${end.title}` : start.title}
    >
      {(event.type === "agent.message" || event.type === "agent.presentation") && responseText && (
        <ResponseActions responseText={responseText} sessionId={sessionId} eventSeq={(event as { seq?: number }).seq} canBranch={isBranchableResponse(event)} />
      )}
      {feedbackActions}
      {!!outputCount && <Button type="button" variant="ghost" size="icon-sm" className="h-5 w-auto gap-1 px-1"
        title="Open session outputs for this response" aria-label={`Open session outputs (${outputCount})`} onClick={onOpenOutputs}>
        <FilesIcon className="size-3" />{outputCount}
      </Button>}
      {display}
    </div>
  );
}

function ResponseActions({ responseText, sessionId, eventSeq, canBranch = false }: { responseText: string; sessionId: string; eventSeq?: number; canBranch?: boolean }) {
  const [shareChannel, setShareChannel] = useState<"email" | "teams" | "slack" | null>(null);
  const [branching, setBranching] = useState(false);
  const [branchPickerOpen, setBranchPickerOpen] = useState(false);
  const [branchOutputs, setBranchOutputs] = useState<Array<{ id: string; filename: string; responseSeq: number }>>([]);
  const [selectedBranchArtifacts, setSelectedBranchArtifacts] = useState<string[]>([]);
  const [loadingBranchOutputs, setLoadingBranchOutputs] = useState(false);
  const { api } = useApi();
  const navigate = useNavigate();
  const openBranchPicker = async () => {
    if (branchPickerOpen || loadingBranchOutputs) return;
    setLoadingBranchOutputs(true);
    try {
      const result = await api<{ artifacts?: Array<{ id: string; filename: string }>; deliveries?: Array<{ artifact_id?: string; response_seq: number }> }>(`/v1/sessions/${sessionId}/outputs`);
      const byId = new Map((result.artifacts ?? []).map((artifact) => [artifact.id, artifact]));
      const outputs = (result.deliveries ?? []).flatMap((delivery) => {
        const artifact = delivery.artifact_id ? byId.get(delivery.artifact_id) : undefined;
        return artifact ? [{ id: artifact.id, filename: artifact.filename, responseSeq: delivery.response_seq }] : [];
      });
      setBranchOutputs(outputs);
      setSelectedBranchArtifacts([]);
      setBranchPickerOpen(true);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not load Session outputs");
    } finally {
      setLoadingBranchOutputs(false);
    }
  };
  const createBranch = async () => {
    if (eventSeq === undefined || branching || !branchPickerOpen) return;
    setBranching(true);
    try {
      const branch = await api<{ id: string }>(`/v1/sessions/${sessionId}/branches`, {
        method: "POST", body: JSON.stringify({ response_seq: eventSeq, ...(selectedBranchArtifacts.length ? { artifact_ids: selectedBranchArtifacts } : {}) }),
      });
      toast.success("Session Branch created");
      navigate(`/sessions/${branch.id}`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not create Session Branch");
    } finally {
      setBranching(false);
    }
  };
  const copyResponse = async () => {
    try {
      await copyResponseText(responseText);
      toast.success("Response copied");
    } catch {
      toast.error("Unable to copy response");
    }
  };

  return (
    <div className="flex items-center gap-0.5" aria-label="Response actions">
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        className="size-5 text-fg-subtle hover:text-fg"
        onClick={() => void copyResponse()}
        aria-label="Copy response"
        title="Copy response"
      >
        <CopyIcon className="size-3" />
      </Button>
      {canBranch && eventSeq !== undefined && <Popover open={branchPickerOpen} onOpenChange={setBranchPickerOpen}>
        <PopoverAnchor asChild>
          <Button type="button" variant="ghost" size="icon-sm" className="size-5 text-fg-subtle hover:text-fg"
            aria-label="Branch from this response" title="Branch from this response" disabled={branching || loadingBranchOutputs} onClick={() => void openBranchPicker()}>
            <GitBranchIcon className="size-3" />
          </Button>
        </PopoverAnchor>
        <PopoverContent role="dialog" aria-label="Create Session Branch" align="start" side="bottom" collisionPadding={8} className="w-[min(42rem,calc(100vw-2rem))] max-w-[calc(100vw-2rem)] border border-border bg-background p-5">
        <label className="block text-xs font-medium" htmlFor={`branch-output-${sessionId}-${eventSeq}`}>Starting outputs (select up to 10)</label>
        <select id={`branch-output-${sessionId}-${eventSeq}`} aria-label="Starting output" className="mt-2 h-64 w-full rounded border border-border bg-background p-2 text-sm" multiple
          value={selectedBranchArtifacts} onChange={(event) => {
            const selected = Array.from(event.target.selectedOptions, (option) => option.value);
            if (selected.length > 10) { toast.error("Select no more than 10 inputs"); return; }
            setSelectedBranchArtifacts(selected);
          }}>
          {branchOutputs.map((artifact) => <option key={artifact.id} value={artifact.id}>
            Response #{artifact.responseSeq}: {artifact.filename}{artifact.responseSeq === eventSeq ? " (selected response)" : ""}
          </option>)}
        </select>
        <p className="mt-2 break-all text-xs text-fg-subtle">Baseline: {selectedBranchArtifacts.length ? selectedBranchArtifacts.map((id) => {
          return branchOutputs.find((artifact) => artifact.id === id)?.filename ?? id;
        }).join(", ") : "Empty workspace"}</p>
        <div className="mt-3 flex justify-end gap-2">
          <Button type="button" variant="ghost" size="sm" disabled={branching} onClick={() => setBranchPickerOpen(false)}>Cancel</Button>
          <Button type="button" size="sm" disabled={branching} onClick={() => void createBranch()}>{branching ? "Creating…" : "Create Session Branch"}</Button>
        </div>
        </PopoverContent>
      </Popover>}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="size-5 text-fg-subtle hover:text-fg"
            aria-label="Share response"
            title="Share response"
          >
            <Share2Icon className="size-3" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-44">
          <DropdownMenuItem onSelect={() => setShareChannel("email")}>
            <MailIcon className="size-4" />
            Share by Email
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setShareChannel("teams")}>
            <MessageCircleIcon className="size-4" />
            Share by Teams
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setShareChannel("slack")}>
            <SlackIcon className="size-4" />
            Share by Slack
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {shareChannel && eventSeq !== undefined && (
        <ResponseShareModal sessionId={sessionId} eventSeq={eventSeq} channel={shareChannel} onClose={() => setShareChannel(null)} />
      )}
    </div>
  );
}

function UseOutputForNextTurnButton({ sessionId, artifact, status, sandboxLive }: {
  sessionId: string;
  artifact: CollectedArtifact;
  status: string;
  sandboxLive: boolean;
}) {
  const { api } = useApi();
  const [saving, setSaving] = useState(false);
  const available = status === "idle" && !sandboxLive;
  const useForNextTurn = async () => {
    if (!available || saving) return;
    setSaving(true);
    try {
      await api(`/v1/sessions/${sessionId}/iteration-baseline`, {
        method: "PUT", body: JSON.stringify({ artifact_id: artifact.id }),
      });
      toast.success(`${artifact.filename} selected for the next turn. It will start in a clean sandbox; Session history is unchanged.`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not select this output for the next turn");
    } finally {
      setSaving(false);
    }
  };
  return <button type="button" className="shrink-0 whitespace-nowrap text-info hover:underline disabled:cursor-not-allowed disabled:text-fg-subtle"
    disabled={!available || saving} onClick={() => void useForNextTurn()}
    title={!available ? status !== "idle" ? "Wait for the Session turn to finish" : "Wait for the Session sandbox to be destroyed" : "Start the next turn from this output in a clean sandbox"}>
    {saving ? "Selecting…" : "Use for next turn"}
  </button>;
}

type NotificationSmtp = { id: string; name: string; from_address: string };
type NotificationEndpoint = { id: string; name: string; channel: "slack" | "teams" };

function ResponseShareModal({ sessionId, eventSeq, channel, onClose }: { sessionId: string; eventSeq: number; channel: "email" | "teams" | "slack"; onClose: () => void }) {
  const { api } = useApi();
  const smtpQuery = useApiQuery<{ data: NotificationSmtp[] }>(channel === "email" ? "/v1/notification-settings/smtp" : null);
  const endpointsQuery = useApiQuery<{ data: NotificationEndpoint[] }>(channel !== "email" ? "/v1/notification-settings/endpoints" : null);
  const [smtpConfigId, setSmtpConfigId] = useState("");
  const [recipients, setRecipients] = useState("");
  const [includePdf, setIncludePdf] = useState(false);
  const [endpointId, setEndpointId] = useState("");
  const [sharing, setSharing] = useState(false);
  const endpoints = (endpointsQuery.data?.data ?? []).filter((endpoint) => endpoint.channel === channel);
  const send = async () => {
    try {
      setSharing(true);
      await api(`/v1/sessions/${sessionId}/events/${eventSeq}/share`, { method: "POST", body: JSON.stringify({ channel, smtp_config_id: smtpConfigId || undefined, email_recipients: recipients.split(",").map((value) => value.trim()).filter(Boolean), endpoint_id: endpointId || undefined, include_pdf: includePdf }) });
      toast.success(`Response shared by ${channel === "email" ? "Email" : channel === "teams" ? "Teams" : "Slack"}.`);
      onClose();
    } catch (error) { toast.error(error instanceof Error ? error.message : "Could not share response."); }
    finally { setSharing(false); }
  };
  const ready = channel === "email" ? Boolean(smtpConfigId && recipients.trim()) : Boolean(endpointId);
  const label = channel === "email" ? "Email" : channel === "teams" ? "Teams" : "Slack";
  return <Modal open onClose={() => !sharing && onClose()} title={`Share response by ${label}`} subtitle="Uses the workspace notification settings. The response is read from this Session and sent securely." footer={<><Button variant="ghost" disabled={sharing} onClick={onClose}>Cancel</Button><Button disabled={!ready || sharing} onClick={() => void send()}>{sharing ? "Sharing…" : "Share response"}</Button></>}>
    {channel === "email" ? <div className="space-y-3"><label className="block text-sm text-fg-muted">Email transport<select aria-label="Email transport" className="input mt-1" value={smtpConfigId} onChange={(event) => setSmtpConfigId(event.target.value)}><option value="">Choose transport</option>{(smtpQuery.data?.data ?? []).map((smtp) => <option key={smtp.id} value={smtp.id}>{smtp.name} · {smtp.from_address}</option>)}</select></label><label className="block text-sm text-fg-muted">Recipients<input aria-label="Recipients" className="input mt-1" value={recipients} onChange={(event) => setRecipients(event.target.value)} placeholder="name@example.com, team@example.com" /></label><label className="flex items-center gap-2 text-sm text-fg-muted"><input type="checkbox" checked={includePdf} onChange={(event) => setIncludePdf(event.target.checked)} />Attach response as PDF</label></div> : <label className="block text-sm text-fg-muted">{label} destination<select aria-label={`${label} destination`} className="input mt-1" value={endpointId} onChange={(event) => setEndpointId(event.target.value)}><option value="">Choose destination</option>{endpoints.map((endpoint) => <option key={endpoint.id} value={endpoint.id}>{endpoint.name}</option>)}</select>{!endpointsQuery.isLoading && endpoints.length === 0 && <span className="mt-1 block text-xs text-fg-subtle">No {label} endpoint is configured in Notification settings.</span>}</label>}
  </Modal>;
}

function agentMessageText(event: Event): string {
  return (Array.isArray(event.content) ? event.content : [])
    .map((block) => block.text)
    .join("");
}

function agentPresentationText(event: Event): string {
  const blocks = (event as { blocks?: Array<{ type?: string; markdown?: string; fallback_markdown?: string }> }).blocks;
  if (!Array.isArray(blocks)) return "";
  return blocks.map((block) => block.type === "markdown" ? block.markdown : block.fallback_markdown)
    .filter((text): text is string => typeof text === "string" && text.trim().length > 0)
    .join("\n\n");
}

export async function copyResponseText(value: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(value);
  } catch {
    // Clipboard access is restricted in some HTTP/on-prem deployments.
    // Preserve copy support with the browser's legacy selection fallback.
    const textarea = document.createElement("textarea");
    textarea.value = value;
    textarea.setAttribute("readonly", "");
    textarea.style.position = "fixed";
    textarea.style.opacity = "0";
    document.body.append(textarea);
    textarea.select();
    const copied = document.execCommand("copy");
    textarea.remove();
    if (!copied) throw new Error("Clipboard access was denied");
  }
}

function isTimestampedConversationEvent(event: Event): boolean {
  return event.type === "user.message"
    || event.type === "agent.message"
    || event.type === "agent.presentation"
    || event.type === "agent.thinking"
    || event.type === "agent.tool_use"
    || event.type === "agent.custom_tool_use"
    || event.type === "agent.mcp_tool_use"
    || event.type === "agent.tool_result"
    || event.type === "agent.mcp_tool_result"
    || event.type === "session.error"
    || event.type === "session.warning";
}

function describeRateLimit(
  message: string,
  model?: string,
): { title: string; detail: string } | null {
  if (!/(?:\b429\b|rate[ _-]?limit|too_many_requests|throttling_error)/i.test(message)) {
    return null;
  }
  return {
    title: "Model rate limit reached (HTTP 429)",
    detail: model
      ? `${model} is temporarily throttled by its provider. Retry after capacity resets or select another model/deployment.`
      : "The selected model is temporarily throttled by its provider. Retry after capacity resets or select another model/deployment.",
  };
}

export function describeModelServiceUnavailable(
  message: string,
  model?: string,
): { title: string; detail: string } | null {
  const azure503 = /azure upstream http 503|x-ms-oai-capi-original-status-code[^0-9]*503/i.test(message);
  if (!azure503) return null;
  const selectedModel = model ?? "The selected model";
  return {
    title: model ? `Model service temporarily unavailable: ${model}` : "Model service temporarily unavailable",
    detail: `${selectedModel} is temporarily unavailable from its provider (Azure upstream HTTP 503). Please retry shortly or select another model/deployment.`,
  };
}

export function normalizeSessionTitle(title: unknown): string | null {
  return typeof title === "string" && title.trim() ? title.trim() : null;
}

function formatConversationTimestamp(value: unknown): { time: string; title: string } | null {
  const date = typeof value === "number"
    ? new Date(value)
    : typeof value === "string"
      ? new Date(value)
      : null;
  if (!date || Number.isNaN(date.getTime())) return null;
  return {
    time: new Intl.DateTimeFormat(undefined, {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    }).format(date),
    title: date.toLocaleString(),
  };
}
