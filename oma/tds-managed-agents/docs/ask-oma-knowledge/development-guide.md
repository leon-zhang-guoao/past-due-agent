# OMA Development Guide

## Agent and Harness boundary

An Agent is declarative configuration. A Harness implements the model/tool loop
and may provide harness-specific behavior. OMA supplies the constructed tool
surface, resource mounting, Session lifecycle, event persistence, authorization,
and recovery boundary. A custom Harness must broadcast typed Agent events and
honor the supplied tools and runtime context.

## Resource handling

Files, Skills, and Memory Stores are Session resources. Files are mounted for
local processing and identified by an attachment manifest. The model should not
receive a native file part merely because a file was uploaded; model MIME
support differs. The agent uses bash/read/glob/grep or the relevant built-in
document Skill and reports limitations honestly.

MCP tools are constructed from the Agent's server configuration and allowlist.
Vault credentials are resolved at the authorized outbound boundary. They are
not passed into a sandbox or model context. Custom tools pause for an external
result and must not be confused with MCP tools.

## Testing

Use focused unit tests for resource manifests, tool boundaries, renderer
validation, and recovery. Use Evaluation Plans for repeatable behavior: define
the prompt, fixture, assertions, expected tool use, and evidence. Treat an
inconclusive result as missing capability or evidence, not as success.
