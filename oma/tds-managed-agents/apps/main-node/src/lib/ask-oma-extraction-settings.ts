import type { EnvironmentRow, EnvironmentService } from "@open-managed-agents/environments-store";
import type { KvStore } from "@open-managed-agents/kv-store";
import type { ModelCardRow, ModelCardService } from "@open-managed-agents/model-cards-store";

export class AskOmaConfigurationError extends Error {
  readonly code = "ask_oma_configuration_required";
  readonly status = 409;

  constructor(readonly missing: string[]) {
    super(`Ask OMA isn't ready for this workspace. A workspace admin must configure the following in Workspace Settings → Ask OMA before Ask OMA can be used: ${missing.join("; ")}.`);
    this.name = "AskOmaConfigurationError";
  }
}

function isReadyIsolated(environment: EnvironmentRow | null): environment is EnvironmentRow {
  return environment?.status === "ready" && !environment.archived_at &&
    environment.config.kind !== "built_in" &&
    ["isolated_sandbox", "self_hosted", "cloud"].includes(environment.config.type);
}

export function createAskOmaExtractionSettings(deps: {
  kv: KvStore;
  environments: EnvironmentService;
  modelCards: ModelCardService;
  legacyEnvironmentId?: string;
  runtimeStatus: (tenantId: string, environmentId: string) =>
    Promise<"requires_external_execution" | "worker_unavailable" | null>;
}) {
  const key = (tenantId: string) => `t:${tenantId}:ask-oma:document-environment`;
  const modelCardKey = (tenantId: string) => `t:${tenantId}:ask-oma:model-card`;
  const getEnvironment = async (tenantId: string, environmentId: string | null | undefined) =>
    environmentId ? deps.environments.get({ tenantId, environmentId }) : null;
  const getModelCard = async (tenantId: string, cardId: string | null | undefined) =>
    cardId ? deps.modelCards.get({ tenantId, cardId }) : null;

  async function resolveModelCard(tenantId: string) {
    const cardId = await deps.kv.get(modelCardKey(tenantId));
    if (!cardId) return { cardId: null, card: null, apiKey: null };
    const card = await getModelCard(tenantId, cardId);
    const apiKey = card && !card.archived_at
      ? await deps.modelCards.getApiKey({ tenantId, cardId })
      : null;
    return { cardId, card: card && !card.archived_at ? card : null, apiKey };
  }

  async function resolve(tenantId: string) {
    const saved = await deps.kv.get(key(tenantId));
    // An empty stored value is an explicit opt-out of the deployment default.
    const candidate = await getEnvironment(tenantId, saved ?? deps.legacyEnvironmentId);
    const eligible = isReadyIsolated(candidate) ? candidate : null;
    const runtimeIssue = eligible ? await deps.runtimeStatus(tenantId, eligible.id) : null;
    return {
      environment: runtimeIssue ? null : eligible,
      environmentId: saved === null ? eligible?.id ?? null : saved || null,
      source: saved !== null ? "workspace" as const : eligible ? "legacy" as const : null,
      runtimeIssue,
    };
  }

  return {
    async get(tenantId: string) {
      const [selection, modelSelection, environments, cards] = await Promise.all([
        resolve(tenantId),
        resolveModelCard(tenantId),
        deps.environments.list({ tenantId, includeArchived: false }),
        deps.modelCards.list({ tenantId }),
      ]);
      const availableCards = await Promise.all(cards.filter((card) => !card.archived_at).map(async (card) => ({
        card,
        apiKey: await deps.modelCards.getApiKey({ tenantId, cardId: card.id }),
      })));
      return {
        environment_id: selection.environmentId,
        status: !selection.environmentId ? "unconfigured" as const : selection.environment ? "ready" as const : "unavailable" as const,
        source: selection.source,
        runtime_issue: selection.runtimeIssue,
        environments: environments.filter(isReadyIsolated).map(({ id, name }) => ({ id, name })),
        model_card_id: modelSelection.cardId,
        model_card_status: modelSelection.cardId ? modelSelection.card && modelSelection.apiKey ? "ready" as const : "unavailable" as const : "unconfigured" as const,
        model_cards: availableCards.filter(({ apiKey }) => !!apiKey).map(({ card }) => ({
          id: card.id,
          model_id: card.model_id,
          provider: card.provider,
          supports_decisions: card.supports_decisions,
          is_default: card.is_default,
        })),
      };
    },
    async resolveEnvironment(tenantId: string) {
      return (await resolve(tenantId)).environment;
    },
    async resolveModelCard(tenantId: string): Promise<{ cardId: string | null; card: ModelCardRow | null; apiKey: string | null }> {
      return resolveModelCard(tenantId);
    },
    async update(tenantId: string, patch: { environmentId?: string | null; modelCardId?: string | null }) {
      if (patch.environmentId !== undefined && patch.environmentId !== null &&
        !isReadyIsolated(await getEnvironment(tenantId, patch.environmentId))) return "invalid_environment" as const;
      if (patch.modelCardId !== undefined && patch.modelCardId !== null) {
        const card = await getModelCard(tenantId, patch.modelCardId);
        if (!card || card.archived_at || !await deps.modelCards.getApiKey({ tenantId, cardId: patch.modelCardId })) return "invalid_model_card" as const;
      }
      if (patch.environmentId !== undefined) await deps.kv.put(key(tenantId), patch.environmentId ?? "");
      if (patch.modelCardId !== undefined) {
        if (patch.modelCardId === null) await deps.kv.delete(modelCardKey(tenantId));
        else await deps.kv.put(modelCardKey(tenantId), patch.modelCardId);
      }
      return "updated" as const;
    },
  };
}

export const ASK_OMA_EXTRACTION_ENVIRONMENT_REQUIRED =
  "Ask OMA requires a ready isolated Environment with a connected sandbox worker. Ask a workspace admin to check Workspace Settings → Ask OMA.";
