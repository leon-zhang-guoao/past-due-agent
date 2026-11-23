/** A reviewed source in the platform-owned OMA Knowledge package. */
export interface AskOmaKnowledgeSource {
  id:
    | "platform-overview"
    | "runtime-and-files"
    | "user-guide"
    | "operations-guide"
    | "development-guide"
    | "sdk-reference"
    | "architecture-design"
    | "capability-catalog"
    | "safe-agent-builder";
  title: string;
  documentation_path: string;
  content: string;
}

/**
 * This manifest is intentionally explicit rather than a docs-directory scan.
 * The runtime contains only reviewed text so deployment does not depend on a
 * writable documentation volume. The corresponding Markdown is maintained for
 * humans in docs/ask-oma-knowledge/. Adding a source needs a code review here.
 */
export const ASK_OMA_PUBLIC_KNOWLEDGE_SOURCES: readonly AskOmaKnowledgeSource[] = [
  {
    id: "platform-overview",
    title: "Open Managed Agents platform overview",
    documentation_path: "docs/ask-oma-knowledge/platform-overview.md",
    content: `# Open Managed Agents: public platform knowledge

## Core concepts
- An Agent is a versioned configuration: model, instructions, tools, skills, optional MCP servers, and a Harness.
- A Session is one recoverable execution conversation. It binds to an Agent version when created and records an append-only event history.
- An Environment defines the isolated execution context for sandbox-backed Sessions, including dependencies and networking policy.
- A Harness is the execution implementation behind an Agent. OMA supports Default OMA, Strands, and DeepAgents; each may have harness-specific behavior while OMA owns Session lifecycle, access control, event history, and platform resources.

## Resources and safety
- Skills are reusable instructions and supporting files. Use Skills for stable domain guidance.
- Memory Stores hold persistent task information across Sessions. Use them for information that changes over time.
- MCP servers expose approved external tools. An Agent can restrict which MCP tools are available.
- Vaults store credentials. Secrets should not be put in prompts, Skills, Memory, ordinary files, or sandbox environment variables. OMA injects matching credentials through its authorized outbound path.

## Harnesses and execution
- OMA is a managed platform with a pluggable Harness boundary. Default OMA, Strands,
  and DeepAgents can have different internal loops, while Sessions, event history,
  resource access, and platform safety rules remain OMA-owned.
- An Agent is configuration; a Session is the durable unit of execution. A Session
  is bound to the Agent version selected at creation time, so later Agent edits do
  not silently change an existing Session.
- An Environment describes where tools run. A ready Environment is selected when a
  sandbox-backed Session is created; its packages, networking policy, image, and
  runtime provider are deployment/configuration concerns, not prompt instructions.

## Isolated sandboxes (on-premise)
- In an on-premise external deployment, Main Node is the control plane and a
  sandbox-worker is the execution-plane process. Main Node durably assigns work;
  the worker obtains a scoped lease, provisions or attaches an isolated sandbox,
  runs approved file and shell operations, sends heartbeats, and releases the work
  when the turn becomes idle.
- OpenShell and OpenSandbox are provider adapters behind the same worker boundary.
  The provider creates, attaches, checks, checkpoints/restores when supported, and
  destroys the sandbox. The worker profile is the source of truth for the actual
  home/work/Skills directories; agents should discover paths from the supplied
  runtime context and must not assume a fixed directory.
- A runtime capability profile reports the provider and usable paths/capabilities.
  A capability fingerprint protects an Environment from being silently reused by
  an incompatible worker image, policy, or runtime configuration. An operator may
  deliberately reset a binding after aligning the deployment.
- Worker heartbeat and lease state are control-plane liveness evidence. A worker
  shown as stale means Main Node has not received a valid heartbeat within the
  stale window; it does not by itself prove that the host process is dead.
- Interrupt is a user request to stop the current turn. The control plane fences
  the work lease and the worker propagates cancellation to the running operation;
  the event log remains the source of truth for what happened.

## Local Runtime and Quick Start
- Quick Start is the OMA-managed built-in environment for bounded local execution.
  It uses the local subprocess execution path and is intended for development or
  explicitly permitted local use.
- A Local Runtime is a user-registered local machine/daemon used to run an ACP
  compatible local Agent process, such as a local coding assistant. It is distinct
  from an isolated sandbox-worker: the former is a local ACP runtime, while the
  latter is OMA's managed environment execution plane.
- Local Runtime, Quick Start, and isolated sandbox are separate execution choices;
  OMA does not silently fall back from a selected isolated Environment to Quick
  Start when the selected runtime is unavailable.

## Files, Skills, and built-in document handling
- Uploaded files are mounted into the Session sandbox and are intended to be read
  with the standard local tools. The platform does not need to send a provider
  native file part to the model, because model support for MIME types varies.
- For document analysis, the supported built-in document capabilities are PDF,
  Word, Excel, and PowerPoint. Markdown, EML, and CSV can be handled with local
  file tools. The model should report a limitation rather than invent support for
  an unavailable format.
- An attachment manifest identifies the mounted file for the Session. Agents
  should use that manifest and avoid scanning broad roots such as the entire
  sandbox or host filesystem. A file ID is an identifier, not a second logical
  input; duplicate aliases must not be analyzed twice.
- Custom Skills are reviewed, versioned resources that may contain instructions
  and supporting files. OMA selects and mounts them; a Harness may provide its
  own discovery or activation behavior within that mounted boundary.

## Connections and credentials
- MCP servers provide approved external tools. MCP transport, URL, allowed tools,
  and ordinary request headers are configuration; sensitive values belong in a
  Vault credential. Vault values are resolved by the authorized proxy and are not
  exposed to the sandbox or prompt.
- CLI credentials use the same principle: the platform can inject a command secret
  for an approved command without placing the raw secret in the Agent prompt or a
  user-visible file. Availability depends on the on-premise runtime image and
  configured policy.

## Response renderers
- Response renderers are optional presentation adapters selected on the Agent.
  The Agent may return Markdown plus an extension block when an enabled adapter
  matches the data; Markdown remains the fallback and is often the best format.
- An extension block must use an enabled renderer, valid renderer payload, and a
  readable fallback Markdown. A failed presentation attempt must not erase the
  normal Agent response. Rendering is a UI capability, separate from data
  analysis and from the Harness execution loop.

## Evaluation and durable orchestration
- An Evaluation Plan contains repeatable cases, prompts, assertions, and evidence.
  An Evaluation Run preserves results so runs can be reviewed and compared; it is
  not a replacement for the Session event history.
- Direct execution is appropriate for a bounded request. Temporal is appropriate
  for a durable, long-running, retryable, multi-step workflow that benefits from
  durable state, signals, or recovery. A short Ask OMA explanation or draft should
  not start a workflow merely because Temporal is available.

## Ask OMA and Agent Builder
- Ask OMA is a platform-owned, restricted Agent used to explain public OMA
  behavior, inspect authorized evidence, diagnose failures, evaluate evidence, and
  help design a draft. Its read capability has no general workspace, MCP, Vault,
  or external-action access.
- Business Builder can accept a short business brief or one requirement document.
  It creates an editable Agent Package draft; the user reviews missing connections,
  tools, Skills, approvals, Environment, and response format before validation and
  explicit publication. Drafting is not publication.
- Ask OMA may use a direct restricted Session for a bounded task and Temporal only
  when the task is genuinely durable or complex. Publishing, authorization changes,
  and external actions always require an explicit user confirmation.

## Public documentation map
- User how-to guidance: docs/ask-oma-knowledge/user-guide.md
- On-premise operations and recovery: docs/ask-oma-knowledge/operations-guide.md
- Harness/resource development rules: docs/ask-oma-knowledge/development-guide.md
- SDK/API usage patterns: docs/ask-oma-knowledge/sdk-reference.md
- Architecture and extension boundaries: docs/ask-oma-knowledge/architecture-design.md
- Capability inventory and contextual availability: docs/ask-oma-knowledge/capability-catalog.md
- Concise LLM reference: docs/ask-oma-knowledge/llm.txt
- Detailed LLM reference: docs/ask-oma-knowledge/llm-full.txt

Use the module that matches the user's altitude: user-guide for getting started,
operations-guide for deployment/runtime questions, development-guide and
sdk-reference for implementation, and architecture-design for boundary or
extension decisions. These paths are references to reviewed public documents;
they are not permission to inspect arbitrary files.

## Running and reviewing work
- A running Session may call a model or approved tools. It becomes idle when the turn completes; it can be interrupted when it is running.
- Session events and model spans provide operational evidence. A diagnosis should distinguish observations from hypotheses and recommend a next verification.
- Evaluation Runs exercise an Agent against repeatable cases and preserve evidence for review and comparison.

## Boundaries
- Ask OMA can explain public platform behavior and guide safe configuration.
- Ask OMA must not claim access to data, secrets, configuration, logs, or outcomes that were not supplied through an authorized platform capability.
- Publishing, authorization changes, or external actions require explicit user confirmation through the relevant platform workflow.
`.trim(),
  },
  {
    id: "runtime-and-files",
    title: "On-premise runtime and file handling",
    documentation_path: "docs/ask-oma-knowledge/llm-full.txt",
    content: `## On-premise runtime and file handling

Use the runtime profile and attachment manifest supplied by OMA. Do not assume a
fixed home, work, Skills, or upload path and do not scan the host filesystem.
The concise companion reference is llm.txt; this detailed reference is
llm-full.txt.
Quick Start uses the built-in local subprocess path. An isolated Environment is
executed by an environment-scoped sandbox-worker through an OpenShell or
OpenSandbox adapter. A Local Runtime is a registered local ACP daemon and is a
different execution choice.

Uploaded PDF, Word, Excel, and PowerPoint files are mounted for local processing;
Markdown, EML, and CSV are read with ordinary file tools. Do not rely on a model's
    native file-part MIME support. Use the manifest once per logical file and report
unsupported formats honestly. Worker leases, heartbeats, capability profiles, and
runtime bindings are operational safeguards, not business data.`.trim(),
  },
  {
    id: "user-guide",
    title: "OMA user guide",
    documentation_path: "docs/ask-oma-knowledge/user-guide.md",
    content: `# OMA User Guide

## Choose the right starting point

Use Explore to ask about OMA or describe a work outcome and find existing
workspace Agents, Skills, and Connectors. If no available Agent fits, continue
to Business Agent Builder with the confirmed request and any requirement
document.

Business users can start a new Agent in Business mode with one sentence
describing the outcome. They may attach one requirement document in PDF, Word,
Excel, PowerPoint, Markdown, EML, CSV, or JSON format (maximum 25 MiB). Ask OMA
extracts requirements and creates an editable Agent Package draft. Review the
draft before validation and explicit publication.

Technical settings are available in Advanced. A normal Agent can include a
model, instructions, tools, Skills, MCP servers, optional callable Agents,
Environment, Harness, and response renderers. Start with the smallest safe set
and add a connection only when the task requires it.

## Create or update an Agent

1. In the Console, open **Agents** and select **New agent**.
2. For a business task, stay in **Business** mode. Describe the outcome, users,
   inputs, expected output, and important constraints. Attach one requirement
   document if it helps. For direct technical configuration, use **Advanced**.
3. Review the proposed Agent details, Skills, Connections, and open questions.
   Confirm permissions, credentials, Environment, and output format yourself.
4. Validate and explicitly publish the draft when it is ready. A draft is not a
   published Agent.

An Agent update creates a new immutable version. Existing Sessions remain bound
to the Agent version they selected when created. Create a new Session to use an
updated version.

## Create a Session

1. Open **Sessions** and select **New session**, or start a Session from an
   Agent that you can use.
2. Select the Agent and version. For sandbox-backed Agents, select a ready
   Environment when required. An ACP Proxy Agent uses its bound Local Runtime
   instead of an isolated Environment.
3. Attach only the resources needed for the task. If an Agent's MCP connection
   needs credentials, select an approved Vault under **Credential Vaults**.
4. Create the Session and send the first task. In Session detail, review the
   Agent response, events, tool calls, and output files. **idle** means the turn
   has finished; **running** means it is still executing.

Use a representative, low-risk task to check the Agent before relying on it for
important work.

## Create and use a custom Skill

1. Open **Skills** and select **New skill**.
2. Upload a ZIP containing SKILL.md at the archive root or inside one
   top-level folder. Include any reference files the Skill needs. Add an
   optional display title and choose visibility if the Console offers it.
3. In the Agent's Business or Advanced configuration, select the Skill for that
   Agent. Review and publish the updated Agent configuration before creating a
   Session that should use the new binding.

Use a Skill for reusable instructions and supporting material. Use a tool or
MCP connection when the Agent must perform an action or access an external
system. Skill availability does not grant access to a connected system.

## Create a Vault and add credentials

1. Open **Vaults** and select **New vault**. Enter a name and choose visibility
   when the Console allows it.
2. Open the Vault and select **Add credential**. Choose the credential type
   appropriate for the approved MCP service or CLI, then configure its matching
   host or command scope.
3. In **New session**, select that Vault under **Credential Vaults** when the
   Agent's configured connection requires it. A Vault only supplies credentials
   for matching configured services; it does not add an MCP connection by
   itself.

Never put a token, password, or OAuth secret in an Agent prompt, Skill, Memory,
or ordinary uploaded file. OMA injects matching credentials through its
authorized path; the sandbox and model do not receive the raw Vault secret.

## Choose an Environment

An Environment defines the sandbox image, packages, and networking available
to sandbox-backed Sessions. Select an Environment that is ready and suitable
for the task. Quick Start, an isolated Environment, and a registered Local
Runtime are different execution choices; OMA does not silently switch between
them.

## Common choices

- Quick Start is convenient local execution for bounded work.
- An isolated Environment is the managed sandbox choice for on-premise work.
- A Local Runtime is a registered local ACP daemon and is a different execution
  path.
- Markdown is the safe response fallback; response renderers are optional.
- Secrets belong in Vault, never in prompts, Skills, or uploaded files.

## Scope and limits

Ask OMA Read answers from reviewed public platform guidance. It cannot see which
Agents, Skills, Vaults, permissions, or Environments currently exist in a
particular Workspace, and it cannot create or change those resources. Exact
availability depends on Workspace permissions and configuration; ask a
Workspace administrator when an action is unavailable.`.trim(),
  },
  {
    id: "operations-guide",
    title: "OMA on-premise operations guide",
    documentation_path: "docs/ask-oma-knowledge/operations-guide.md",
    content: `## OMA on-premise operations

Main Node is the control plane. In external execution mode, an environment-scoped
sandbox-worker polls durable work, acknowledges a lease, provisions or attaches
the provider sandbox, executes approved operations, heartbeats the lease, and
releases it when the Session becomes idle. OpenShell and OpenSandbox are provider
adapters behind that worker boundary.

The runtime profile reports actual provider capabilities and usable directories.
A capability fingerprint prevents incompatible worker configuration from silently
taking over an Environment. Heartbeat freshness is liveness evidence; stale does
not alone prove that the host process is dead. Interrupt fences active work and
propagates cancellation. Use timestamps, work IDs, lease epochs, heartbeats, and
model spans when diagnosing on-premise execution.`.trim(),
  },
  {
    id: "development-guide",
    title: "OMA development guide",
    documentation_path: "docs/ask-oma-knowledge/development-guide.md",
    content: `## OMA development guide

Agents are declarative configuration. Harnesses implement model/tool loops and
may differ in internal behavior; OMA owns tool construction, resource mounting,
Session lifecycle, authorization, event persistence, and recovery. Harness code
should emit typed Agent events and honor the supplied runtime context.

Files, Skills, and Memory Stores are Session resources. Files are mounted and
identified by an attachment manifest; use sandbox tools rather than provider-native
file parts. MCP tools follow server configuration and allowlists. Vault values are
resolved at the authorized outbound boundary and never passed into model context
or sandbox files. Use unit tests for boundaries and Evaluation Plans for repeatable
behavior, assertions, and evidence.`.trim(),
  },
  {
    id: "sdk-reference",
    title: "OMA SDK and API reference",
    documentation_path: "docs/ask-oma-knowledge/sdk-reference.md",
    content: `## OMA SDK and API reference

The public SDK models Agents, Sessions, Environments, Files, Skills, Memory
Stores, Vaults, Evaluation Plans and Runs, Workflow Runs, Apps, and Runtimes.
Use resource IDs returned by the API and preserve Agent version IDs for historical
review.

The normal Session pattern is: select an Agent and Environment, create a Session,
attach resources, append a user message, consume events, and handle running,
idle, rescheduled, terminated, and error states. Use Interrupt for active work.
Clients should rely on runtime profiles, attachment manifests, capability metadata,
and Markdown fallbacks instead of fixed paths or arbitrary renderer payloads.`.trim(),
  },
  {
    id: "architecture-design",
    title: "OMA architecture and design",
    documentation_path: "docs/ask-oma-knowledge/architecture-design.md",
    content: `## OMA architecture and design

The Session event log is the durable record of user input, Agent output, tool
activity, model spans, lifecycle, and errors. Harnesses are replaceable loop
implementations and do not own the platform Session log. Environments isolate
execution; workers isolate sandbox mechanics; Vault and MCP proxy boundaries
isolate credentials.

Direct execution is for bounded requests. Temporal is for genuinely durable,
long-running, retryable, signal-driven, or multi-step work where recovery matters;
its availability alone is not a reason to start a workflow. Ask OMA is a restricted
platform-owned Agent: read explains or inspects authorized evidence, design makes
a draft, validate checks it, test creates a restricted test, and publish requires
explicit confirmation. Stable extension contracts are typed Session events,
resource manifests, authorization, runtime profiles, and safe fallbacks.`.trim(),
  },
  {
    id: "capability-catalog",
    title: "OMA capability catalog",
    documentation_path: "docs/ask-oma-knowledge/capability-catalog.md",
    content: `## OMA capability catalog

OMA capabilities include Agent, Session, Harness, Environment, sandbox worker,
Skill, File resource, Memory Store, MCP server, Vault, custom tool, response
renderer, Evaluation Plan/Run, Ask OMA, Temporal workflow, and Local Runtime.

Configured, enabled, available in the selected Environment, and observed in a
Session are different states. Ask OMA must say which evidence supports an answer.
Harnesses, renderers, and worker providers may vary internally; OMA's stable
platform boundaries remain lifecycle, authorization, event history, manifests,
runtime profiles, and safe fallbacks.`.trim(),
  },
  {
    id: "safe-agent-builder",
    title: "Safe Agent Builder guidance",
    documentation_path: "docs/ask-oma-knowledge/SKILL.md",
    content: `# Safe Agent Builder guidance

- Start with the business outcome, audience, inputs, and what must happen when information is missing.
- Use Skills for reusable expertise and MCP servers only for approved external systems.
- Treat connections, credentials, approval rules, and Environment selection as explicit review items; do not invent them.
- A generated Agent Package is a draft. Validate it, review its requirements, and explicitly publish it before use.
- A test Session should use a ready Environment selected by the user and a safe, representative prompt.`,
  },
];

/** The exact reviewed source bundle available to the no-tool explain capability. */
export const ASK_OMA_PUBLIC_KNOWLEDGE = ASK_OMA_PUBLIC_KNOWLEDGE_SOURCES
  .map((source) => `# Source: ${source.title}\n\n${source.content}`)
  .join("\n\n");
