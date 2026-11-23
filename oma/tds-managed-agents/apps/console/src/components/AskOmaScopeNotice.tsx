export type AskOmaScope = "public" | "session" | "agent" | "eval" | "builder";

const scopeCopy: Record<AskOmaScope, { label: string; text: string }> = {
  public: {
    label: "Public platform knowledge",
    text: "Answers public OMA concepts and safe configuration. It cannot access workspace resources or secrets.",
  },
  session: {
    label: "Session evidence",
    text: "Analyzes the selected Session's permitted events and configuration using your current access to that Session.",
  },
  agent: {
    label: "Agent configuration",
    text: "Analyzes the selected Agent configuration using your current access to that Agent.",
  },
  eval: {
    label: "Evaluation evidence",
    text: "Analyzes the selected Eval Run evidence using your current access to that Eval Run.",
  },
  builder: {
    label: "Draft input",
    text: "Uses your brief and optional requirement document to draft an Agent for review. Requirement files are read only in an isolated sandbox.",
  },
};

export function AskOmaScopeNotice({ scope, className = "" }: { scope: AskOmaScope; className?: string }) {
  const copy = scopeCopy[scope];
  return <p className={`mt-1 text-xs text-fg-muted ${className}`}><span className="font-medium text-fg">{copy.label}.</span> {copy.text}</p>;
}
