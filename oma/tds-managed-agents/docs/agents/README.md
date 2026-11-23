# Matt Pocock skills in OMA

OMA uses the official `mattpocock-skills@mattpocock` Codex plugin, with local
project configuration. Start with root `AGENTS.md` and `CONTEXT.md`.

| Guide | Purpose |
| --- | --- |
| [Workflow](workflow.md) | Choose a route, coordinate implementation/review, and resume work. |
| [Issue tracker](issue-tracker.md) | Local specs, tickets, dependencies, evidence and checkpoints. |
| [Triage labels](triage-labels.md) | Request readiness versus execution progress. |
| [Domain docs](domain.md) | Use OMA's existing `CONTEXT.md` and ADRs. |
| [Verification](verification.md) | Select on-premise checks and record acceptance evidence. |
| [Setup audit](setup-audit.md) | Installation provenance, impact analysis and verification results. |

## Daily entry points

Codex discovery reports qualified skill names such as
`mattpocock-skills:ask-matt`. Select the matching item in the skill picker; CLI
and compatible clients also accept `$` skill mentions, for example:

```text
$mattpocock-skills:ask-matt
Read the existing OMA context and work records, then recommend the next step.

$mattpocock-skills:grill-with-docs
Help me resolve the scope and acceptance conditions for <feature>.

$mattpocock-skills:implement-spec
Implement the approved spec at .scratch/<effort>/spec.md and its linked tickets.

$mattpocock-skills:retro
Review this session's evidence and suggest focused environment improvements.
```

In voice, name the effort, desired next step and whether you want discussion or
implementation. The host must support explicit skill selection for user-only
workflows. Voice does not change the plugin's invocation policy.

The project setup does not yet add a separate natural-language orchestration
skill. Original Matt workflows remain available individually, with their methods
and OMA's project configuration connected.

## Installation and maintenance

Use one installation source per host. The official plugin is preferable here:
it supplies the full declared skill set, keeps dependencies together and supports
upstream updates. Editable copies are useful when deliberately maintaining a
fork, but require manual updates and conflict handling.

On another development host, use the upstream commands:

```bash
codex plugin marketplace add mattpocock/skills
codex plugin add mattpocock-skills@mattpocock
```

Upstream documents startup updates. To explicitly refresh this marketplace and
install its current package, run:

```bash
codex plugin marketplace upgrade mattpocock
codex plugin add mattpocock-skills@mattpocock
codex plugin list --marketplace mattpocock --json
```

After an update, check discovery and upstream release notes, especially invocation
policies, dependencies and template changes. The setup audit records the inspected
baseline rather than claiming future updates have been validated. Keep OMA
adaptations in this repository; do not patch plugin-cache files.

Newly installed skills are available on the next turn. If the client still shows
the old list, refresh/restart it. A different host needs its own installation.
