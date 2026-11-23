#!/usr/bin/env node
// Read-only audit. Accept a JSON export with agents, agent_versions and sessions.
// Original snapshots may contain credentials; output only identifiers/versions.
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

export function auditAgentSkillVersions(data) {
  const findings = [];
  const parse = (value) => typeof value === "string" ? JSON.parse(value) : value;
  const visit = (kind, row, snapshot) => {
    const config = parse(snapshot);
    const base = { kind, tenant_id: row.tenant_id, id: row.id ?? row.agent_id, agent_version: config?.version ?? row.version };
    if (!config) { findings.push({ ...base, issue: "missing_snapshot" }); return; }
    for (const skill of config.skills ?? []) {
      if (!skill.version || skill.version === "latest") findings.push({ ...base, skill_id: skill.skill_id, declared_version: skill.version ?? null, issue: "historical_version_unknown" });
    }
  };
  for (const row of data.agents ?? []) visit("agent", row, row.config ?? row);
  for (const row of data.agent_versions ?? []) visit("agent_version", row, row.snapshot);
  for (const row of data.sessions ?? []) visit("session", row, row.agent_snapshot);
  return {
    counts: { agents: data.agents?.length ?? 0, agent_versions: data.agent_versions?.length ?? 0, sessions: data.sessions?.length ?? 0, findings: findings.length },
    findings,
    migration_applied: false,
    note: "Unpinned historical versions cannot be inferred from current latest_version. No data was modified.",
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const input = process.argv[2];
  if (!input) {
    console.error("Usage: node scripts/audit-agent-skill-versions.mjs <readonly-export.json>");
    process.exitCode = 1;
  } else {
    try { console.log(JSON.stringify(auditAgentSkillVersions(JSON.parse(await readFile(input, "utf8"))), null, 2)); }
    catch { console.error("Audit failed: invalid or unreadable JSON export. No data was modified."); process.exitCode = 1; }
  }
}
