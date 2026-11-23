import { describe, expect, it } from "vitest";
import { isAskOmaBuilderDocument } from "../src/lib/ask-oma-builder-documents.js";
import { resolveSkills } from "@open-managed-agents/agent/harness/skills";

describe("Ask OMA Builder document policy", () => {
  it("accepts only the focused business requirement formats", () => {
    expect(isAskOmaBuilderDocument({ filename: "requirements.md", media_type: "text/markdown" })).toBe(true);
    expect(isAskOmaBuilderDocument({ filename: "brief.docx", media_type: "application/octet-stream" })).toBe(true);
    expect(isAskOmaBuilderDocument({ filename: "payload.json", media_type: "application/json" })).toBe(true);
    expect(isAskOmaBuilderDocument({ filename: "archive.zip", media_type: "application/zip" })).toBe(false);
  });

  it("registers the four built-in document skills used by the isolated extractor", () => {
    expect(resolveSkills([
      { skill_id: "builtin_pdf" },
      { skill_id: "builtin_docx" },
      { skill_id: "builtin_xlsx" },
      { skill_id: "builtin_pptx" },
    ]).map((skill) => skill.id)).toEqual([
      "builtin_pdf", "builtin_docx", "builtin_xlsx", "builtin_pptx",
    ]);
  });
});
