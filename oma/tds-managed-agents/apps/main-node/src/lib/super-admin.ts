import type { AuthActor } from "@open-managed-agents/auth";

/**
 * Builds the organization-level authorization predicate from deployment
 * configuration. Workspace membership is intentionally not considered here:
 * a workspace owner must not gain access to organization-wide policy.
 */
export function createSuperAdminAuthorizer(configuredEmails: string | undefined) {
  const emails = new Set(
    (configuredEmails ?? "")
      .split(",")
      .map((value) => value.trim().toLowerCase())
      .filter(Boolean),
  );

  return (actor: AuthActor | undefined): boolean =>
    actor?.type === "user"
    && !!actor.email
    && emails.has(actor.email.trim().toLowerCase());
}
