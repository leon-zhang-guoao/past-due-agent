# Context

## Agent Collaboration

**Builder MCP**: OMA's agent-building surface for configuring, validating, publishing, and maintaining Agents and their reusable configuration. It is distinct from collaborating with a running Agent.
_Avoid_: Agent Operator, execution client.

**Operator MCP**: OMA's general collaboration surface through which external clients discover Agents, work with their Sessions, resolve pending actions, and retrieve progress and results.
_Avoid_: deployment verification MCP, Agent Builder.

**Agent Session**: A conversation bound to one concrete Agent version and its configuration snapshot. A completed conversational turn does not establish that related background work succeeded.
_Avoid_: verification run, workflow run.

**Session Branch**: A new Agent Session derived from a completed response in a source Session. It carries the source conversation through that response, records the source Session and response, and continues independently with the same concrete Agent version and Environment snapshot.
_Avoid_: cloned Session, fork (when the product operation is meant).

**Deployment Verification Run**: One evidence-backed evaluation of a particular deployed software or configuration candidate against a frozen verification plan and intent revision. It is a scenario execution, not an Operator MCP operation or an Agent Deployment evaluation.
_Avoid_: Agent Evaluation Run, Session, production approval.

**Repair Work Item**: A traceable defect or correction request that connects failed verification evidence to a responsible developer and subsequent candidate versions. Its workflow may be managed in Jira without changing OMA's verification facts.
_Avoid_: agent message, verification verdict.

## Deployment Focus

- OMA's product and implementation focus is the on-premise Node host: `apps/main-node`.
- Design, implementation, tests, and acceptance criteria default to `main-node`; do not add Cloudflare `apps/main` work or parity requirements by default.
- When a behavior differs between execution hosts, inspect and change the on-premise `main-node` path first (including its worker/runtime wiring). A Cloudflare `SessionDO` implementation alone is not evidence that the on-premise deployment is fixed.
- Default verification must use the on-premise main-node execution path and its sandbox worker. Treat Cloudflare Workers/Vitest failures as out of scope unless Cloudflare support is explicitly requested.
- Treat Cloudflare `apps/main` only as a reference or migration source when it already contains a useful capability that `main-node` lacks.
- Any Cloudflare work requires an explicit request. It is not an implied deliverable of an OMA feature.

## Sandbox DNS

**DNS Profile**: An administrator-defined identity and resolution expectations for enterprise sandbox DNS, with a primary or standby role. It does not grant permission to connect to the services whose names it resolves.
_Avoid_: network policy, resolver mount.

**DNS Profile Binding**: The concrete deployment, profile and revision recorded for a sandbox. Environments inherit the organization's active enterprise DNS requirement.
_Avoid_: latest DNS, session DNS override.

**Provider Deployment**: The administrator-controlled sandbox execution installation whose network and resolution configuration are shared by its workloads. It is distinct from an OMA worker process or a workload image.
_Avoid_: worker (when the execution installation is meant).

**DNS Observation**: Evidence of a sandbox's resolution behavior at a recorded time and under a specific DNS Profile Binding. It does not prove complete network-policy enforcement or resolver provenance by itself.
_Avoid_: network verified, DNS applied (when only a successful query is observed).

## Skills

- `skill definition` / `skill registry`: the canonical skill metadata, versioning, and availability managed by the OMA platform.
- `skill runtime`: the per-session application of a skill by the harness, including prompt assembly and any sandbox-side materialization needed for the session.
- `prompt-only skill`: a skill whose value is carried only as prompt context.
- `reference-backed skill`: a skill whose source content may be resolved from stored references and materialized for runtime use when needed.

## Connectors Catalog and Recommendations

**Connectors Catalog**: The user-facing directory of built-in and registered custom MCP server entries a principal may discover. Users can browse and search this catalog independently of whether their requirements are clear or match a recommendation. The underlying registry remains the MCP Registry; discovery does not imply agent configuration, credential authorization or live connectivity.
_Avoid_: connected systems, authorized connections (when only catalog discovery is meant).

**Connection Recommendation**: An advisory suggestion from a principal's discoverable Connectors Catalog based on the systems and data relevant to the current requirements. Recommendation relevance does not restrict catalog visibility or establish credential authorization or live connectivity.
_Avoid_: catalog access filter, verified connection (when only a recommendation is meant).

## API Key and Session Authorization

- `Workspace Principal`: an object entity to which a Workspace Role is assigned. OMA has two kinds: a User Account and an API Key. _Avoid_: resource, owner.
- `User Account`: a human Workspace Principal authenticated through SSO.
- `API Key`: a non-human Workspace Principal representing one third-party Application. Its assigned Workspace Role, rather than its creator's role, authorizes requests.
- `API Key creator`: the admin/owner User Account that created a key. This is audit provenance only; it is not the API Key's authorization subject.
- `Application owner`: the person accountable for a third-party Application's business need. They may request a key but are not necessarily its creator or authorization subject.

## Workspace Capability and Resource Access

- `Workspace Entitlement`: an organization-level grant that makes a resource class or advanced OMA capability available to one Workspace. When absent or disabled, the resource class is unavailable to every Workspace member. _Avoid_: deployment capability, user permission.
- `Resource Access`: the authorization decision for a principal's action on one concrete resource after its Workspace Entitlement is enabled. It combines Workspace Role, resource ownership, and resource visibility. _Avoid_: feature flag.
- `Resource Visibility`: whether a concrete resource is `private` or `workspace` within its Workspace. It does not itself grant a user the right to create, update, delete, or manage the resource.
- `Workspace Role`: one of the fixed permission bundles `member`, `operator`, `admin`, or `owner`, assigned to a Workspace Principal. _Avoid_: permission, visibility.
- `Permission`: an allowed action on a resource type, such as `read`, `create`, `update`, `delete`, `use`, or `manage`. `create` creates a new resource of that type; `use` references an existing resource as an input to an execution without changing that resource itself. A Workspace Role grants Permissions; visibility determines the resources to which an otherwise allowed Permission applies. _Avoid_: allowlist.
- `Resource Scope`: the concrete set of resources selected by visibility and ownership for a Permission check. `private` selects the owner's resources; `workspace` selects shared resources; admin/owner override the normal scope restriction.
- `Resource Owner`: the Workspace Principal recorded as owning a resource. Subject to the principal's Workspace Role, the Resource Owner automatically has lifecycle actions (`read`, `update`, `delete`, and `use`) on that resource; no second grant is required. Sharing a resource does not transfer ownership.
- `Resource Binding`: a stored reference from an Agent or Session to an existing resource. Binding requires the configuring principal to have `use` on the referenced resource. Thereafter the runtime may use the bound resource within that Agent or Session; an end user needs `use` on the Agent or Session, not independent direct access to every bound dependency.
- `Session Configuration`: a Session's Agent version and resource bindings. The Agent version is fixed at creation; supported resource attachment APIs can change Files and Memory Store bindings, with authorization checked for each change.
- `Session Lifecycle Action`: a standard resource action applied to a Session. `update` currently covers its name and archive-state maintenance; `delete` removes it. `rename` is not a separate Permission.
- `Memory Store Binding`: a Session Configuration reference to a Memory Store with an explicit `read_only` or `read_write` mode. It is not an Agent binding; individual Memories inherit their Store's access boundary.
- `Super Admin`: an organization-level administrator, currently identified by `OMA_SUPER_ADMIN_EMAILS`, who manages Workspace Entitlements for every Workspace. It is distinct from a Workspace `owner` or `admin`.
- `Experimental Resource`: a resource class whose Workspace Entitlement is disabled by default and which is presented only under the Console's `Experimental` group when enabled. _Avoid_: advanced resource.
- `Effective Principal`: the Workspace Principal whose assigned Workspace Role authorizes a request. For an SSO request it is the signed-in User Account; for an API-key request it is the API Key itself. _Avoid_: API key creator, API key owner.
- `Legacy Resource`: a resource that existed before Resource Visibility and Resource Owner were introduced. It remains reachable under compatibility rules only until its owner and visibility have been resolved.
- `Ownership Backfill`: the deterministic migration that derives a Legacy Resource's Resource Owner from its recorded creator or authenticated creating principal. Records without a trustworthy principal are explicitly classified as unresolved; they are never silently assigned to an arbitrary current user.
- `Migration Compatibility Window`: the bounded rollout period before Resource Access enforcement. Legacy rules remain authoritative in legacy and shadow modes; shadow decisions describe access that enforcement would deny, rather than silently changing existing access.

## Deterministic Workflow Capabilities

- `Workflow Capability`: a versioned, schema-bound business capability that an Agent may use. It has a stable input/output contract independent of its orchestration implementation. _Avoid_: NiFi flow, tool (when the catalogued business capability is meant).
- `Orchestration Provider`: the runtime adapter that starts and completes a Workflow Capability run. It translates OMA's capability contract into a concrete orchestration implementation. _Avoid_: scheduler, workflow engine (when the provider role is meant).
- `OMA-native NiFi Workflow`: a NiFi flow intentionally authored, validated, and published to implement one Workflow Capability through the NiFi Orchestration Provider. It is not an arbitrary existing NiFi flow. _Avoid_: registered NiFi flow, legacy flow.
- `Capability Binding`: the versioned grant that exposes a specific Workflow Capability operation as a named tool to a specific Agent Deployment, including its authorization and invocation policy. _Avoid_: tool binding, workflow permission.
- `Workflow Run`: one idempotent invocation of a Workflow Capability, with an OMA-owned business lifecycle and a provider-owned execution. _Avoid_: FlowFile, session (when the cross-platform capability invocation is meant).

## Temporal Workflow Boundary (On-Prem)

- `workflow-temporal-worker` is an independently deployed execution-plane process. It owns the Temporal SDK Worker, task-queue polling, registration of code-defined Workflow/Activity implementations, and deployment-local execution configuration.
- `workflow-temporal-worker` owns `OMA_WORKFLOW_AGENT_BINDINGS`: a complete JSON map of deployed `workflow_type` to OMA **Agent ID** (never Agent name), held in its systemd instance env file. It may share one `OMA_WORKFLOW_ENVIRONMENT_ID` across definitions.
- A Temporal Workflow resolves that mapping once through its first Activity. The returned Agent ID is recorded in Temporal Event History and is then reused for every OMA Session in that Run. A subsequent Worker config change applies only to newly started Runs.
- OMA Platform / `main-node` owns the public product surface: authentication and authorization, Catalog visibility, Run creation/cancel/approval APIs, the OMA Run projection, Agent/Environment records, Session creation API, audit, and evaluation. It starts a catalogued Temporal Workflow but does not own Worker-local Agent deployment bindings.
- OMA Platform does not execute Agent Loops, Sandbox/Vault/ACP operations, or duplicate Temporal Workflow History, timers, retries, signals, child workflows, and durable recovery. Those are respectively OMA session execution and Temporal orchestration concerns.
- The Worker uses OMA's public API only. It does not access `main-node` storage or Temporal Server internals. Console and FlowX are OMA clients and never call Temporal directly.
- `Workflow Catalog` is an independent experimental definition/deployment surface, not part of `Workflow Runs`. Catalog starts a Run and then navigates to its Run detail; `Workflow Runs` is solely the operational view for existing instances.

## Eval Assurance

- `Agent Deployment`: the immutable, evaluated configuration consisting of an agent version plus its system prompt, skill runtime inputs, tool policy, MCP topology, harness, model/model card, environment, and sandbox capability fingerprint. _Avoid_: agent (when the complete runtime configuration is meant).
- `Capability Suite`: a versioned set of representative scenarios and verifiable success, safety, and performance constraints for one declared Agent capability. _Avoid_: benchmark (when it refers to a business capability contract).
- `Assurance Policy`: a versioned decision rule that turns the evidence from an Evaluation Run into an eligibility decision. _Avoid_: pass rate (when multiple dimensions and thresholds are involved).
- `Evaluation Run`: an execution of one Agent Deployment against one Capability Suite under one Assurance Policy. It is evidence collection, not the decision itself.
- `Trial`: one planned, statistically independent observation of a Capability Suite scenario. A Trial may require multiple execution Attempts when dependency or platform failures are retryable.
- `Trial Attempt`: one concrete Session execution belonging to a Trial. Attempts preserve operational failure evidence but do not independently increase the statistical sample size.
- `Trial Outcome`: the attributed outcome of one independent execution of a Capability Suite scenario. Its failure attribution is one of capability, dependency, or platform failure.
- `Score Artifact`: an immutable, versioned scoring result with its evidence and provenance. It may be appended by rescoring without changing the original trajectory.
- `Scan Finding`: an independently produced observation about a trajectory (for example prompt injection, policy bypass, or reward hacking). It is not itself a task-success score.
- `Assurance Report`: the decision-ready summary of an Evaluation Run across effectiveness, reliability, operational health, performance, and trustworthiness.
- `Promotion Decision`: the versioned Assurance Policy's conclusion for an Assurance Report: eligible, ineligible, or insufficient evidence. It does not by itself deploy or mutate an Agent.

## Continual Agent Improvement

- `Continual Agent Improvement`: the governed process that turns production evidence into proposed changes, evaluates those changes as immutable Agent Deployments, and promotes approved changes for future Sessions. _Avoid_: self-improving agent, continual harness (when the platform capability is meant).
- `Session Experience`: a compact, evidence-linked interpretation of one Session's useful outcome, failure, feedback, or repeated behavior. It is derived from the event log and trajectory; it is not a copy of either. _Avoid_: event, trajectory, memory.
- `Improvement Signal`: evidence that an Agent Deployment may benefit from a change, derived from one or more Session Experiences, Evaluation Runs, or explicit human feedback. It is not itself a proposed change. _Avoid_: insight, reflection result.
- `Improvement Proposal`: a versioned, reviewable hypothesis linking evidence to a precise change in one or more evolvable assets and defining how the change will be evaluated. It never mutates the active Agent Deployment directly. _Avoid_: refinement, patch.
- `Candidate Agent Deployment`: an immutable Agent Deployment assembled to evaluate an Improvement Proposal and unavailable to ordinary production Sessions until promoted. _Avoid_: draft agent, mutable candidate branch.
- `Deployment Promotion`: the governed act that makes an eligible Candidate Agent Deployment available to future production Sessions. It is distinct from a Promotion Decision, which records eligibility but performs no deployment change. _Avoid_: agent update, eval pass.

## Managed Memory

- `Managed Memory Lifecycle`: the governed lifecycle that captures Session Experience, proposes durable knowledge, validates and consolidates it, retrieves it for relevant future Sessions, and revises or expires it from later evidence. _Avoid_: memory CRUD, Dream.
- `Memory Candidate`: a proposed cross-session knowledge item with provenance, scope, confidence, and validation state. It does not affect Agent behavior until accepted. _Avoid_: memory, Dream output.
- `Durable Agent Memory`: accepted cross-session knowledge available to the runtime under a Memory Policy, with provenance and version history. _Avoid_: Memory Store file, raw session summary.
- `Memory Policy`: the versioned rules governing capture triggers, scope, acceptance, conflict resolution, retrieval, injection, retention, and expiry for Durable Agent Memory. _Avoid_: Dream instructions, memory prompt.

## Codex Autonomous Engineering Loop

**Campaign**:
一次有明确目标、预算、验收条件和终止状态的自治工程工作。Campaign 可以跨越多次 Codex 执行、本地验证和 TEST 部署，但不能扩展到 PROD。
_Avoid_: Job, run, task

**Iteration**:
Campaign 内一次“获取证据、修改、验证”的闭环尝试。Iteration 结束时必须产生验证结果或明确的阻塞原因。
_Avoid_: Turn, retry

**Usage Gate**:
在发起 Codex 调用前，根据人工反馈、已观测 usage、预估消耗和保留额度决定运行、降级、暂停或请求批准的决策点。
_Avoid_: Token check, quota check

**Approval Gate**:
Campaign 状态机中只有人能够解除的决策点，用于风险、权限、usage 或验收标准变化。
_Avoid_: Confirmation, prompt

**Test Candidate**:
已在规定 TEST 表面完成验证并附有证据、等待人最终 review 的版本。它不是 release，也不代表可以部署到 PROD。
_Avoid_: Release candidate, build

**Evidence Bundle**:
Campaign 产生的可审计证据集合，包括基线失败、修改、验证结果、TEST 部署、未覆盖风险和恢复信息。
_Avoid_: Log bundle, report
