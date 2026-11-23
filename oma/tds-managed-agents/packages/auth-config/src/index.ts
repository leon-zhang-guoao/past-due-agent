// Build a better-auth instance with the OMA-shared config.
//
// CF passes a drizzle-adapter wrapping MAIN_DB; Node passes either a
// better-sqlite3 db or a pg.Pool — kysely-adapter inside better-auth
// detects the dialect from the shape (`aggregate in db` → SqliteDialect,
// `connect in db` → PostgresDialect).
//
// Email-OTP / sendResetPassword / sendVerificationEmail mount only when
// the caller passes a non-null `sender` — preserves P0-followup default-off
// behavior. The tenant-create databaseHook lives here so the same
// "sign up auto-creates a workspace" flow runs on either runtime.

import { betterAuth } from "better-auth";
import { emailOTP, genericOAuth } from "better-auth/plugins";
import type { GenericOAuthConfig } from "better-auth/plugins";
import type { EmailSender } from "@open-managed-agents/email";
import type { SqlClient } from "@open-managed-agents/sql-client";

export interface OidcSsoConfig {
  /** Stable BetterAuth provider id. Used by /auth/sign-in/oauth2. */
  providerId?: string;
  /** Display name advertised to the console via /auth-info. */
  providerName?: string;
  /** OIDC discovery document URL, usually .../.well-known/openid-configuration. */
  discoveryUrl: string;
  clientId: string;
  clientSecret: string;
  /** Optional explicit issuer validation. Leave unset for gateways that omit callback iss. */
  issuer?: string;
  /** Optional custom callback URL. Defaults to `${baseURL}/auth/oauth2/callback/:providerId`. */
  redirectURI?: string;
  /** Extra scopes beyond openid/email/profile. */
  scopes?: string[];
  /** Primary claim to use as the BetterAuth email. FlowX defaults this to email. */
  identifyingClaim?: string;
  /** Fallback identity claims, checked in order. FlowX commonly uses upn/preferred_username/sub. */
  fallbackClaims?: string[];
  /** Restrict OIDC identities to these email domains. Empty means no domain restriction. */
  allowedEmailDomains?: string[];
}

export interface BuildBetterAuthOpts {
  /** Driver handle. better-sqlite3 Database, pg.Pool, or a drizzle adapter
   *  (CF). better-auth's kysely-adapter detects the dialect; CF callers
   *  pass `drizzleAdapter(db, { provider: "sqlite", schema })` — that
   *  satisfies the same `database` slot. */
  database: unknown;
  /** Cookie signing + token HMAC. Required in prod; main-node mints a
   *  per-process random one when omitted (callers SHOULD warn). */
  secret: string;
  /** Public origin (used for redirect URLs + cookie domain). */
  baseURL?: string;
  /** Email sender; null disables every email-bearing better-auth flow.
   *  CF prod always passes a real sender; self-host without SMTP passes
   *  null. */
  sender: EmailSender | null;
  /** Optional Google OAuth. */
  googleClientId?: string;
  googleClientSecret?: string;
  /** Optional generic OIDC SSO, e.g. Azure AD / Entra ID gateway. */
  oidc?: OidcSsoConfig;
  /** When true, sign-up requires email verification before the user is
   *  signed in. Default: false on self-host (no SMTP path), true on CF prod. */
  requireEmailVerify?: boolean;
  /** Cross-subdomain cookie domain (e.g. ".openma.dev"). Skip for default
   *  per-host scoping. */
  cookieDomain?: string;
  /** Idempotent ensure-tenant; called from databaseHooks.user.create.after.
   *  Runtimes pass their own implementation: CF writes to the legacy
   *  `tenant` + `membership` + `tenant_shard` tables; Node writes to the
   *  packages/schema tenant tables only (no shard router). */
  ensureTenant: (user: {
    id: string;
    name?: string | null;
    email?: string | null;
  }) => Promise<unknown>;
  /** Optional drizzle-adapter pre-built by CF; pass `database` instead
   *  on Node. Ignored when not provided. */
  drizzleProvider?: "sqlite" | "pg";
}

export type BetterAuth = ReturnType<typeof betterAuth>;

function otpEmailHtml(code: string, label: string): string {
  return [
    '<div style="font-family:sans-serif;max-width:400px;margin:0 auto;padding:32px">',
    `<h2 style="margin:0 0 16px">${label}</h2>`,
    `<p style="font-size:32px;letter-spacing:8px;font-weight:bold;margin:24px 0">${code}</p>`,
    '<p style="color:#666;font-size:14px">This code expires in 5 minutes. If you did not request this, ignore this email.</p>',
    "</div>",
  ].join("");
}

export function buildBetterAuth(opts: BuildBetterAuthOpts) {
  const socialProviders: Record<string, unknown> = {};
  if (opts.googleClientId && opts.googleClientSecret) {
    socialProviders.google = {
      clientId: opts.googleClientId,
      clientSecret: opts.googleClientSecret,
    };
  }

  const sender = opts.sender;
  const requireVerify = !!opts.requireEmailVerify;
  const oidcProviderId = opts.oidc ? opts.oidc.providerId?.trim() || "oidc" : undefined;

  const plugins: unknown[] = [];
  if (opts.oidc) {
    plugins.push(
      genericOAuth({
        config: [buildOidcProvider(opts.oidc)],
      }),
    );
  }
  if (sender) {
    plugins.push(
      emailOTP({
        otpLength: 6,
        expiresIn: 300,
        sendVerificationOnSignUp: requireVerify,
        async sendVerificationOTP({ email, otp, type }) {
          const labels: Record<string, string> = {
            "sign-in": "Your sign-in code",
            "email-verification": "Verify your email",
            "forget-password": "Your password reset code",
          };
          const label = labels[type] ?? "Your verification code";
          await sender.send({
            to: email,
            subject: `${label} — openma`,
            html: otpEmailHtml(otp, label),
            text: `${label}: ${otp}`,
          });
        },
      }),
    );
  }

  const emailVerification = sender
    ? {
        sendVerificationEmail: async ({ user, url }: { user: { email: string }; url: string }) => {
          await sender.send({
            to: user.email,
            subject: "Verify your email — openma",
            html: `<div style="font-family:sans-serif;max-width:400px;margin:0 auto;padding:32px"><h2>Verify your email</h2><p>Click the button below to verify your email address.</p><a href="${url}" style="display:inline-block;padding:12px 24px;background:#111;color:#fff;text-decoration:none;border-radius:6px;margin:16px 0">Verify email</a></div>`,
            text: `Verify your email: ${url}`,
          });
        },
        sendOnSignUp: true,
        autoSignInAfterVerification: true,
      }
    : undefined;

  const sendResetPassword = sender
    ? async ({ user, url }: { user: { email: string }; url: string }) => {
        await sender.send({
          to: user.email,
          subject: "Reset your password — openma",
          html: `<div style="font-family:sans-serif;max-width:400px;margin:0 auto;padding:32px"><h2>Reset your password</h2><a href="${url}" style="display:inline-block;padding:12px 24px;background:#111;color:#fff;text-decoration:none;border-radius:6px;margin:16px 0">Reset password</a></div>`,
          text: `Reset your password: ${url}`,
        });
      }
    : undefined;

  return betterAuth({
    basePath: "/auth",
    secret: opts.secret,
    baseURL: opts.baseURL,
    database: opts.database as never,
    emailAndPassword: {
      enabled: true,
      requireEmailVerification: requireVerify,
      ...(sendResetPassword ? { sendResetPassword } : {}),
    },
    ...(emailVerification ? { emailVerification } : {}),
    plugins: plugins as never,
    socialProviders,
    ...(oidcProviderId
      ? {
          account: {
            accountLinking: {
              enabled: true,
              trustedProviders: [oidcProviderId],
              allowDifferentEmails: false,
              disableImplicitLinking: false,
              updateUserInfoOnLink: true,
            },
          },
        }
      : {}),
    trustedOrigins: opts.baseURL ? [opts.baseURL] : ["*"],
    ...(opts.cookieDomain
      ? {
          advanced: {
            crossSubDomainCookies: {
              enabled: true,
              domain: opts.cookieDomain,
            },
            defaultCookieAttributes: {
              domain: opts.cookieDomain,
              sameSite: "lax" as const,
              secure: true,
            },
          },
        }
      : {}),
    user: {
      additionalFields: {
        tenantId: { type: "string", required: false },
        role: { type: "string", required: false, defaultValue: "member" },
      },
    },
    databaseHooks: {
      user: {
        create: {
          after: async (user: { id: string; name?: string | null; email?: string | null }) => {
            try {
              await opts.ensureTenant(user);
            } catch (err) {
              // Don't block sign-up on tenant creation — auth middleware's
              // self-heal path retries on first authenticated request.
              console.error("[auth-config] ensureTenant hook failed:", err);
            }
          },
        },
      },
    },
  });
}

function buildOidcProvider(config: OidcSsoConfig): GenericOAuthConfig {
  const providerId = config.providerId?.trim() || "oidc";
  const scopes = unique([
    "openid",
    "email",
    "profile",
    ...(config.scopes ?? []),
  ]);
  const identifyingClaim = config.identifyingClaim?.trim() || "email";
  const fallbackClaims = config.fallbackClaims?.length
    ? config.fallbackClaims
    : ["upn", "preferred_username", "sub"];
  const allowedEmailDomains = normalizeEmailDomains(config.allowedEmailDomains);

  return {
    providerId,
    discoveryUrl: config.discoveryUrl,
    issuer: config.issuer,
    clientId: config.clientId,
    clientSecret: config.clientSecret,
    redirectURI: config.redirectURI,
    scopes,
    pkce: true,
    authentication: "post",
    overrideUserInfo: true,
    mapProfileToUser(profile) {
      const email = firstString(profile, [identifyingClaim, ...fallbackClaims]);
      const normalizedEmail = email?.toLowerCase();
      if (normalizedEmail && !isAllowedEmailDomain(normalizedEmail, allowedEmailDomains)) {
        throw new Error(`OIDC email domain is not allowed: ${domainFromEmail(normalizedEmail) ?? "unknown"}`);
      }
      const name = firstString(profile, [
        "name",
        "displayName",
        "given_name",
        "preferred_username",
        identifyingClaim,
      ]);
      const image = firstString(profile, ["picture", "avatar_url", "image"]);
      const id = firstString(profile, ["sub", "oid", "id"]);

      return {
        id: id ?? undefined,
        email: normalizedEmail ?? undefined,
        name: name ?? normalizedEmail ?? undefined,
        image: image ?? undefined,
        emailVerified: profile.email_verified === true || undefined,
      };
    },
  };
}

function firstString(profile: Record<string, unknown>, keys: string[]): string | null {
  for (const key of keys) {
    const value = profile[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return null;
}

function unique(values: string[]): string[] {
  return Array.from(new Set(values.map((v) => v.trim()).filter(Boolean)));
}

function normalizeEmailDomains(domains: string[] | undefined): string[] {
  return unique(
    (domains ?? []).map((domain) => domain.trim().toLowerCase().replace(/^@/, "")),
  );
}

function isAllowedEmailDomain(email: string, allowedDomains: string[]): boolean {
  if (allowedDomains.length === 0) return true;
  const domain = domainFromEmail(email);
  return !!domain && allowedDomains.includes(domain);
}

function domainFromEmail(email: string): string | null {
  const at = email.lastIndexOf("@");
  if (at < 0 || at === email.length - 1) return null;
  return email.slice(at + 1).toLowerCase();
}

/** Run an idempotent ensure-tenant against an arbitrary SqlClient (the
 *  Node-style flow). Used by both apps/main-node's auth-config hook and
 *  the auth-middleware self-heal path. CF runs an analogous helper that
 *  also assigns a shard — see apps/main/src/auth-config.ts:ensureTenant. */
export async function ensureTenantSqlite(
  sql: SqlClient,
  userId: string,
  userName: string | null | undefined,
  userEmail: string | null | undefined,
): Promise<string> {
  const existing = await sql
    .prepare(
      `SELECT tenant_id FROM membership WHERE user_id = ? ORDER BY created_at ASC, tenant_id ASC LIMIT 1`,
    )
    .bind(userId)
    .first<{ tenant_id: string }>();
  if (existing) return existing.tenant_id;

  const tenantId = `tn_${randomHex(16)}`;
  const now = Date.now();
  const trimmedName = (userName ?? "").trim();
  const emailPrefix = (userEmail ?? "").split("@")[0]?.trim() ?? "";
  const display = trimmedName || emailPrefix || "User";
  const tenantName = `${display}'s workspace`;

  await sql
    .prepare(`INSERT INTO "tenant" (id, name, "createdAt", "updatedAt") VALUES (?, ?, ?, ?)`)
    .bind(tenantId, tenantName, now, now)
    .run();

  await sql
    .prepare(
      `INSERT INTO "membership" (user_id, tenant_id, role, created_at)
       VALUES (?, ?, 'owner', ?)
       ON CONFLICT (user_id, tenant_id) DO NOTHING`,
    )
    .bind(userId, tenantId, now)
    .run();

  // Re-read in case a concurrent caller raced.
  const final = await sql
    .prepare(
      `SELECT tenant_id FROM membership WHERE user_id = ? ORDER BY created_at ASC, tenant_id ASC LIMIT 1`,
    )
    .bind(userId)
    .first<{ tenant_id: string }>();
  return final?.tenant_id ?? tenantId;
}

function randomHex(bytes: number): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(bytes)))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}
