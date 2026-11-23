# Triage labels and execution states

OMA uses the upstream default triage names in local ticket metadata.

| Canonical role | Local `Status:` | Meaning |
| --- | --- | --- |
| `needs-triage` | `needs-triage` | Evaluate the incoming request. |
| `needs-info` | `needs-info` | Required information is missing. |
| `ready-for-agent` | `ready-for-agent` | Specified sufficiently for agent implementation. |
| `ready-for-human` | `ready-for-human` | Requires a human decision or implementation step. |
| `wontfix` | `wontfix` | Rejected with a recorded reason. |

Category roles map directly to `Category: bug` and `Category: enhancement`.
An implementation ticket has one category and one triage role. Generated,
approved implementation tickets start at `ready-for-agent`; do not triage them
again. Preserve upstream triage attribution when recording AI-generated triage.

Triage readiness does not mean that work has shipped. Implementation tickets
also have exactly one `Execution:` value:

| Value | Meaning |
| --- | --- |
| `todo` | Not started; dependency readiness is computed from `Blocked by`. |
| `in-progress` | Claimed by a named implementer/branch in the ticket comments. |
| `blocked` | Work stopped; record the blocker and next action. |
| `done` | Acceptance verified and evidence linked. |

Wayfinder decision tickets instead use `open`, `claimed`, and `resolved` in
`Status:`. See [issue-tracker.md](issue-tracker.md); do not mix the two models.
