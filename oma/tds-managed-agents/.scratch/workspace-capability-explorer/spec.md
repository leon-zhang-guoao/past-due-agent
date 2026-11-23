# Explore：Workspace 能力发现首页

Category: enhancement

Status: ready-for-agent

## Problem Statement

Console 首页目前主要展示 Workspace Readiness、资源数量和最近 Sessions，不能帮助成员理解现有 OMA 资源如何组合、团队如何使用它们，以及自己可以从哪个 Agent 开始。业务用户需要先理解 Agent、Skill、MCP 和 Environment 等概念，才可能找到可用方案，因而容易直接创建新 Agent 或放弃探索已有资源。

## Solution

将侧边栏 Dashboard 改名为 Explore，保留根路由。首页成为 workspace 资源使用和能力发现入口。成员从任务类别或 Ask OMA 开始，查找可尝试的 Agents、可用 Connectors、Custom Tools 和 Tool Execution Environments，查看团队如何使用这些资源的脱敏摘要，并直接试用或以现有 Agent 为起点继续构建。

能力推荐是帮助发现和复用资源的参考，不是精确认证。Agent 配置与资源绑定可作为任务匹配的依据；实际 Session 事件和脱敏任务摘要显示团队真实使用方式。使用频率说明资源被使用的情况，不声称任务质量或成功率。

管理员和成员使用同一首页，根据现有权限展示相应操作。管理员可以查看使用汇总及待处理的资源发现内容。Workspace Readiness 和 Preflight 放在 Workspace Settings 首页。首页移除 Workspace Resources 和 Recent Sessions，保留架构视频及 Showcases 入口。Ask OMA Activities 在首页保留个人近期活动摘要，并可进入完整个人活动历史。

## User Stories

1. As a non-technical Workspace member, I want to browse task categories, so that I can discover existing Agents without understanding OMA resource terminology.
2. As a Workspace member, I want to describe my task to Ask OMA, so that I can find relevant Agents and supporting resources.
3. As a Workspace member, I want recommendations to show why an Agent may fit, so that I can judge whether it is a useful starting point.
4. As a Workspace member, I want to see which existing Agents I can use, so that I can try or reuse them before creating a new Agent.
5. As a Workspace member, I want to see relevant Skills, MCP tools, Custom Tools, and Environments alongside an Agent, so that I understand what supports the suggested task.
6. As a Workspace member, I want to distinguish a discoverable Connector from one configured for an Agent, authorized, reachable, or observed in a Session, so that I know what is actually ready for use.
7. As a Workspace member, I want to see anonymized examples of how people used Workspace resources, so that I can learn from practical workflows.
8. As a Workspace member, I want to see which Agent, Skills, MCP tools, Custom Tools, and Environment were associated with an example, so that I can understand how the work was done.
9. As a Workspace member, I want to open a source Session when my current permissions allow it, so that I can inspect the original work behind an example.
10. As a Workspace member, I want to edit a suggested Starter prompt before creating a Session, so that I can adapt it to my task.
11. As a Workspace member, I want to start a Session directly with a recommended Agent and suitable Environment, so that I can try an existing capability immediately.
12. As a Workspace member, I want to use an existing Agent as the basis for a new draft when permitted, so that I can adapt existing work instead of starting from zero.
13. As a Workspace member, I want Ask OMA to report when no suitable capability or usable resource is found, so that I can decide whether to build or configure something.
14. As a Workspace member, I want to see recent personal Ask OMA Activities from the home page, so that I can resume or revisit an explanation without leaving the discovery surface.
15. As a Workspace member, I want to browse the retained architecture video and Showcases, so that I can learn through existing examples.
16. As a Workspace administrator, I want to see resource usage across the Workspace, so that I can understand which Agents, Skills, MCP systems, Custom Tools, and Environments are being adopted.
17. As a Workspace administrator, I want usage metrics to state their time window and counting method, so that I can interpret them correctly.
18. As a Workspace administrator, I want usage data to distinguish configured bindings from observed Session use, so that configuration is not presented as actual adoption.
19. As a Workspace administrator, I want to discover anonymized task patterns from existing Sessions, so that useful practices can reach more Workspace members.
20. As a Workspace administrator, I want the home page to show actions appropriate to my Workspace permissions, so that management controls are not confused with member discovery.
21. As a Workspace administrator, I want Workspace Readiness and Preflight in Workspace Settings, so that setup diagnostics live with configuration tasks.

## Implementation Decisions

- The Console navigation label becomes “Explore”; the root route remains stable. The page heading should explain that users can explore Workspace capabilities.
- The page is organized around member tasks, with task browsing and Ask OMA as primary entry points. Recommendations may include multiple Agents and explain relevant configuration signals and prerequisites.
- Recommendations are guidance, not certification. Configuration-derived fit, observed use, and any explicitly reviewed outcome must not be conflated. Session counts and tool-call counts describe usage, not quality.
- The discoverable Connectors Catalog, Agent MCP bindings, credential authorization, network reachability, and observed MCP calls represent distinct states. The page must use the underlying authorized state and label what it can actually establish.
- Session evidence may inform anonymized summaries of task type, resource combination, Environment category, output type, and available outcome signals. Raw prompt, file content, tool input, credentials, and user identity are not needed for the general discovery view. Source Session links remain subject to current Resource Access checks.
- Usage windows default to the last 30 days and allow 7-day, 90-day, and all-time views. Counts show sample size. Agent use is based on Sessions associated with that Agent. Skill and MCP usage are based on observed runtime events where available; where only binding data exists, label it as a binding count. Do not infer success rates from usage volume.
- Members and administrators share the Explore page structure. Administrator-only usage and maintenance controls follow existing Workspace Role and Resource Access rules.
- Workspace Readiness and Preflight move to Workspace Settings. The Explore page removes Workspace Resources and Recent Sessions and retains the architecture video and Showcases entry.
- Ask OMA Activities remains a personal history. Explore may show a compact current-user summary and link to the existing full history.
- Starting a Session uses existing authorized Agent, Environment, and Session creation flows. Using an Agent as a draft baseline follows existing Agent version and edit permissions.
- New persistent public REST contracts, if required, must have matching TypeScript SDK support. Assess Builder MCP separately. Operator MCP remains the Session collaboration surface.
- Target the on-premise `apps/main-node` path. This spec does not imply Cloudflare parity.

## Testing Decisions

- Tests should assert externally visible behavior through the Console and authenticated on-premise HTTP routes, not private component structure or implementation helpers.
- Console coverage should verify the Explore label and landing page, task and Ask OMA entry points, relevant recommendations, Session creation or authorized Agent reuse, role-specific controls, personal Ask OMA Activities, retained video and Showcases, and removed Workspace Resources and Recent Sessions sections.
- API and service coverage should use production-relevant authorization and storage boundaries for Workspace resource visibility, Agent/Environment selection, Session-derived usage data, and Connector state. Mock external model providers only where needed for deterministic behavior.
- Usage cases should cover Agent Session counts, actual MCP tool calls, custom-tool events where supported, Skills that are bound versus demonstrably materialized or used, empty periods, time-window boundaries, and small sample counts.
- Privacy-shaped output should be tested with representative Session events containing user identifiers, prompt content, file names, tool inputs, and credential-like values. The public summary must omit source text and secrets while retaining useful task and resource context.
- Verify source Session links under workspace and private visibility, changed permissions, and deleted or unavailable source evidence.
- Settings coverage should verify Readiness and Preflight at Workspace Settings and absence from Explore.
- Similar prior art includes Console Dashboard, Ask OMA Activities, Session event/trajectory, Skills catalog, Connector catalog, Workspace authorization, and Session creation tests.
- If REST changes, include the required SDK contract review and actual Node HTTP verification. Record the Builder MCP impact decision. Run the relevant Console and main-node checks during implementation, plus a real user-path verification where feasible.

## Out of Scope

- Certifying general Agent capabilities, computing an Agent quality score, or inferring task success from usage counts.
- Requiring administrators to review and publish every Session-derived example.
- Automatically creating or editing Agents, changing their bindings, or authorizing Connectors as part of recommendation.
- Replacing the existing Connectors Catalog, Agent, Session, Skills, Files, Environment, Vault, or Ask OMA Activities pages.
- Rebuilding a general-purpose evaluation system or Scheduler solely for this page.
- Cloudflare parity, production deployment, or data migration.

## Further Notes

- A prior Business Agent Builder effort already covers Builder recommendations, Agent reuse, Session evidence for improvement, and a later manual capability-review/publishing path. This Explore effort focuses on the shared home page and Workspace-wide resource usage/discovery. Avoid duplicating its Builder workflows. Reconcile overlapping future scope before implementation tickets begin.
- Current Dashboard implementation includes Readiness, Workspace Resources, an architecture video, Showcases, and Recent Sessions. Ask OMA Activities is currently a personal history page.
- On-premise scheduled job support is not established by the existing self-host feature matrix. Scheduled refresh is not an acceptance dependency for the initial Explore surface.
- Success means members can discover a relevant existing resource and begin or reuse it, and Workspace usage data helps administrators understand adoption. Traffic alone is not proof of usefulness.

## Post-deployment UX refinement (2026-11-21)

Following review of the deployed desktop Explore page:

- Make Ask OMA the single task-discovery entry point; place category filters and available Agent cards immediately after it.
- Move direct Agent filtering into the Available to try section, where it serves as catalog filtering rather than a second task-discovery surface.
- Present Ask OMA Activities in a right-side desktop drawer from Explore and remove its Advanced sidebar entry. Keep the existing route available for saved links.
- Use concise Agent cards with configuration details collapsed, six initial results, and an explicit show-more action.
- Replace narrow text-only usage lists with per-resource horizontal rankings, keeping each metric's unit and evidence label distinct.
- Widen the content measure on large desktops while retaining a centered readable layout. OMA's current supported interface scope is desktop.

## Activities drawer correction (2026-11-21)

The deployed drawer was constrained by the generic Dialog component's small-screen maximum width and rendered activity controls with generic muted tokens. Give the desktop drawer a wide explicit maximum and use OMA background, border, brand, danger, and text tokens throughout the embedded history interface.
