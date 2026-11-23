import { describe, expect, it } from "vitest";
import { sessionAttachmentManifestReminder } from "./platform-guidance";

describe("sessionAttachmentManifestReminder", () => {
  it("maps each file ID to the exact mounted path", () => {
    const reminder = sessionAttachmentManifestReminder([
      { fileId: "file-a", path: "/sandbox/session/uploads/a.csv", mediaType: "text/csv" },
      { fileId: "file-b", path: "/sandbox/session/uploads/b.csv", mediaType: "text/csv" },
    ]);

    expect(reminder?.text).toContain('"file_id":"file-a","path":"/sandbox/session/uploads/a.csv"');
    expect(reminder?.text).toContain('"file_id":"file-b","path":"/sandbox/session/uploads/b.csv"');
  });
});
