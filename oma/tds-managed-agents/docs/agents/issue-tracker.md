# Issue tracker: Local Markdown

The maintainer selected local Markdown for OMA's engineering specs and tickets.
The Git remote is a source repository, not an instruction to create GitHub Issues.

## Storage and lookup

- One effort per directory: `.scratch/<effort-slug>/`.
- Spec: `.scratch/<effort-slug>/spec.md`.
- Implementation tickets: `.scratch/<effort-slug>/issues/NN-<slug>.md`, one file
  per ticket, numbered from `01` in dependency order.
- Optional checkpoint: `.scratch/<effort-slug>/checkpoint.md`.
- Verification evidence: `.scratch/<effort-slug>/evidence.md`.
- Append decisions or feedback to a ticket under `## Comments`; link durable
  architectural decisions to `docs/adr/`.

"Publish to the tracker" means write these files. "Fetch a ticket" means read
the full file and its comments. A bare `01` is only unambiguous within a named
effort; otherwise resolve the effort with the user. Prefer full ticket paths.
External reports may be linked as sources; do not mirror them as a second
independently managed task list. External PRs are not a triage intake surface.

Keep specs, decisions, tickets, concise checkpoints and evidence summaries
versionable in Git. `.scratch/` must not be ignored for this tracker. Commit the
relevant records with the work when committing is within the task's scope.
Keep credentials, private session transcripts, large logs and generated media
out of these files; link appropriate evidence instead.

## Implementation ticket contract

```markdown
# 01: <End-to-end behavior>

Category: enhancement
Status: ready-for-agent
Execution: todo
Blocked by: None
Spec: ../spec.md

## What to build
<A narrow, independently verifiable user-visible behavior.>

## Acceptance criteria
- [ ] <Observable acceptance condition.>

## Verification
<Agreed test boundary, relevant entry point and evidence links.>

## Comments
```

Use `bug` or `enhancement` as the category. `Status` is the triage role;
`Execution` tracks delivery separately, as defined in
[triage-labels.md](triage-labels.md). `Blocked by` lists ticket numbers/paths or
`None`. A dependency is satisfied only when its execution is `done` and its
acceptance evidence exists. Work the ready frontier; do not start blocked work.

To close an implementation ticket, satisfy the criteria, link the evidence and
set `Execution: done`. A merge alone is insufficient. Close a parent spec only
after integrated acceptance succeeds; `to-tickets` does not close its parent.

## Wayfinding

Wayfinding resolves questions before implementation. Keep its decision tickets
separate from implementation tickets, preferably under a distinct effort slug.

- Map: `.scratch/<effort>/map.md`, with Notes, Decisions-so-far and Fog.
- Decision tickets: `.scratch/<effort>/issues/NN-<slug>.md`.
- `Type:` is `research`, `prototype`, `grilling`, or `task`.
- A new ticket has `Status: open`; claiming it sets `Status: claimed` before
  work; resolving it sets `Status: resolved` and records an `## Answer`.
- `Blocked by:` names decision tickets that must be `resolved` first.
- The frontier consists of open, unclaimed tickets with resolved blockers.
- On resolution, append the decision and a ticket link to the map.

These decision statuses are distinct from implementation triage/execution states.
When the route becomes clear, reference the decisions from a spec and create
implementation tickets; do not reinterpret decision tickets as completed code.

## Recovery

The checkpoint links the current spec revision, decisions, tickets, branch/commit,
unfinished working-tree changes, verification evidence, authorized scope and next
action. It points to ticket state rather than copying another full task table.
On resume, verify these pointers against Git and actual artifacts. Preserve
unrelated dirty files and reconcile stale claims before reassigning a ticket.
