import type { AgentRecord } from "../../types/agent";

export type AgentVersionChange = { label: string; summary: string };
export type JsonChange = { path: string; before: unknown; after: unknown };
type UnknownRecord = Record<string, unknown>;

function isRecord(value: unknown): value is UnknownRecord {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/** Stable structural equality: object-key ordering is insignificant, while
 * omitted fields and explicit nulls remain distinct Agent configurations. */
function sameValue(before: unknown, after: unknown): boolean {
  if (Object.is(before, after)) return true;
  if (Array.isArray(before) && Array.isArray(after)) return before.length === after.length && before.every((value, index) => sameValue(value, after[index]));
  if (!isRecord(before) || !isRecord(after)) return false;
  const beforeKeys = Object.keys(before).sort();
  const afterKeys = Object.keys(after).sort();
  return beforeKeys.length === afterKeys.length && beforeKeys.every((key, index) => key === afterKeys[index] && sameValue(before[key], after[key]));
}

function modelLabel(model: AgentRecord["model"]): string {
  return typeof model === "string" ? model : `${model.id}${model.speed ? ` (${model.speed})` : ""}`;
}

function itemLabel(item: unknown, fallback: string): string {
  if (!isRecord(item)) return fallback;
  return String(item.name ?? item.skill_id ?? item.id ?? item.type ?? fallback);
}

function propertyPath(path: string, key: string): string {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key) ? `${path}.${key}` : `${path}[${JSON.stringify(key)}]`;
}

function jsonValue(value: unknown): unknown {
  return value === undefined ? "[undefined]" : value;
}

function collectLeafChanges(before: unknown, after: unknown, path: string, changes: JsonChange[]): void {
  if (sameValue(before, after)) return;
  if (Array.isArray(before) && Array.isArray(after)) {
    for (let index = 0; index < Math.max(before.length, after.length); index += 1) collectLeafChanges(before[index], after[index], `${path}[${index}]`, changes);
    return;
  }
  if (isRecord(before) && isRecord(after)) {
    for (const key of [...new Set([...Object.keys(before), ...Object.keys(after)])].sort()) collectLeafChanges(before[key], after[key], propertyPath(path, key), changes);
    return;
  }
  changes.push({ path, before: jsonValue(before), after: jsonValue(after) });
}

function changeTerms(changes: JsonChange[], prefix: string): string {
  const names = changes.map((change) => change.path.slice(prefix.length).replace(/^\.|^\[\d+\]\.?/, "").split(/[.[]/, 1)[0]).filter(Boolean);
  return [...new Set(names)].slice(0, 3).join(", ") || "configuration";
}

function collectionChange(input: { label: string; path: string; before: unknown[] | undefined; after: unknown[] | undefined }): { change?: AgentVersionChange; jsonChanges: JsonChange[] } {
  const map = (items: unknown[]) => {
    const occurrences = new Map<string, number>();
    return new Map(items.map((item, index) => {
      const label = itemLabel(item, `${input.label} ${index + 1}`);
      const count = (occurrences.get(label) ?? 0) + 1;
      occurrences.set(label, count);
      return [count === 1 ? label : `${label} #${count}`, item] as const;
    }));
  };
  const previous = map(input.before ?? []);
  const current = map(input.after ?? []);
  const added: string[] = [];
  const removed: string[] = [];
  const updated: string[] = [];
  const jsonChanges: JsonChange[] = [];

  for (const [identity, before] of previous) {
    const itemPath = `${input.path}[${JSON.stringify(identity)}]`;
    const after = current.get(identity);
    if (after === undefined) {
      removed.push(identity);
      jsonChanges.push({ path: itemPath, before: jsonValue(before), after: "[undefined]" });
      continue;
    }
    const itemChanges: JsonChange[] = [];
    collectLeafChanges(before, after, itemPath, itemChanges);
    if (itemChanges.length > 0) {
      updated.push(`${identity} (${changeTerms(itemChanges, itemPath)})`);
      jsonChanges.push(...itemChanges);
    }
  }
  for (const [identity, after] of current) {
    if (previous.has(identity)) continue;
    added.push(identity);
    jsonChanges.push({ path: `${input.path}[${JSON.stringify(identity)}]`, before: "[undefined]", after: jsonValue(after) });
  }

  const summary = [added.length > 0 ? `Added ${added.join(", ")}` : "", removed.length > 0 ? `Removed ${removed.join(", ")}` : "", updated.length > 0 ? `Updated ${updated.join(", ")}` : ""].filter(Boolean).join(" · ");
  return { change: summary ? { label: input.label, summary } : undefined, jsonChanges };
}

/** A business-facing summary plus exact paths for every mutable Agent setting. */
export function diffAgentVersions(before: AgentRecord, after: AgentRecord): { changes: AgentVersionChange[]; jsonChanges: JsonChange[] } {
  const changes: AgentVersionChange[] = [];
  const jsonChanges: JsonChange[] = [];
  const addAtomic = (path: string, label: string, summary: string, previous: unknown, current: unknown) => {
    if (sameValue(previous, current)) return;
    changes.push({ label, summary });
    jsonChanges.push({ path, before: jsonValue(previous), after: jsonValue(current) });
  };
  const addStructured = (path: string, label: string, summary: string, previous: unknown, current: unknown) => {
    const fieldChanges: JsonChange[] = [];
    collectLeafChanges(previous, current, path, fieldChanges);
    if (fieldChanges.length === 0) return;
    changes.push({ label, summary });
    jsonChanges.push(...fieldChanges);
  };

  addAtomic("model", "Model", `${modelLabel(before.model)} → ${modelLabel(after.model)}`, before.model, after.model);
  addAtomic("name", "Name", `${before.name} → ${after.name}`, before.name, after.name);
  addAtomic("system", "Business instructions", "Business instructions were updated", before.system, after.system);
  addAtomic("description", "Business overview", "Business overview was updated", before.description, after.description);
  for (const input of [
    { label: "Skills", path: "skills", before: before.skills, after: after.skills },
    { label: "Connected systems", path: "mcp_servers", before: before.mcp_servers, after: after.mcp_servers },
    { label: "Actions", path: "tools", before: before.tools, after: after.tools },
  ]) {
    const collection = collectionChange(input);
    if (collection.change) changes.push(collection.change);
    jsonChanges.push(...collection.jsonChanges);
  }
  addStructured("presentation", "Response renderers", "Response renderer settings were updated", before.presentation, after.presentation);
  addStructured("callable_agents", "Callable agents", "Callable agent settings were updated", before.callable_agents ?? before.multiagent, after.callable_agents ?? after.multiagent);
  addStructured("metadata", "Metadata", "Metadata was updated", before.metadata, after.metadata);
  addAtomic("enable_general_subagent", "General subagent", "General subagent setting was updated", before.enable_general_subagent, after.enable_general_subagent);
  addStructured("_oma.aux_model", "Auxiliary model", "Auxiliary model settings were updated", before._oma?.aux_model, after._oma?.aux_model);
  addAtomic("_oma.harness", "Harness", "Harness settings were updated", before._oma?.harness ?? before.harness, after._oma?.harness ?? after.harness);
  addStructured("_oma.runtime_binding", "Runtime", "Runtime binding was updated", before._oma?.runtime_binding, after._oma?.runtime_binding);
  addStructured("_oma.harness_config", "Harness tools", "Harness tool settings were updated", before._oma?.harness_config, after._oma?.harness_config);
  addStructured("_oma.appendable_prompts", "Prompt presets", "Prompt preset settings were updated", before._oma?.appendable_prompts, after._oma?.appendable_prompts);
  return { changes, jsonChanges };
}
