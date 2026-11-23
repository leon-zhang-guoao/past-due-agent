// Platform guidance appended to every agent's system prompt. Single source
// of truth — both CF SessionDO and the self-host Node main read these.
// Keep additions surgical: every line is sent on every turn for every
// agent, so it sits on the prompt-cache prefix path. Don't expand without
// proportional benefit.

export const authenticatedCommandGuidance =
  "For commands that may require authentication, prefer issuing a single command instead of a chained shell command. If an authenticated chained command fails, retry with a simpler single-command form.";

// Loop-stop guidance: prod incidents have shown agents retrying the same
// failing tool call indefinitely when an upstream credential is missing or
// an external API is down. Cap retries explicitly and require a structured
// failure report so the human (or calling system) can intervene.
export const loopStopGuidance =
  "If the same tool call fails three times in a row with substantively the same error, stop retrying. Report (a) what you were trying to do, (b) the exact error, and (c) what you would need to make progress (a missing credential, a corrected input, an upstream service to recover), then end the turn instead of looping.";

// Normal work belongs in the provider's workspace. A session-output mount is
// optional and must be explicitly advertised by the sandbox runtime; asking
// every agent to probe it is both wasteful and wrong for external providers.
export const workspaceGuidance =
  "Use the sandbox workspace for ordinary reads, writes, searches, and temporary files. Do not probe `/mnt/session/outputs/` unless the session explicitly tells you that downloadable outputs are supported. The workspace and mounted skill paths are supplied by the sandbox runtime.";

export const sessionUploadsGuidance =
  "Files attached to this session are mounted in the sandbox workspace. When the platform supplies a session-attachments source, use only the listed absolute paths directly. Do not search filesystem root or `/mnt` for attachments. If no attachment source is supplied, restrict any discovery to the runtime-provided workspace.";

export const skillMaterializationGuidance =
  "When a skill is available, use its routing summary to decide whether it applies. If it applies, read the skill's SKILL.md entrypoint from the sandbox before following it. Mounted skill files are runtime instructions available to you through the standard file tools; they are not hidden chain-of-thought. You may inspect their paths and read them to perform the task, but do not dump full raw skill contents to the user unless they explicitly ask for debugging. If SKILL.md references additional skill files that are missing, use `materialize_skill_assets` with the skill id and relative paths, then read the materialized files with the standard file tools.";

export const platformGuidance =
  `${authenticatedCommandGuidance}\n\n${loopStopGuidance}\n\n${workspaceGuidance}\n\n${sessionUploadsGuidance}\n\n${skillMaterializationGuidance}`;

/** Added only when the turn actually exposes the presentation tool. */
export const responsePresentationGuidance =
  "When the answer contains chart-ready data, consider present_response_blocks without waiting for a separate render request. Use a line chart for time trends, bars for category comparisons, a pie chart only for a small set of nonnegative parts of one whole, a sortable table for exact records, and Mermaid for processes or relationships. Prefer one clear visual per distinct insight over a dashboard of redundant charts. Copy plotted values from the available evidence; do not invent categories, values, or totals. Check that every chart field exists in its rows and that units, labels, and fallback Markdown agree with the data. If the data is too sparse or uncertain, answer in Markdown.";

/**
 * Compose agent.system + platform guidance + optional platform reminders
 * (skills / memory_prompts / appendable_prompts).
 *
 * Reminders are appended to the system prompt instead of broadcast as
 * `<system-reminder>` user.message events. The legacy approach
 * leaked the raw skill bodies into the visible conversation feed and
 * the event log — operators correctly objected that skill content is
 * static-per-session context and belongs in the system prompt where
 * Claude already knows to treat it as such.
 *
 * Each reminder is wrapped in an XML-ish `<source name="…">…</source>`
 * block so the model still has a structural cue about where each chunk
 * came from (matching Anthropic's scratchpad / source convention) and so
 * downstream consumers can grep the prompt for a specific skill.
 *
 * If the agent has no system prompt of its own AND no reminders, the
 * guidance alone becomes the system prompt.
 */
export function composeSystemPrompt(
  rawSystemPrompt: string | null | undefined,
  reminders?: ReadonlyArray<{ source: string; text: string }>,
): string {
  const raw = rawSystemPrompt ?? "";
  const base = raw ? `${raw}\n\n${platformGuidance}` : platformGuidance;
  if (!reminders?.length) return base;
  const blocks = reminders
    .map((r) => `<source name="${r.source}">\n${r.text}\n</source>`)
    .join("\n\n");
  return `${base}\n\n${blocks}`;
}

export interface SessionAttachmentPromptEntry {
  fileId?: string;
  path: string;
  mediaType: string;
}

/**
 * Creates platform-owned context for files already mounted into this session.
 * File names are intentionally omitted. Stable file IDs let the model map
 * message attachments to exact paths without trusting file-name text.
 */
export function sessionAttachmentManifestReminder(
  entries: readonly SessionAttachmentPromptEntry[],
): { source: string; text: string } | null {
  if (entries.length === 0) return null;
  const inventory = entries.map(({ fileId, path, mediaType }) => ({
    ...(fileId ? { file_id: fileId } : {}),
    path,
    media_type: mediaType,
  }));
  return {
    source: "session_attachments",
    text:
      "The following attachments are already mounted for this session. " +
      "Use these exact paths with read, bash, or other file tools; do not glob `/`, `/mnt`, or broad directories to find them.\n" +
      JSON.stringify(inventory),
  };
}
