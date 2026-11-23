# @openma/sdk

### Resource visibility

Agent and memory-store creation accept optional `visibility: "private" | "workspace"`.
Omitting it preserves the server default. Sessions default to private and accept only
`visibility: "private"`; workspace sessions are unsupported in this phase.

```ts
await oma.agents.create({ name: "Helper", model: "my-model", system: "Help the user.", visibility: "workspace" });
await oma.memoryStores.create({ name: "Notes", visibility: "private" });
await oma.files.create({ file: new Blob(["Notes"]), filename: "notes.txt", visibility: "private" });
const skill = await oma.skills.create({ file: skillZip, filename: "skill.zip", display_title: "My skill", visibility: "workspace" });
await oma.skills.updateTags(skill.id, ["Engineering", "Analysis"]);
```

`files.create` and `skills.create` send multipart uploads; `skillZip` is a Blob or File
containing a ZIP archive with `SKILL.md`. A File's name is retained when `filename`
is omitted. Explicit `filename` is recommended for plain Blobs.

Public GitHub Skills can be previewed before an explicitly confirmed install. Select
a candidate path when a repository contains multiple Skills, then use the returned
commit and checksum so installation verifies the same reviewed files:

```ts
const preview = await oma.skills.previewGithub({ source: "cathrynlavery/diagram-design" });
// If needed, call previewGithub again with { source, path } to select a candidate.
if (preview.path !== undefined && preview.governance?.status === "available") {
  // Present the findings and obtain the user's confirmation before this call.
  await oma.skills.installGithub({ source: "cathrynlavery/diagram-design", path: preview.path, commit: preview.commit, checksum: preview.governance.checksum, visibility: "workspace" });
}
```

Use `createVersionFromGithub(skillId, { source, path, commit, checksum })` to
publish a reviewed update as a new Skill version. Existing Agent and Session
snapshots do not adopt it automatically.

> ## OMA SDK positioning
>
> `@openma/sdk` is the official SDK for the Open Managed Agents platform.
> OMA shares concepts and selected wire conventions with Anthropic Managed
> Agents, but it is an independent SDK and also exposes OMA-native runtime and
> platform capabilities. Anthropic's SDK may be used for compatible endpoints,
> but it is not a replacement for this SDK when building a complex OMA client:
>
> ```bash
> npm i @openma/sdk
> ```
>
> ```ts
> import { OpenMA } from "@openma/sdk";
>
> const client = new OpenMA({ apiKey: process.env.OMA_API_KEY! });
>
> const env = await client.environments.create({
>   name: "my-env",
>   config: {
>     type: "cloud",
>     networking: { type: "unrestricted" },
>     packages: { type: "packages" },
>   },
> });
> ```
>
> The SDK is independently versioned for OMA. Shared runtime concepts use
> familiar Managed Agents terminology where useful, while OMA-native resources
> have their own typed interface.
>

---

Official TypeScript SDK for the [openma](https://openma.dev) managed agents platform — typed REST + SSE streaming, runs anywhere `fetch` exists (Node ≥ 20, Bun, Deno, browsers, Cloudflare Workers).

## Install

```bash
npm i @openma/sdk
# or
pnpm add @openma/sdk
# or
bun add @openma/sdk
```

## Quick start

```ts
import { OpenMA } from "@openma/sdk";

const oma = new OpenMA({ apiKey: process.env.OMA_API_KEY! });

// Streaming chat — async iterator over typed events.
for await (const ev of oma.sessions.chat(sessionId, "Hello")) {
  if (ev.type === "agent.message_chunk") process.stdout.write(ev.delta);
}
```

## Why streaming is first-class

Three kinds of stream — text, thinking, tool input — flow over the same SSE channel. Each carries a correlation id (`message_id`, `thinking_id`, `tool_use_id`) that matches the eventually-committed canonical event. The discriminated-union narrowing handles the rest:

```ts
for await (const ev of oma.sessions.chat(sessionId, "Use bash to print uptime")) {
  switch (ev.type) {
    case "agent.message_chunk":
      // Live text delta — incremental render.
      process.stdout.write(ev.delta);
      break;
    case "agent.message":
      // Canonical message — same message_id as the chunks above. Drop
      // your in-flight buffer; this content is the source of truth.
      break;
    case "agent.thinking_chunk":
      // Live extended-thinking delta.
      process.stderr.write(`💭 ${ev.delta}`);
      break;
    case "agent.tool_use":
      // Tool call committed — `id` matches any prior tool_use_input_chunk events.
      console.log(`→ ${ev.name}`, ev.input);
      break;
    case "agent.tool_result":
      console.log(`← ${ev.content}`);
      break;
    case "session.warning":
      // The recovery scan reconciled an interrupted stream after a
      // runtime restart — surface to the user as "stream dropped".
      console.warn(`⚠ ${ev.source}: ${ev.message}`);
      break;
    case "session.status_idle":
      return; // turn done; the server closes the stream too
  }
}
```

## High-level chatComplete

When you don't need token-by-token rendering, `chatComplete` accumulates the stream into a structured summary:

```ts
const reply = await oma.sessions.chatComplete(sessionId, "Hello", {
  onText: (delta) => process.stdout.write(delta), // optional incremental hook
});

console.log(reply.text);           // assembled assistant text
console.log(reply.thinking);       // string[] — one per reasoning block
console.log(reply.toolCalls);      // {id, name, input}[] for every tool call
console.log(reply.toolResults);    // results paired by tool_use_id
```

## Long-lived tail

For monitoring / dashboards / agent-to-agent observability:

```ts
// Replays history on connect, then streams every future event.
// Never closes; pass an AbortSignal or break out of the loop to stop.
for await (const ev of oma.sessions.tail(sessionId, { signal: ac.signal })) {
  console.log(ev.type, ev);
}
```

## Resources covered

| Resource | Methods |
|---|---|
| `oma.agents` | CRUD, archive, historical versions, filters and MCP requirements |
| `oma.sessions` | CRUD, events, chat, root/thread tails, resources, sharing, per-response feedback, pending queue, trajectory and outputs |
| `oma.askOmaBuilder` | Start, read and continue private Builder conversations, and preview a draft from a Workspace Agent version |
| `oma.askOma` | Route a request to Workspace resource discovery or answer an OMA platform question |
| `oma.agentPackages` | Draft CRUD, immutable revision retrieval, validate, publish and restricted test |
| `oma.evals` | Launch context/launch, task-based create, list/detail, batch report, terminate, review, scan, rescore, cleanup and delete |
| `oma.files`, `oma.skills`, `oma.vaults` | File upload/download, governed Skill versions and Vault/credential management |
| `oma.harnesses`, `oma.mcp`, `oma.mcpRegistry` | Harness discovery, MCP probe/credential matching and workspace registry |
| `oma.access`, `oma.models` | Own effective access and explicit provider-key model discovery |
| `oma.environments`, `oma.memoryStores`, `oma.dreams` | Environment and persistent memory lifecycles |
| `oma.apps`, `oma.webhookSubscriptions`, `oma.analytics` | Application integration, webhook delivery and usage |

Ask OMA routes a prompt to the appropriate capability. Requirement documents
attached in Explore go directly to workspace resource discovery. For text-only
requests, an ambiguous classification asks the caller to clarify:

```ts
const route = await oma.askOma.route({ question: "How do I create a Vault?" });
if (route.status === "routed" && route.destination === "oma_knowledge") {
  const answer = await oma.askOma.read({ question: "How do I create a Vault?", intent: "explain" });
  if (answer.status === "completed") console.log(answer.answer);
}
```

Detailed Workspace resource adoption is available to Workspace admins and owners:

```ts
const report = await oma.analytics.resourceUsage("30d");
console.log(report.data.sample_size, report.data.agents);
```

The window may be `"7d"`, `"30d"` (the default), `"90d"`, or `"all"`.
Agent and Environment counts are associated Sessions in that window. MCP and
Custom Tool counts come from observed invocation events. Custom Skill counts
are Sessions where the Skill is bound; OMA cannot confirm that the model
followed its instructions. These are adoption counts, not quality or success
scores.

Workspace members can retrieve 30-day Session counts for Agents they can use.
Counts include only Sessions they can read:

```ts
const agentUsage = await oma.analytics.agentUsage();
console.log(agentUsage.data.agents);
```

This response contains Agent IDs and aggregate counts only, and excludes
platform-internal Agents.

Workspace members can also browse anonymized Session patterns:

```ts
const examples = await oma.analytics.sessionExamples("30d");
console.log(examples.data.examples);
```

Examples are grouped from up to 300 recent non-synthetic Sessions; the response
returns up to 12 common patterns. Task category is inferred from configured or
observed tool labels. Examples include resource counts, Environment category,
observed response type, and lifecycle signals;
they omit conversation text, configured resource names, tool inputs, and user
identity. A source Session URL is returned only when the current principal can
read its detail. Lifecycle signals such as reaching idle do not establish task
success.
| `oma.modelCards`, `oma.apiKeys`, `oma.evaluationPlans` | Configuration and versioned Evaluation Plans |
| `oma.agentSchedules`, `oma.workflowRuns`, `oma.notificationSettings` | Scheduling, Workflow operations and notifications |

Workspace entitlements and REST authorization still apply. SDK methods do not
grant permissions: for example, API-key management requires a human administrator.
Worker protocols, organization/runtime administration and browser OAuth callbacks
are outside this developer-lifecycle surface. Builder MCP has its own tool and
identity policy; adding an SDK method does not expose a new MCP tool.

## Business Builder conversations

`oma.askOmaBuilder.startConversation({ message, file_ids?, agent_context?, session_evidence? })` starts a private
conversation under the current principal and optionally uses a Workspace
requirements file. `continueConversation(id, { message, file_ids?, agent_context?, session_evidence? })` refines
the requirements. `retrieveConversation(id)` returns the transcript and
summary, filtering recommendations against current Agent access and archive
state. A different Workspace or principal cannot retrieve the conversation.

When editing an existing Agent, `agent_context` carries the current draft. You
can attach up to five recent examples with `session_evidence`; each entry names
one primary Agent reply and can opt into its Artifacts, execution excerpts, or
feedback. The Node host rechecks Session access, verifies that each Session
belongs to the edited Agent, and resolves the evidence before adding it to the
Builder turn. Historical examples are context, not an Agent capability score.

Each item in `summary.agent_recommendations` names a concrete Agent version,
its task fit, gaps, prerequisites and conditions to confirm. After the user
reviews the version and selects runtime resources, use the ordinary Sessions
API with `agent: { id: recommendation.agent_id, version: recommendation.version }`
and `require_active_agent: true`. The server returns HTTP 409 with error type
`agent_archived` if the Agent was archived. The option defaults to false.
An empty recommendation list still includes the editable requirement summary.

Use `oma.askOmaBuilder.previewAgentDraft(agentId, version)` to review a concrete
version before starting an independent draft. The request checks source read
access and permission to create an Agent. The preview returns editable text
and the types of dependencies to configure. HTTP 400 indicates an invalid
version, HTTP 403 indicates a missing creation permission, and HTTP 404 covers
an unavailable version, archived source, or missing source access. Fetch the
preview again at adoption to check current availability.

Edit the preview's `draft`, choose a configured model and other dependencies,
then use `oma.agentPackages.create()`, `validate()` and `publish()`. Map the
preview description to the Package description and the instructions to the
Agent system field. Use a new Package Agent without an `update_target`.
A follow-up Builder turn can include `draft_context` with `task_gaps`,
`selected_skill_ids` and `selected_connection_ids` for capability suggestions.

## Agent versions and wire types

```ts
const agent = await oma.agents.create({
  name: "Analyst",
  model: { id: "my-model", speed: "fast" },
  skills: [{ skill_id: skillId, type: "custom", version: skillVersion }],
  _oma: { harness: "default", aux_model: "my-aux-model" },
});
await oma.agents.update(agent.id, { version: agent.version, system: "Updated instructions" });
```

Use structured Skill bindings, not string IDs. Publication resolves omitted/latest
Skill versions once; existing Agent versions and Session snapshots remain fixed.
`version` on update enables optimistic concurrency (HTTP 409 on a stale edit).
`get(id, { version })` and `retrieveVersion(id, version)` read historical versions.
Agent responses expose configuration extensions under `agent._oma`; the Session
response's `agent` is a distinct frozen snapshot view. Titles and some Agent fields
are nullable on the wire. File metadata uses `media_type`, not `mime_type`.

`agents.list` accepts REST `status`, `include_archived`, `page`, `cursor`, `q`,
`harness`, `model`, date and order filters. The deprecated SDK `archived` option
maps to `include_archived`; an explicit `include_archived` takes precedence and
REST `status` controls three-way filtering. Omitting archive options preserves
the server default, which includes both active and archived Agents.

## Continue execution and retrieve artifacts

```ts
await oma.sessions.sendEvents(sessionId, [{
  type: "user.tool_confirmation", tool_use_id: toolUseId, result: "allow",
}]);
await oma.sessions.sendEvents(sessionId, [{
  type: "user.custom_tool_result", custom_tool_use_id: customToolUseId,
  content: [{ type: "text", text: "External result" }],
}]);
const outputs = await oma.sessions.outputs.list(sessionId);
const response = await oma.sessions.outputs.download(sessionId, "report.txt");
// On a collectable external sandbox, write under the reported output path,
// then collect one relative path. The SDK returns metadata, never file bytes
// in a JSON response.
const artifact = await oma.sessions.outputs.collect(sessionId, { relative_path: "report.bin" });
// Or scan the declared output directory. The report includes every discovered
// file, limits, retries, and partial failures; repeating retries recoverable files.
const collection = await oma.sessions.outputs.collectDirectory(sessionId);
const current = await oma.sessions.outputs.list(sessionId);
console.log(collection.status, current.collection?.files);
const binary = await oma.sessions.outputs.downloadArtifact(sessionId, artifact.id);
const preview = await oma.sessions.outputs.previewArtifact(sessionId, artifact.id);
console.log(preview.url, preview.expires_at); // Same-origin OMA URL; short-lived.
const bytes = await binary.arrayBuffer();

// Keep a verified output in the saved Artifact library and preview it later.
const saved = await oma.artifacts.save(sessionId, artifact.id);
const savedPreview = await oma.artifacts.preview(saved.id);
const savedArtifacts = await oma.artifacts.list({ q: saved.filename });
const usableArtifacts = await oma.artifacts.listUsable({ q: "prototype", limit: 20 });
const savedDownload = await oma.artifacts.download(saved.id);
const branch = await oma.sessions.createBranch(sourceSessionId, responseSeq, { savedArtifactId: saved.id });
console.log(savedPreview.url, savedArtifacts.data.length);
const savedBytes = await savedDownload.arrayBuffer();
```

Event submission confirms acceptance; follow the event stream for completion.
`pending()` reads queued user events, not unresolved approvals; Node currently
returns an empty queue page. Discover required actions from the event log and
`session.status_idle.stop_reason`. `trajectory()` returns the versioned trajectory.
Output listing includes runtime capability metadata; an empty list alone does
not establish that output synchronization is supported. Downloads return the
original `Response`, preserving streaming bytes and headers. `files.content()`
and `files.download()` retrieve a managed File; non-downloadable Files return 403.
`files.list({ q })` filters filenames with a case-insensitive substring match before cursor pagination.

On the on-premise Node deployment, files uploaded for a Session or bound from
the Workspace share one Session quota: at most 25 files, 10 MiB per file, and
150 MiB combined. The Session resource API returns HTTP 400 when adding a file
would exceed a limit. Paperless inputs use their separate worker limit.
Call `client.sessions.fileQuota(sessionId)` for authoritative usage; only files
used as Session inputs count, so generated output files do not consume this quota.

Session creation accepts `{ idempotencyKey }` as its second argument on deployments
with creation-idempotency storage. Root and thread tails accept the same `after_seq`,
`replay`, `include` and `signal` options; resume uses `Last-Event-ID`.
For local ACP runtime Sessions, use `message()` plus `tail()`; the server's
one-shot `/messages` endpoint used by `chat()`/`chatComplete()` is unsupported.

On the on-premise Node deployment, start a Session Branch from a completed
assistant message by its event sequence. Branches inherit the event prefix and
the source Session's pinned Agent and Environment snapshots. The source remains
unchanged; `branches()` lists readable child branches for navigation.
Pass `{ artifactIds, savedArtifactIds }` to copy selected Session outputs and
Saved Artifacts together into the new branch's starting workspace. Select at
most 10 inputs combined. Extraction rejects conflicting paths and enforces the
configured file and byte limits. `createBranch()` leaves the workspace without
a selected output when those options are omitted.

```ts
const branch = await oma.sessions.createBranch(sourceSessionId, responseSeq, {
  artifactIds: [artifactId], savedArtifactIds: [savedArtifactId],
});
const children = await oma.sessions.branches(sourceSessionId, responseSeq);
console.log(branch.id, children.data.map((child) => child.id));
```

On the on-premise Node deployment, an idle Session can queue one explicitly
selected collected output or authorized Saved Artifact for its next clean
iteration. The sandbox must already be destroyed; the request returns HTTP 409
while a live sandbox exists. The input is copied into Session-scoped storage,
used for one new turn, then cleared. Session event history remains unchanged.
ACP local runtime Sessions do not support same-Session baseline selection.

```ts
await oma.sessions.setIterationBaseline(sessionId, { artifactId });
// Or: { savedArtifactId } for an Artifact the caller may use.
```

### Session response feedback

On Node deployments, list the completed text responses for a readable Session and the feedback recorded by the current caller.

```ts
const { responses } = await oma.sessions.listResponseFeedback(sessionId);
const completed = responses.at(-1);
if (completed) {
  const saved = await oma.sessions.setResponseFeedback(sessionId, completed.response_seq, {
    rating: "unhelpful",
    reason: "Please include the monthly totals.",
  });
  console.log(saved.agent_version, saved.rating);
}
```

Each caller owns one feedback record per response. Set a new rating or reason to update it. Omit the reason to keep it, or send `null` to clear it. Reasons are limited to 4,000 characters. A Session reader can record feedback using their own identity, including on a workspace-shared Session. The API returns 404 for an inaccessible Session or an ineligible response.

## Packages and Evaluations

```ts
const draft = await oma.agentPackages.create(manifest);
const validation = await oma.agentPackages.validate(draft.id);
if (!validation.valid) throw new Error(JSON.stringify(validation.issues));
const publication = await oma.agentPackages.publish(draft.id);
const test = await oma.agentPackages.startTest(draft.id, {
  environment_id: environmentId, prompt: "Run a restricted smoke test",
}, { idempotencyKey: "package-smoke-1" });
if (test.workflow_run_id) {
  const progress = await oma.workflowRuns.retrieve(test.workflow_run_id);
}
```

`update()` replaces the complete Package manifest and creates another immutable
revision; `retrieveRevision()` recovers a prior revision. Validation checks portable
structure. Publication creates formal Agents and is idempotent for that revision.
A restricted test returns either `workflow_run_id` (current Node path) or `session_id`;
acceptance is not a passing test. Its reduced MCP/delegation/tool boundary does
not verify production integrations. Operational Environment/Vault bindings remain
outside the portable manifest. The authenticated OMA principal owns publication;
SDK calls do not impersonate the human operating another client.

For a one-layer composition, set `agents[0].callable_agent_versions` on a single coordinator definition. Each entry names an existing Agent with `agent_id` and a positive numeric `version`, plus `role`, `trigger`, `input`, `expected_output` and `on_failure`. Validation and publication check the caller's Workspace permissions and compatibility with one-layer delegation. Use `update_target` to publish a new version of an existing coordinator, and pass an empty list to clear its handoffs. Package-local `callable_agents` keys remain available to portable packages.

Composition trials use `oma.sessions.create({ agent: { id, version }, require_active_agent: true })` and a sample `user.message` sent with `oma.sessions.sendEvents()`. Read the coordinator response and use `oma.sessions.threads.list()` to find the executed child Agent and `agent_version`.

For deployment diagnostics, call `evals.launchContext({ agent_id, environment_id })`,
review the returned deployment digest and available plans, then supply them to
`evals.launch()`. Published Plan launches can return a Workflow reference. Use
`evals.create()` for caller-owned task matrices and `retrieve()`/`report()` for
evidence. Evaluation Runs and Plans require their workspace experimental
entitlements and applicable role. Run acceptance, conversation completion and
evaluation verdict are separate facts. Scan/rescore/review preserve REST errors,
including 501 when the deployment lacks a required adapter.

MCP registry entries describe endpoints; registration does not authorize calls or
bind them to an Agent. Probe failures may return HTTP 200 with `ok: false`.
`models.list({ provider, api_key })` sends the caller's explicit provider key to
the OMA deployment and selected provider; it does not retrieve stored credentials.

## SDK contract checks

From the repository root, run `pnpm --filter @openma/sdk test`. This checks generated
type freshness, builds the package, compiles public consumer examples, runs the
SDK-to-Node route contract suites and existing SDK transport tests. Generation
alone cannot verify route serialization or protocol behavior. Run `pnpm --filter @openma/sdk test:runtime` for a complete isolated main-node
process check of inline harness/file routes; it requires localhost binding.
Full model/sandbox execution requires separate runtime verification.

## Errors

Every non-2xx throws an `OpenMAError`:

```ts
import { OpenMAError } from "@openma/sdk";

try {
  await oma.sessions.get("sess-bogus");
} catch (err) {
  if (err instanceof OpenMAError) {
    console.error(err.status, err.body);
    if (err.status === 404) { /* handle missing */ }
  }
}
```

## Auth

```ts
// API key — server-to-server, CLI scripts. Sent as `x-api-key`.
new OpenMA({ apiKey: "oma_..." });

// Cookie auth — for embedding in the Console UI. Sent as `Authorization: Bearer ...`.
new OpenMA({ bearer: cookieToken });

// Self-host
new OpenMA({ apiKey: "oma_...", baseUrl: "https://your.openma.example" });

// Multi-tenant (cookie-auth users in workspaces with multiple memberships)
new OpenMA({ bearer: cookieToken, activeTenantId: "tn_..." });
```

## Paperless connections

Workspace administrators can register an approved Paperless origin and a reference
to an existing OMA Vault credential. The token remains in the Vault and is not
returned by these methods. The Node deployment must set
`OMA_PAPERLESS_ALLOWED_ORIGINS` to a comma-separated list of exact origins.
Use a `static_bearer` credential containing a Paperless API token; if the
credential sets `mcp_server_url`, it must equal the Paperless origin.

```ts
const connection = await client.paperlessConnections.create({
  name: "Finance archive",
  url: "https://paperless.example.com",
  approved_scope: "Finance documents",
  vault_id: "vault_123",
  credential_id: "cred_123",
  allowed_principals: [{ type: "user", id: "user_123" }],
});
const checked = await client.paperlessConnections.verify(connection.id);
console.log(checked.health.state, checked.health.api_version, checked.health.publication);
```

`list`, `retrieve`, `update`, and `disable` use the same administrator boundary.
`listAvailable` returns verified, enabled connections with document access that
explicitly approve the calling User Account or API Key. Task and publication
permissions are reported separately; a read-only connection can still be
browsed. Publication remains `unknown` if its permissions cannot be read.
After a credential rotation or revocation, run `verify` again to refresh health.

Browse through the connection's approved Paperless service identity. OMA does
not infer each user's Paperless permissions from this list. Paperless simple
`text`, `title_search`, and full-text `query` retain their distinct semantics.
The SDK returns OMA page numbers instead of Paperless's absolute `next` and
`previous` URLs.

```ts
const page = await client.paperlessConnections.searchDocuments(connection.id, {
  text: "invoice", page: 1, page_size: 25,
});
const chosen = page.results[0];
const version = chosen?.versions[0];
if (chosen && version) {
  const detail = await client.paperlessConnections.retrieveDocument(connection.id, chosen.id, version.id);
  if (detail.original.selectable) {
    await client.sessions.resources.add(session.id, {
      type: "paperless_document", connection_id: connection.id,
      document_id: chosen.id, version_id: version.id, variant: "original",
      expected_checksum: detail.original.checksum,
    });
  }
}
```

The browse result is metadata, not permission to bind. Session Resource Access
and the connection's current authority are checked again on attachment. A
changed selected checksum returns HTTP 409; refresh detail and choose again.
Files above the current 4 MiB external worker input limit are shown but cannot
be selected.

## Pinned Paperless Session inputs

A Session can bind a known document and concrete file version. Choose `original`
to preserve an Office source file; `archive` selects Paperless's converted PDF.
The response resource records the resolved filename, MIME type, size, SHA-256
checksum, and mount path. The connection must allow the calling User Account
or API Key, and the caller must have Session/Agent Resource Access.

```ts
const session = await client.sessions.create({
  agent: agentId,
  resources: [{
    type: "paperless_document",
    connection_id: connectionId,
    document_id: 7,
    version_id: 12,
    variant: "original",
  }],
});
const { data: resources } = await client.sessions.resources.list(session.id);
console.log(resources[0]?.mount_path, resources[0]?.checksum);
```

The Node host rechecks the pinned source and connection before each mount.
Missing versions, revoked authority, and changed bytes fail the mount instead
of switching to another version. The sandbox copy ends with the Session;
Paperless retains the durable source.

## Publish a Session artifact to Paperless

Collect a complete output artifact first, then explicitly create a new Paperless
document. `publish` returns a task UUID while Paperless consumes the file; poll
`retrievePublication` until it reports `succeeded` with a document ID. OMA
compares Paperless's downloaded original with the artifact SHA-256 before
reporting success.

```ts
const artifact = await client.sessions.outputs.collect(sessionId, { relative_path: "report.pdf" });
const publication = await client.sessions.outputs.publish(sessionId, {
  artifact_id: artifact.id,
  connection_id: connectionId,
  mode: "create",
  title: "Quarterly report",
  tags: [2, 3],
  document_type: 4,
  custom_fields: { "5": "Finance" },
});
const current = await client.sessions.outputs.retrievePublication(sessionId, publication.id);
console.log(current.status, current.task_id, current.document_url);
```

`mode: "create"` is required. Adding a file version is not supported by this
operation. A repeated request with identical metadata returns the existing
publication. A known terminal failure can be retried with `retry: true`; an
uncertain upload remains `reconciling` and cannot be resubmitted automatically.
The staged artifact expires independently of the Paperless document.

## License

MIT — see [LICENSE](https://github.com/open-ma/open-managed-agents/blob/main/LICENSE).

An uncertain Paperless upload can be checked with `sessions.outputs.retrievePublication(sessionId, publication.id)` even when `task_id` is null. OMA matches its unique upload marker against API v10 destination tasks and verifies the original SHA-256 before success. An absent, hidden, ambiguous or expired task remains `reconciling` with an explicit unresolved error; do not submit another upload. Only a known rejection or terminal failed task permits an explicit `retry: true`, using the same artifact, connection and metadata.

### Saved Artifacts

On an OMA Node deployment, save a completed collected output before it expires.
The output must be accessible to the current principal. Saving the same Session
path and bytes again returns the existing Artifact when accessible. The saved
snapshot starts private and follows workspace Artifact permissions after save.

```ts
const saved = await oma.artifacts.save(sessionId, collectedArtifactId);
const page = await oma.artifacts.list({ q: "research", limit: 20 });
const next = page.has_more
  ? await oma.artifacts.list({ q: "research", limit: 20, after_id: page.last_id })
  : undefined;
const download = await oma.artifacts.download(saved.id);
const bytes = await download.arrayBuffer();
```

The source Session may be deleted after a successful save. Invalid collected IDs
or list parameters return HTTP 400. Missing, expired and inaccessible results
return HTTP 404 at the Artifact boundary.

Human workspace administrators can inspect sharing with
`oma.access.artifact(saved.id)` and set workspace visibility with
`oma.access.updateArtifact(saved.id, { visibility: "workspace" })`. Saving
does not override the existing snapshot's permissions.

### Bundle outputs

A compatible Node sandbox worker can collect an explicitly declared directory
or member list as a single ZIP. For a Bundle awaiting manual collection, pass
the name and response sequence shown in the Session output delivery:

```ts
const collected = await oma.sessions.outputs.collect(sessionId, {
  scope: "workspace",
  relative_path: "site.zip",
  response_seq: responseSequence,
});
const archive = await oma.sessions.outputs.downloadArtifact(sessionId, collected.id);
const savedBundle = await oma.artifacts.save(sessionId, collected.id);
```

A generated Bundle has `kind: "bundle"` and a `bundle` manifest with relative
member paths, byte sizes, and an optional `entry_path`. The ZIP preserves those
relative paths. A ZIP declared as a single file keeps its original bytes and
can be saved or downloaded using the same SDK methods.


### Artifact previews

Use a short-lived preview grant to display built HTML, a Bundle with a declared
HTML entry, or a ZIP with a root `index.html`.

```ts
const preview = await oma.artifacts.preview(savedBundle.id);
const temporaryPreview = await oma.sessions.outputs.previewArtifact(sessionId, collected.id);
```

Both methods return `{ url, expires_at }`. The URL is a bearer credential for
one snapshot. Embed it from the configured Console origin in an iframe with
`sandbox="allow-scripts"` and `referrerpolicy="no-referrer"`. Related resources
are fetched from the grant path without API credentials. Request a new grant
after expiry. An unsupported HTML/ZIP returns HTTP 422, an unavailable snapshot
returns HTTP 404, and a deployment without `PUBLIC_BASE_URL` or at capacity
returns HTTP 503. Both URLs stay on the configured OMA origin; no separate
preview DNS name is required. Download remains available from the original
methods.

### Decisions on Model Cards

For a Model Card with provider `oai-responses-compatible`, set
`supports_decisions: true` in `oma.modelCards.create()` or
`oma.modelCards.update()` to declare Decisions support. By default OMA calls
`<base_url>/decisions`. For a custom gateway with a different route, set
`decisions_url` on the same Model Card; its model, key, and headers are reused.

```ts
await oma.modelCards.update(cardId, {
  supports_decisions: true,
  decisions_url: "https://gateway.example/ai/decision/gpt-6-luna/decisions",
});
const probe = await oma.modelCards.probeStored(cardId);
const responsesReachable = probe.ok === true;
const decisionsReachable = probe.decisions?.ok === true;
```

The Decisions result is separate from the generation result and does not change
the saved capability. A generation result with `ok: null` means the provider
does not support the generation probe. Changing the provider, wire model, Base
URL, or Decisions URL clears the capability. Enable it again after saving the
new connection.

### Skill references and retirement

`oma.skills.listReferences(skillId)` returns the readable Agent versions and Session
snapshots that reference a custom Skill. Pass the returned `next_offset` as
`{ offset }` to get the next page. Skill reads and reference visibility use the
caller's workspace permissions. Workspace admins and owners also receive
`unattributed_retained_versions` for versions protected by retention whose
configuration source cannot be traced.

`oma.skills.setRetired(skillId, true)` stops new Agent bindings to a Skill.
Published bindings and their Session snapshots keep working.
`oma.skills.setRetired(skillId, false)` restores availability for new bindings.
Both operations require permission to update the Skill. On OMA's Node host, deletion
checks saved Agent versions and Session snapshots across the workspace, including
references the caller cannot inspect. If a reference exists, deletion returns
HTTP 409 with the code `skill_retained`. Retention markers alone allow logical
deletion from the catalog while preserving immutable execution content.

### Ask OMA workspace settings

Workspace owners and admins can read the current model and eligible Environments
with `oma.askOmaSettings.retrieve()`. Select a configured Model Card in the API
key's workspace with `oma.askOmaSettings.update({ model_card_id: "mc_..." })`;
Ask OMA uses its Decisions API when the selected card declares support and uses
standard text generation otherwise. Pass `model_card_id: null` to use the
configured platform default. Set a ready isolated Environment with
`oma.askOmaSettings.update({ environment_id: "env_..." })`, or pass `null` as the
environment ID to disable Ask OMA. Either setting may be updated
without changing the other.

### Discuss Session evidence in Ask OMA Builder

On Node, preview a reply and the evidence available to the caller, then submit a
reason and selected references. Each discussion resolves its references on
access and processing. The original reply is included by default; pass
`include_response: false` to omit it from the discussion. Trajectory events and
collected Artifacts are opt-in, and `include_feedback: true` carries the
submitter's current feedback when available.

```typescript
const source = { session_id: session.id, response_seq: responseSeq };
const preview = await oma.askOmaBuilder.evidence.preview(source);

const discussion = await oma.askOmaBuilder.evidence.submit({
  ...source,
  reason: "Investigate the missing totals",
  include_response: true,
  trace_seqs: preview.trajectory.slice(-3).map((event) => event.seq),
  artifact_ids: preview.artifacts.filter((artifact) => artifact.status === "available").map((artifact) => artifact.id),
  include_feedback: preview.feedback !== null,
});

const current = await oma.askOmaBuilder.evidence.retrieve(discussion.id);
if (current.can_discuss) {
  const result = await oma.askOmaBuilder.evidence.discuss(current.id, { message: current.reason });
  console.log(result.reply, result.limitations);
}

// A maintainer uses their own credentials and must have access to the Agent
// and the Session. Pass the next_cursor as after_id for the next page.
const page = await oma.askOmaBuilder.evidence.list({ agent_id: agent.id });
if (page.data[0]) {
  const item = await oma.askOmaBuilder.evidence.retrieve(page.data[0].id);
  if (item.can_claim) await oma.askOmaBuilder.evidence.claim(item.id);
}
```

The server returns `422` for references outside the previewed reply's scope,
`404` for inaccessible sources and discussions, and `409` when another
maintainer already claimed a discussion or evidence changed during processing.
A submitted discussion may return `evidence: null` with a reason when the source
was removed or its access changed. Each model reply is returned on request.
The submission stores the reason and source references.

### Retest an Improvement Proposal and publish reviewed instructions

A maintainer with live Agent edit access can work from a claimed discussion.
Review the original and active instructions with `retrieveImprovement`.
Choose one of their versions as the instruction starting point, and pass the
current active version separately. The Candidate changes system instructions
and inherits the other settings from that active version.

```typescript
const evidence = oma.askOmaBuilder.evidence;
const comparison = await evidence.retrieveImprovement(discussion.id);
const target = {
  expected_active_version: comparison.active_version,
  target_version: comparison.original_system !== null && comparison.original_version !== null
    ? comparison.original_version
    : comparison.active_version,
};
const draft = await evidence.suggestImprovement(discussion.id, target);
// Review or edit draft attribution, evidence gaps, instructions and criteria.
const saved = await evidence.createImprovement(discussion.id, { ...target, ...draft });
const candidate = saved.proposal!;
const result = await evidence.retestImprovement(discussion.id, candidate.id);

// Run after the maintainer reviews the reply against the saved criteria
// and explicitly elects to publish.
if (result.status === "review_required" && maintainerConfirmedPublication) {
  const published = await evidence.decideImprovement(discussion.id, candidate.id, {
    decision: "publish", confirmed: true, retest_id: result.id,
  });
  console.log(published.proposal?.published_version);
}
```

A retest performs one model turn with the frozen instructions and prompt, using
the Agent model resolved at run time. Tools, Skills, MCP, delegation, and the
production Environment are outside the trial's scope. Set `requires_runtime`
when the criteria need those capabilities or multiple turns. Incomplete trials
and dependency or platform failures cannot be used to publish. Retry a failed
trial on a pending Candidate, or call `decideImprovement` with
`{ decision: "reject" }`. An ordinary Session cannot run a Candidate by ID.

Client validation errors use `400`. Missing live access returns `404`.
Concurrent publication, a stale base version, or changed evidence returns `409`.
Unsupported target or incomplete publication evidence returns `422`. A
suggestion model failure returns `502` and the client can still submit a draft.
