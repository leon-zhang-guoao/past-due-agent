import type {
  AgentPackageDraft,
  AgentPackageInput,
  CreatePackageDraftOptions,
} from "./types.js";

const defaultIdFactory = () => `pkg_${crypto.randomUUID()}`;
const defaultNow = () => new Date().toISOString();

/**
 * Creates an in-memory draft value. Persistence and publication remain owned
 * by the Builder service; this package owns only portable package semantics.
 */
export function createPackageDraft(
  input: AgentPackageInput,
  options: CreatePackageDraftOptions = {},
): AgentPackageDraft {
  const now = (options.now ?? defaultNow)();
  return {
    ...input,
    id: (options.idFactory ?? defaultIdFactory)(),
    revision: 1,
    status: "draft",
    created_at: now,
    updated_at: now,
  };
}

/** Creates the next immutable revision while retaining package identity and provenance time. */
export function revisePackageDraft(
  current: AgentPackageDraft,
  input: AgentPackageInput,
  now: () => string = defaultNow,
): AgentPackageDraft {
  return {
    ...input,
    id: current.id,
    revision: current.revision + 1,
    status: "draft",
    created_at: current.created_at,
    updated_at: now(),
  };
}
