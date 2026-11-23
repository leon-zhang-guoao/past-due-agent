# OMA Architecture and Design

## Durable boundaries

The Session event log is the durable record of user input, Agent output, tool
activity, model spans, lifecycle, and errors. Harnesses are replaceable loop
implementations; they do not own the platform Session log. Environments isolate
execution; workers and provider adapters isolate sandbox mechanics from Main
Node. Vault and MCP proxy boundaries isolate credentials from agents.

## Direct execution and Temporal

A bounded request should run as a direct restricted Session. Temporal is a
durable orchestration layer for genuinely long-running, retryable, signal-driven,
or multi-step work where recovery matters. It should not be introduced merely
because the platform has a Temporal worker. A workflow may create or coordinate
Sessions, but Session events remain the operational evidence.

## Ask OMA capability model

Ask OMA is a platform-owned restricted Agent, not a normal user Agent. Its read
capability can explain public knowledge and inspect explicitly authorized
evidence. Design creates a draft, validate checks it, test creates a restricted
test, and publish requires explicit confirmation. Routing may use model-proposed
intent, but execution mode and permission boundaries remain platform policy.

## Extension principles

New Harnesses may differ in loop behavior. New renderers may differ in payload
schema. New worker providers may differ in sandbox implementation. The stable
contracts are typed Sessions/events, resource manifests, authorization, runtime
profiles, and safe fallbacks. Public Knowledge documents only those stable,
reviewed contracts.
