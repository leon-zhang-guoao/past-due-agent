# Open Managed Agents: public platform knowledge

## Core concepts

- An Agent is a versioned configuration: model, instructions, tools, skills,
  optional MCP servers, and a Harness.
- A Session is one recoverable execution conversation. It binds to an Agent
  version when created and records an append-only event history.
- An Environment defines the isolated execution context for sandbox-backed
  Sessions, including dependencies and networking policy.
- A Harness is the execution implementation behind an Agent. OMA supports
  Default OMA, Strands, and DeepAgents; OMA owns Session lifecycle, access
  control, event history, and platform resources.

## Resources and safety

- Skills are reusable instructions and supporting files. Use them for stable
  domain guidance.
- Memory Stores hold persistent task information across Sessions.
- MCP servers expose approved external tools and can restrict the available
  tool set.
- Vaults store credentials. Never put secrets in prompts, Skills, Memory,
  ordinary files, or sandbox environment variables.

## On-premise execution

- Quick Start uses the built-in local subprocess path for bounded local work.
- An isolated Environment is run by an environment-scoped sandbox-worker. Main
  Node durably assigns work; the worker leases it, provisions or attaches the
  sandbox, runs approved tools, sends heartbeats, and releases the lease.
- OpenShell and OpenSandbox are provider adapters behind the worker boundary.
  The runtime profile reports the actual provider and usable directories. Agents
  must use that profile and the attachment manifest rather than assume a fixed
  path or scan a broad filesystem root.
- A capability fingerprint protects an Environment from an incompatible worker
  image, policy, or runtime configuration. A stale heartbeat is liveness evidence
  and does not alone prove that a host process is dead. Interrupt fences active
  work and propagates cancellation; the event history records the result.

## Local Runtime

A Local Runtime is a user-registered local machine or daemon that runs an ACP
compatible local Agent process. It is distinct from an isolated sandbox-worker.
Quick Start, isolated Environments, and Local Runtimes are separate execution
choices; OMA does not silently fall back to Quick Start when a selected isolated
Environment is unavailable.

## Files and document handling

Uploaded files are mounted into the Session sandbox and read with local tools.
Use the attachment manifest once per logical file; a file ID is not a second
input. Built-in document capabilities cover PDF, Word, Excel, and PowerPoint.
Markdown, EML, and CSV use ordinary file tools. Do not rely on provider-native
model file parts because MIME support varies by model.

## Connections and presentation

MCP servers expose approved tools. Sensitive values belong in Vault and are
injected through the authorized outbound path, not placed in prompts or files.
CLI command secrets follow the same boundary and depend on the selected runtime
image and policy. Response renderers are optional presentation adapters; use an
enabled adapter with valid payload and readable Markdown fallback. Rendering is
separate from data analysis and Harness execution.

## Running and reviewing work

- A running Session may call a model or approved tools. It becomes idle when
  the turn completes and can be interrupted while running.
- Session events and model spans provide operational evidence.
- Evaluation Runs exercise an Agent against repeatable cases and preserve
  evidence for review and comparison.

Temporal is for genuinely durable, long-running, retryable, or multi-step work.
A bounded Ask OMA explanation or draft should use a direct restricted Session.

## Ask OMA and Agent Builder

Ask OMA is a restricted platform-owned Agent for public explanations and
authorized inspection, diagnosis, evaluation, and design guidance. It has no
general workspace, MCP, Vault, or external-action access. Business Builder turns
a brief or one requirement document into an editable Agent Package draft; the
user reviews it, validation runs, and publication requires explicit confirmation.

## Boundaries

Ask OMA can explain public platform behavior and guide safe configuration. It
does not claim access to workspace data, secrets, or unsupplied configuration.
Publishing, authorization changes, and external actions require explicit user
confirmation through the appropriate platform workflow.
