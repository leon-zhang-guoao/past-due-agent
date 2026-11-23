import type { ArtifactBundleManifest } from "@open-managed-agents/api-types";
import { isWorkspaceArtifactRelativePath } from "@open-managed-agents/http-routes";
import type { SqlClient } from "@open-managed-agents/sql-client";

export interface ArtifactBundleDeclaration {
  name: string;
  directory?: string;
  members?: string[];
  entry_path?: string;
}

export type ArtifactBundlePlan = ArtifactBundleDeclaration & { max_files: number };
export const MAX_BUNDLE_FILES = 100;

export function isBundlePath(path: unknown): path is string {
  return isWorkspaceArtifactRelativePath(path) && !path.includes(":") && path.split("/").every((part) => !/[. ]$/.test(part));
}

export function validateBundleDeclaration(bundle: ArtifactBundleDeclaration, maxFiles: number): ArtifactBundleDeclaration {
  const { name, directory, members, entry_path } = bundle;
  if (!isBundlePath(name) || name.length > 128 || name.includes("/") || !/\.zip$/i.test(name)) {
    throw new Error("Bundle name must be a filename ending in .zip");
  }
  if ((directory === undefined) === (members === undefined)) throw new Error("Choose one Bundle directory or member list");
  if (directory !== undefined && !isBundlePath(directory)) throw new Error("Invalid Bundle directory path");
  if (members !== undefined && (!Array.isArray(members) || !members.length || members.length > maxFiles ||
      !members.every(isBundlePath) || new Set(members.map((path) => path.toLowerCase())).size !== members.length)) {
    throw new Error("Invalid or duplicate Bundle members, or file count limit exceeded");
  }
  if (entry_path !== undefined && (!isBundlePath(entry_path) || !/\.html?$/i.test(entry_path) ||
      (members && !members.includes(entry_path)))) throw new Error("Bundle HTML entry must be a member");
  return { name, ...(directory === undefined ? { members: [...members!].sort() } : { directory }),
    ...(entry_path === undefined ? {} : { entry_path }) };
}

export function bundleContains(bundle: ArtifactBundleDeclaration, path: string): boolean {
  return bundle.directory ? path.startsWith(bundle.directory + "/") : Boolean(bundle.members?.includes(path));
}

/** A worker may publish a manifest only under a Bundle work lease. */
export function validateTransferBundle(planJson: string | undefined, value: unknown, size: number): ArtifactBundleManifest | undefined {
  if (!planJson && value === undefined) return undefined;
  if (!planJson || !value || typeof value !== "object") throw new Error("Invalid Bundle transfer metadata");
  const plan = JSON.parse(planJson) as ArtifactBundlePlan;
  const bundle = value as Partial<ArtifactBundleManifest>;
  if (!Array.isArray(bundle.members) || !bundle.members.length || bundle.members.length > plan.max_files ||
      bundle.entry_path !== plan.entry_path) throw new Error("Invalid Bundle manifest");
  const names = new Set<string>();
  let bytes = 0;
  const members = bundle.members.map((member) => {
    if (!member || !isBundlePath(member.path) || !Number.isSafeInteger(member.size_bytes) || member.size_bytes < 0 ||
        names.has(member.path.toLowerCase())) throw new Error("Invalid Bundle member metadata");
    names.add(member.path.toLowerCase());
    bytes += member.size_bytes;
    if (bytes > size) throw new Error("Bundle member bytes exceed archive size");
    return { path: member.path, size_bytes: member.size_bytes };
  }).sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  if ((plan.members && (members.length !== plan.members.length || !members.every((member, index) => member.path === plan.members![index]))) ||
      (plan.entry_path && !members.some((member) => member.path === plan.entry_path))) {
    throw new Error("Bundle manifest does not match its declaration");
  }
  return { members, ...(plan.entry_path ? { entry_path: plan.entry_path } : {}) };
}

export async function ensureBundleColumn(sql: SqlClient, dialect: "postgres" | "sqlite", table: "session_artifact_declarations" | "session_artifact_deliveries" | "saved_artifacts") {
  if (dialect === "postgres") {
    await sql.exec("ALTER TABLE " + table + " ADD COLUMN IF NOT EXISTS bundle_json TEXT");
    return;
  }
  const info = await sql.prepare("PRAGMA table_info(" + table + ")").all<{ name: string }>();
  if (!info.results?.some((column) => column.name === "bundle_json")) {
    await sql.exec("ALTER TABLE " + table + " ADD COLUMN bundle_json TEXT");
  }
}
