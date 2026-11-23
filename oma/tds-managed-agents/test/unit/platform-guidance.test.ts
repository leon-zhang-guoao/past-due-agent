import { describe, expect, it } from "vitest";
import {
  composeSystemPrompt,
  sessionAttachmentManifestReminder,
} from "../../apps/agent/src/harness/platform-guidance";

describe("session attachment guidance", () => {
  it("gives a harness exact mounted paths without broad filesystem discovery", () => {
    const reminder = sessionAttachmentManifestReminder([
      { path: "/sandbox/session/uploads/sales.csv", mediaType: "text/csv" },
      { path: "/sandbox/session/resources/policy.docx", mediaType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" },
    ]);

    expect(reminder).toEqual({
      source: "session_attachments",
      text: expect.stringContaining('"path":"/sandbox/session/uploads/sales.csv"'),
    });
    const prompt = composeSystemPrompt("Analyze files", [reminder!]);
    expect(prompt).toContain("do not glob `/`, `/mnt`, or broad directories");
    expect(prompt).toContain('"path":"/sandbox/session/resources/policy.docx"');
  });

  it("does not add a session attachment source when no files are mounted", () => {
    expect(sessionAttachmentManifestReminder([])).toBeNull();
  });
});
