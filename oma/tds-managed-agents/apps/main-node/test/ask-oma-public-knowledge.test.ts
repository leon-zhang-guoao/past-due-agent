import { describe, expect, it } from "vitest";
import {
  ASK_OMA_PUBLIC_KNOWLEDGE,
  ASK_OMA_PUBLIC_KNOWLEDGE_SOURCES,
} from "../src/lib/ask-oma-public-knowledge.js";

describe("Ask OMA public knowledge package", () => {
  it("uses an explicit, reviewed source manifest instead of a documentation scan", () => {
    expect(ASK_OMA_PUBLIC_KNOWLEDGE_SOURCES.map((source) => source.id)).toEqual([
      "platform-overview",
      "runtime-and-files",
      "user-guide",
      "operations-guide",
      "development-guide",
      "sdk-reference",
      "architecture-design",
      "capability-catalog",
      "safe-agent-builder",
    ]);
    expect(ASK_OMA_PUBLIC_KNOWLEDGE_SOURCES.map((source) => source.documentation_path)).toEqual([
      "docs/ask-oma-knowledge/platform-overview.md",
      "docs/ask-oma-knowledge/llm-full.txt",
      "docs/ask-oma-knowledge/user-guide.md",
      "docs/ask-oma-knowledge/operations-guide.md",
      "docs/ask-oma-knowledge/development-guide.md",
      "docs/ask-oma-knowledge/sdk-reference.md",
      "docs/ask-oma-knowledge/architecture-design.md",
      "docs/ask-oma-knowledge/capability-catalog.md",
      "docs/ask-oma-knowledge/SKILL.md",
    ]);
    expect(ASK_OMA_PUBLIC_KNOWLEDGE).toContain("Open Managed Agents: public platform knowledge");
    expect(ASK_OMA_PUBLIC_KNOWLEDGE).toContain("isolated sandbox");
    expect(ASK_OMA_PUBLIC_KNOWLEDGE).toContain("Local Runtime");
    expect(ASK_OMA_PUBLIC_KNOWLEDGE).toContain("runtime profile");
    expect(ASK_OMA_PUBLIC_KNOWLEDGE).toContain("llm.txt");
    expect(ASK_OMA_PUBLIC_KNOWLEDGE).toContain("OMA SDK and API reference");
    expect(ASK_OMA_PUBLIC_KNOWLEDGE).toContain("OMA architecture and design");
  });

  it("does not include prohibited implementation or secret-bearing knowledge", () => {
    for (const prohibited of ["/app/", "sqlite", "database schema", "password=", "sk-live-", "cloudflare"]) {
      expect(ASK_OMA_PUBLIC_KNOWLEDGE.toLowerCase()).not.toContain(prohibited);
    }
  });
});
