# Decisions tool for OMA Agents

Category: enhancement
Status: ready-for-agent
Design confirmed: 2026-11-13

## Problem Statement

An OMA Agent can use a GPT-6-Luna deployment through a Responses-compatible Model Card. When the Agent needs a typed judgment, such as classifying text against a fixed set of options, its current model integration gives it no way to request that judgment through the deployment's Decisions endpoint. Operators need to declare which proxy deployments support Decisions and check both endpoints before using the tool.

## Solution

Add a built-in Decisions tool that an Agent can call when its resolved Model Card declares support. The main Agent model continues to use Responses. The tool sends explicitly supplied text and one question to the same deployment through its Decisions endpoint and returns the typed answer to the Agent. Operators can check Decisions connectivity separately from Responses connectivity.

## User Stories

1. As a Workspace Admin, I want to declare Decisions support on a Responses-compatible Model Card, so that Agents using that card can access the tool.
2. As a Workspace Admin, I want to use the deployment alias configured in LiteLLM, so that OMA does not depend on the alias matching an upstream model name.
3. As a Workspace Admin, I want older cards to default to Decisions disabled, so that existing Agents retain their current tool availability.
4. As a Workspace Admin, I want the Decisions capability to be available only for Responses-compatible cards, so that I can tell which connection format the feature supports.
5. As a Workspace Admin, I want separate Responses and Decisions probe results on creation, so that a working Responses endpoint does not mask a missing Decisions route.
6. As a Workspace Admin, I want Test Connection to check both interfaces for a card with Decisions enabled, so that I can verify the configured gateway.
7. As a Workspace Admin, I want to save a card after a failed Decisions probe, so that I can finish configuring the gateway separately.
8. As a Workspace Admin, I want a transient probe failure to leave my Decisions configuration intact, so that a diagnostic check does not change Agent tool availability.
9. As a Workspace Admin, I want changes to the provider, upstream model, or Base URL to clear the capability, so that I can review support for the new connection.
10. As a Workspace Admin, I want API key rotation to preserve the capability, so that I can maintain credentials without reconfiguring Agents.
11. As an Agent author, I want the tool to become available through the existing built-in toolset, so that I can use it without a separate Agent setting.
12. As an Agent author, I want the existing tool policy to let me disable the tool, so that I can keep it out of selected Agent versions.
13. As an Agent author, I want the existing confirmation policy to apply where supported by the harness, so that users can review a call before OMA sends the evidence.
14. As an Agent author, I want Decisions to use the exact Model Card selected for the Agent's main model, so that a different card in the Workspace cannot silently supply the deployment or credential.
15. As an Agent user, I want the Agent to invoke Decisions when the task calls for a typed judgment, so that ordinary turns can proceed without an additional model request.
16. As an Agent user, I want a predicate result with its probability, so that the Agent can use the result in its reasoning.
17. As an Agent user, I want a choice result with the selected option, option probabilities and confidence, so that the Agent can distinguish a clear result from a close call.
18. As an Agent author, I want the Agent to supply the question and options for each call, so that I can use the same tool for different tasks.
19. As an Agent user, I want only the text evidence explicitly submitted for the call to be sent, so that OMA does not automatically forward my Session history or attachments.
20. As an Agent user, I want the tool to report upstream refusals and failures as tool outcomes, so that the Agent can handle them within the Session.
21. As an Agent user, I want subsequent actions to follow their own permissions, so that a Decisions answer cannot authorize an action.
22. As an operator, I want calls to appear through the existing built-in tool events, so that I can inspect what happened using ordinary Session tooling.
23. As an SDK consumer, I want typed Model Card capability and probe support, so that I can configure and inspect this feature without a raw HTTP call.

## Implementation Decisions

- Target the on-premise Node Model Card and Agent Session paths. Treat Decisions support as a Model Card capability with a default of false, including for legacy cards with no value. Keep the existing provider identity and the Responses model contract.
- Allow the capability only for the canonical Responses-compatible provider. On updates that change the effective provider, upstream model or Base URL, clear the flag and require a subsequent explicit enablement for the new connection. An API key rotation on its own preserves the flag. Enforce these rules in the write contract used by API and internal callers.
- Extend Model Card create and explicit Test Connection to include a separate Decisions result when the capability is enabled. Use a small synthetic predicate and validate its typed answer. Preserve the existing generation result and the ability to save after a probe failure. Probe results are advisory and do not affect runtime registration.
- Register the built-in tool when the existing tool policy permits it, the Node runtime can execute it and the Agent's resolved primary Model Card declares the capability. Resolve it from the same binding used for generation. A Workspace's other cards and auxiliary model configuration do not supply a substitute deployment.
- Send the request server-side to the configured gateway's Decisions route using the card's connection settings, credential and resolved upstream model alias. Keep the credential out of tool arguments, results and the sandbox. The Agent supplies text evidence and one question per call. Support predicate and choice, with validated question text and bounded inputs and options.
- A Model Card may optionally declare a full Decisions API URL when a custom gateway does not expose the standard `<Base URL>/decisions` route. When unset, keep that standard route. The configured URL is used by both connectivity probes and runtime tool calls, while model, credentials, and headers continue to come from the same card.
- Reject Decisions URLs with URL userinfo, fragments, non-HTTP(S) schemes, or credential-like query parameter names so URL configuration cannot become a second credential channel or expose tokens in Model Card reads.
- Return a typed result and preserve the upstream distinction between option probabilities and confidence. Surface refusal, invalid responses and request failures as usable tool outcomes. The tool has no threshold, authorization or action execution responsibility.
- Reuse existing Agent tool configuration, permission and confirmation flows, including the applicable harness behavior. Emit ordinary built-in tool events. Operational diagnostics omit credentials and evidence text. Session tool event handling follows existing OMA rules.
- Extend the public Model Card REST and TypeScript SDK contracts together for capability reads and writes and distinct probe results. Preserve existing response semantics and authorization. Include generated type updates and an SDK changeset.
- Builder MCP decision is no tool change for this scope. The capability is administered through the Model Card surface, and invoking Decisions is an Agent runtime operation. Check existing Builder configuration, validation and discovery flows for compatibility before delivery.

## Testing Decisions

- Use two existing external entry points as the primary test seams. Exercise Model Card management through the TypeScript SDK against the actual Node HTTP routes with real storage and authorization. Exercise tool behavior through the Node Agent Session entry point with the real harness and tool policy. Substitute a deterministic upstream gateway at the HTTP boundary.
- At the Model Card entry point, verify legacy and new cards, provider validation, authorized and denied writes, independent probe results, nonblocking probe failures, capability reset on connection edits and preservation on key rotation. Check omitted and explicit capability values and existing SDK callers.
- At the Session entry point, cover a Responses-compatible card with the flag enabled, a card without it, and an Agent whose card lacks the capability while another Workspace card has it. Verify disable and confirmation policy, predicate and choice results, rejection of invalid input before an upstream call, refusals and errors, continued Session execution, and ordinary tool events. Inspect the upstream request to verify the configured alias, credentials and explicit evidence boundary.
- Use existing Responses model-card probe coverage, SDK discovery contract tests and artifact tool Session coverage as prior art. Check the Console's card create, edit and Test Connection behavior against the Node contract. Run affected type checks and SDK generated-type freshness checks during implementation.
- Verify representative existing and resumed Sessions, plus applicable background, delegated and evaluation-created Sessions that reuse model resolution or tool registration. Check that platform-owned Ask OMA, document extraction and Agent Package publication/testing keep their current behavior unless an existing execution path already uses an eligible user Agent. Check integrations and external runtimes for tool discovery or permission regressions. Record any excluded paths and the reason.
- Verify the actual LiteLLM-to-Azure path with synthetic evidence when an authorized deployment is available. Record this separately from deterministic gateway tests.

## Out of Scope

- Ask OMA intent classifier changes and other platform-owned uses of Decisions.
- Other Model Card providers, direct Azure authentication, a separate Decisions card binding, or automatic provider discovery.
- Batch questions, score and box questions, image evidence, and reusable administrator-authored question templates.
- Cloudflare parity and deployment to the user's Linux server.

## Further Notes

The capability applies to the configured gateway route and alias. Model naming alone cannot establish that a specific proxy exposes Decisions. The motivating setup is a Responses-compatible Model Card pointing to LiteLLM with an Azure OpenAI GPT-6-Luna deployment upstream.
