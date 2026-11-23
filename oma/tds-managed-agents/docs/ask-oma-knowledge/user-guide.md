# OMA User Guide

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
   Agent response, events, tool calls, and output files. `idle` means the turn
   has finished; `running` means it is still executing.

Use a representative, low-risk task to check the Agent before relying on it for
important work.

## Create and use a custom Skill

1. Open **Skills** and select **New skill**.
2. Upload a `.zip` containing `SKILL.md` at the archive root or inside one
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
Workspace administrator when an action is unavailable.
