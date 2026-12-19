import { createHash } from "node:crypto";
import { and, eq, gt, isNull } from "drizzle-orm";
import { db, schema } from "@/db";
import { randomToken, sha256 } from "@/lib/crypto";

export const appUrl = () => (process.env.APP_URL || process.env.NEXTAUTH_URL || "http://localhost:3000").replace(/\/$/, "");
export const ACCESS_TTL = 60 * 60; // 1 hour
const REFRESH_TTL = 60 * 60 * 24 * 60; // 60 days

export function authServerMetadata() {
  const u = appUrl();
  return {
    issuer: u,
    authorization_endpoint: `${u}/oauth/authorize`,
    token_endpoint: `${u}/oauth/token`,
    registration_endpoint: `${u}/oauth/register`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    scopes_supported: ["crm"],
  };
}

export function resourceMetadata() {
  const u = appUrl();
  return { resource: `${u}/api/mcp`, authorization_servers: [u], bearer_methods_supported: ["header"], scopes_supported: ["crm"], resource_name: "FiftyFive CRM" };
}

export function validRedirect(uri: string) {
  try {
    const u = new URL(uri);
    return u.protocol === "https:" || u.hostname === "localhost" || u.hostname === "127.0.0.1";
  } catch {
    return false;
  }
}

export async function createCode(v: { clientId: string; userId: string; redirectUri: string; codeChallenge: string; scope?: string | null }) {
  const code = randomToken(32);
  await db.insert(schema.oauthCodes).values({ ...v, codeHash: sha256(code), expiresAt: new Date(Date.now() + 10 * 60_000) });
  return code;
}

const s256 = (verifier: string) => createHash("sha256").update(verifier).digest("base64url");

async function issue(clientId: string, userId: string) {
  const access = randomToken(32);
  const refresh = randomToken(40);
  await db.insert(schema.oauthTokens).values({
    accessHash: sha256(access),
    refreshHash: sha256(refresh),
    clientId,
    userId,
    accessExpiresAt: new Date(Date.now() + ACCESS_TTL * 1000),
    refreshExpiresAt: new Date(Date.now() + REFRESH_TTL * 1000),
  });
  return { access_token: access, token_type: "Bearer", expires_in: ACCESS_TTL, refresh_token: refresh, scope: "crm" };
}

export class OAuthError extends Error {
  constructor(public code: string, message: string) {
    super(message);
  }
}

export async function exchangeCode(p: { code: string; clientId: string; redirectUri: string; verifier: string }) {
  const row = await db.query.oauthCodes.findFirst({ where: eq(schema.oauthCodes.codeHash, sha256(p.code)) });
  if (!row) throw new OAuthError("invalid_grant", "Unknown or used code");
  await db.delete(schema.oauthCodes).where(eq(schema.oauthCodes.codeHash, row.codeHash)); // single use
  if (row.expiresAt < new Date()) throw new OAuthError("invalid_grant", "Code expired");
  if (row.clientId !== p.clientId) throw new OAuthError("invalid_grant", "Client mismatch");
  if (row.redirectUri !== p.redirectUri) throw new OAuthError("invalid_grant", "redirect_uri mismatch");
  if (!p.verifier || s256(p.verifier) !== row.codeChallenge) throw new OAuthError("invalid_grant", "PKCE verification failed");
  return issue(row.clientId, row.userId);
}

export async function refreshTokens(refresh: string, clientId?: string) {
  const row = await db.query.oauthTokens.findFirst({
    where: and(eq(schema.oauthTokens.refreshHash, sha256(refresh)), isNull(schema.oauthTokens.revokedAt), gt(schema.oauthTokens.refreshExpiresAt, new Date())),
  });
  if (!row || (clientId && row.clientId !== clientId)) throw new OAuthError("invalid_grant", "Invalid refresh token");
  await db.update(schema.oauthTokens).set({ revokedAt: new Date() }).where(eq(schema.oauthTokens.id, row.id)); // rotate
  return issue(row.clientId, row.userId);
}

/** Returns the CRM user for a bearer token, or null. */
export async function userForAccessToken(token: string) {
  const row = await db.query.oauthTokens.findFirst({
    where: and(eq(schema.oauthTokens.accessHash, sha256(token)), isNull(schema.oauthTokens.revokedAt), gt(schema.oauthTokens.accessExpiresAt, new Date())),
  });
  if (!row) return null;
  const user = await db.query.users.findFirst({ where: eq(schema.users.id, row.userId), columns: { id: true, name: true, email: true, role: true, workspaces: true, status: true } });
  if (!user || user.status !== "ACTIVE") return null;
  await db.update(schema.oauthTokens).set({ lastUsedAt: new Date() }).where(eq(schema.oauthTokens.id, row.id));
  const { status: _s, ...rest } = user;
  return { ...rest, workspaces: user.role === "ADMIN" ? (["SOFTWARE", "GAMING"] as const).slice() : user.workspaces };
}
