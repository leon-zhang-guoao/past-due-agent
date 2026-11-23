# Ask OMA P2–P4 implementation contract

This contract extends the completed P0/P1 read-only Ask OMA work. It applies
to the on-premise Main Node and Temporal worker only. Cloudflare-specific
workers and storage are out of scope.

## Non-negotiable boundaries

- Ask OMA is platform-owned. It is not a user-visible, user-configurable
  Agent record and must not consume an ordinary workflow Agent binding.
- Ask OMA may only receive data granted by the selected capability. It has no
  Vault, MCP, arbitrary workspace, or sandbox access by default.
- A Builder requirement attachment is one File resource in the focused
  supported set: PDF, Word, Excel, PowerPoint, Markdown, EML, or CSV. It is
  mounted for sandbox-backed extraction and is never forwarded to the model as
  a provider-native `file` part.
- Public OMA knowledge is a reviewed, source-controlled allow-list. It must
  never be assembled from arbitrary repository content or include secrets,
  paths, database schema, debug endpoints, experimental capabilities, or
  Cloudflare-only implementation details.
- A generated Agent Package is a draft. Validation and user review precede an
  explicit publish action. Publishing does not inject credentials or create
  external side effects.

## P2 — durable Ask OMA execution

P2 adds a first-class, platform-owned Temporal workflow type for long-running
Ask OMA work. It is deliberately separate from `agent-delivery-v1`, whose
Agent binding contract is for user-owned delivery Agents.

The execution planner receives the capability profile and an estimate of
required work. It chooses `direct` for bounded, no-tool reads and one short,
single-document Builder Session that mounts the document and returns its
editable draft. Multi-resource synthesis,
long-running/retryable attachment work, and test-session preparation are
submitted to the durable workflow. Pure deterministic package validation stays
local. The decision is policy data on the capability profile, not a keyword
rule in the UI.

The workflow worker calls a Main Node platform endpoint authenticated as the
workflow service. Main Node creates the private Ask OMA session, applies the
capability-specific evidence boundary, and records the same private audit
trail used by P0/P1. Temporal owns retries, cancellation, progress and durable
orchestration; it never owns a second Session event log.

Acceptance evidence:

1. A workflow does not require `OMA_WORKFLOW_AGENT_BINDINGS` for Ask OMA.
2. Retrying a Temporal Activity cannot publish a package or create duplicate
   test sessions.
3. Cancelling the workflow stops outstanding platform work and leaves a
   terminal auditable result.
4. Direct and durable executions have the same capability and data boundary.

## P3 — reviewed knowledge and requirement attachments

The repository contains an explicit OMA Knowledge package, composed of a
public guide and `SKILL.md`. The runtime consumes only a generated/curated
representation of those reviewed sources. Adding a document requires an
explicit manifest change and test; a new file under `docs/` is not implicitly
discoverable.

Business Builder accepts a brief and one optional requirement attachment. The
attachment manifest includes File IDs, original names, media types and sizes;
the internal Builder Session receives only the mounted session-scoped clone and
the manifest, never a provider-native file part or the source File ID. The user
can remove an attachment before draft generation. Unsupported or
unreadable input becomes a visible missing-information item, never silent
model guesswork.

Acceptance evidence:

1. An MD requirement produces a bounded extracted brief without exposing its
   File ID as a model-native file part.
2. A Word/PDF requirement is mounted to the extraction sandbox, not inlined.
3. Curated Knowledge answers cite only allowed public product concepts.
4. A malformed/unsupported attachment produces a readable limitation.

## P4 — package-first Business Builder

The first Builder screen asks one question: **What do you want this Agent to
help you accomplish?** It also offers optional attachment upload. Ask OMA
creates a reviewable package proposal. The progressive review exposes only:

- business goal and intended users;
- proposed Agent name, instructions and output format;
- Skills and connected-system requirements;
- action/approval boundary;
- missing information and preflight failures.

The Console creates an `AgentPackage` draft through the first-party package
service, calls package validation, and shows validation failures before the
publish affordance. `Publish Agent` is explicit. After publication, the user
may select a ready Environment and explicitly start a restricted test Session;
no environment or test prompt is inferred by the platform.

Acceptance evidence:

1. Business mode keeps Advanced mode intact for technical users.
2. The Builder creates, validates and publishes an Agent Package, not an
   unreviewed direct Agent.
3. A missing MCP/Vault/approval requirement remains a visible requirement;
   no credential is copied into the package or Agent.
4. Package publication remains idempotent.
5. A test Session is optional, user-confirmed and bound to a selected ready
   Environment.
