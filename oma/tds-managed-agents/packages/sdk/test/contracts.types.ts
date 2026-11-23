// Compile-only consumer coverage of the public package exports.
import { OpenMA, type AgentDetail, type SessionSummary, type AgentPackageInput } from "../src/index.js";
import type { WorkspaceSessionExample, WorkspaceSessionExamples } from "../src/index.js";
import type { HarnessManifest, HarnessRegistryResponse } from "../src/index.js";
import type { PublishSessionArtifactInput, SessionArtifactPublication } from "../src/index.js";
import type {
  HarnessManifest as CanonicalHarnessManifest,
  HarnessRegistryResponse as CanonicalHarnessRegistryResponse,
} from "../../shared/src/harness-registry.js";

// The standalone SDK carries portable DTOs; canonical type drift must fail CI.
type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;
type Assert<T extends true> = T;
type HarnessManifestContract = Assert<Equal<HarnessManifest, CanonicalHarnessManifest>>;
type HarnessRegistryContract = Assert<Equal<HarnessRegistryResponse, CanonicalHarnessRegistryResponse>>;
// @ts-expect-error Even an added optional canonical field must be detected.
type DetectOptionalDrift = Assert<Equal<HarnessManifest, CanonicalHarnessManifest & { new_capability?: boolean }>>;

declare const oma: OpenMA;
declare const agent: AgentDetail;
declare const session: SessionSummary;

void oma.agents.create({ name: "Remote", model: { id: "model", speed: "fast" }, skills: [{ skill_id: "skill", type: "custom", version: "1" }], _oma: { harness: "default", aux_model: "aux" } });
void oma.agents.create({ name: "Local", _oma: { harness: "acp-proxy", runtime_binding: { runtime_id: "runtime", acp_agent_id: "codex" } } });
void oma.agents.update(agent.id, { version: agent.version, skills: null, system: null, _oma: { aux_model: null } });
void oma.agents.list({ archived: false, status: "active", page: "cursor", model: "model" });
void oma.agents.mcpRequirements(agent.id, { version: 1, vault_ids: ["first", "second"] });
const harness: string | undefined = agent._oma?.harness;
const title: string | null = session.title;
const boundVersion: string | undefined = session.agent.skills[0]?.version;
void [harness, title, boundVersion];
// @ts-expect-error REST requires structured Skill bindings.
void oma.agents.create({ name: "Invalid", model: "model", skills: ["skill"] });
// @ts-expect-error A remote Agent needs a model, or an explicit runtime binding.
void oma.agents.create({ name: "Invalid" });
// @ts-expect-error Agent configuration extensions are returned under _oma.
void agent.harness;

void oma.sessions.create({ agent: { id: agent.id, version: 1 } }, { idempotencyKey: "once" });
void oma.sessions.sendEvents(session.id, [{ type: "user.tool_confirmation", tool_use_id: "tool", result: "allow" }]);
// @ts-expect-error Clients cannot submit an Agent event.
void oma.sessions.sendEvents(session.id, [{ type: "agent.message", content: [] }]);
void oma.sessions.threads.tail(session.id, "thread", { after_seq: 2, include: ["chunks"], replay: false });
void oma.sessions.outputs.list(session.id);
void oma.sessions.outputs.download(session.id, "report.txt");
const publicationInput: PublishSessionArtifactInput = {
  artifact_id: "artifact", connection_id: "paperless", mode: "create",
  title: "Report", tags: [1], document_type: 2, custom_fields: { "3": "Reviewed" }, retry: true,
};
const publicationResult: Promise<SessionArtifactPublication> = oma.sessions.outputs.publish(session.id, publicationInput);
const reconciledPublication: Promise<SessionArtifactPublication> = oma.sessions.outputs.retrievePublication(session.id, "publication");
type PublicationReturnContract = Assert<Equal<Awaited<typeof publicationResult>, SessionArtifactPublication>>;
// @ts-expect-error Publication supports create only; version uploads are rejected.
void oma.sessions.outputs.publish(session.id, { ...publicationInput, mode: "version" });
void [publicationResult, reconciledPublication];
void oma.sessions.trajectory(session.id);
const sessionExamples: Promise<{ data: WorkspaceSessionExamples; data_refreshed_at: string }> = oma.analytics.sessionExamples("30d");
const exampleSource: string | undefined = ({} as WorkspaceSessionExample).source_session_url;
void [sessionExamples, exampleSource];

const manifest: AgentPackageInput = { name: "p", display_name: "Package", visibility: "workspace", agents: [{ key: "main", name: "Main", system: "Assist", model: "m" }] };
void oma.agentPackages.create(manifest);
void oma.agentPackages.startTest("p", { environment_id: "env", prompt: "Test" }, { idempotencyKey: "test" });
void oma.evals.create({ agent_id: agent.id, environment_id: "env", tasks: [{ id: "task", messages: ["Hello"] }] });
void oma.evals.list({ status: "pending" });
// @ts-expect-error The REST list filter does not accept the detail-only review status.
void oma.evals.list({ status: "awaiting_evaluation_review" });

async function files() {
  const file = await oma.files.retrieve("file");
  const mediaType: string = file.media_type;
  // @ts-expect-error The wire field is media_type.
  void file.mime_type;
  const bytes: Response = await oma.files.content(file.id);
  return { mediaType, bytes };
}
void files;
void oma.skills.createFromFiles({ visibility: "workspace", files: [{ filename: "SKILL.md", content: "# Skill" }] });
void oma.vaults.create({ name: "Vault", visibility: "private" });
void oma.harnesses.list();
void oma.mcp.probe({ url: "https://example.test/mcp" });
void oma.mcpRegistry.register({ name: "MCP", type: "http", url: "https://example.test/mcp" });
void oma.access.self();
void oma.models.list({ provider: "oai", api_key: "explicit-caller-key" });
