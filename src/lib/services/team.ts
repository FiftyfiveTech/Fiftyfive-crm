import bcrypt from "bcryptjs";
import { and, eq, gt, isNull, ne, sql } from "drizzle-orm";
import { db, schema } from "@/db";
import type { Workspace } from "@/db/schema";
import { randomToken, sha256 } from "@/lib/crypto";
import { sendEmail } from "@/lib/mail/providers";
import { WORKSPACE_INFO, isWorkspace } from "@/lib/constants";
import { audit, ServiceError, type Ctx } from "./context";

const { users, invites, mailboxes } = schema;

export const INVITE_DAYS = 7;
export const MIN_PASSWORD = 10;
type Role = "ADMIN" | "REP";

const appUrl = () => (process.env.APP_URL || process.env.NEXTAUTH_URL || "http://localhost:3000").replace(/\/$/, "");
const cleanEmail = (e: string) => e.trim().toLowerCase();
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function adminOnly(ctx: Ctx) {
  if (ctx.user.role !== "ADMIN") throw new ServiceError("Only admins can manage the team.");
}

function checkWorkspaces(role: Role, ws: string[]): Workspace[] {
  const list = Array.from(new Set(ws.filter(isWorkspace)));
  if (role === "ADMIN") return ["SOFTWARE", "GAMING"];
  if (!list.length) throw new ServiceError("Pick at least one workspace.");
  return list;
}

export function passwordProblem(pw: string) {
  if (pw.length < MIN_PASSWORD) return `Use at least ${MIN_PASSWORD} characters.`;
  if (pw.length > 200) return "That password is too long.";
  if (!/[A-Za-z]/.test(pw) || !/[0-9]/.test(pw)) return "Use letters and at least one number.";
  return null;
}

function inviteEmail(inviter: string, role: Role, ws: Workspace[], link: string) {
  const where = ws.map((w) => WORKSPACE_INFO[w].full).join(" and ");
  return {
    subject: `${inviter} invited you to FiftyFive CRM`,
    body: [
      "Hi,",
      "",
      `${inviter} has invited you to FiftyFive CRM as ${role === "ADMIN" ? "an admin" : "a team member"} (${where}).`,
      "",
      "Open this link to set your name and password. Your email address is your username.",
      link,
      "",
      `The link works once and expires in ${INVITE_DAYS} days.`,
      "",
      inviter,
    ].join("\n"),
  };
}

/** Make a fresh single-use link and, if the admin has a connected mailbox, email it from there. */
async function issue(ctx: Ctx, inv: { id: string; email: string; role: Role; workspaces: Workspace[] }) {
  const token = randomToken(32);
  const expiresAt = new Date(Date.now() + INVITE_DAYS * 86_400_000);
  await db.update(invites).set({ tokenHash: sha256(token), expiresAt, lastSentAt: new Date(), revokedAt: null }).where(eq(invites.id, inv.id));
  const link = `${appUrl()}/invite/${token}`;
  const mb = await db.query.mailboxes.findFirst({ where: and(eq(mailboxes.userId, ctx.user.id), eq(mailboxes.status, "CONNECTED")) });
  let emailed = false;
  let emailError: string | null = null;
  if (mb) {
    try {
      const m = inviteEmail(ctx.user.name, inv.role, inv.workspaces, link);
      await sendEmail(mb, { to: inv.email, subject: m.subject, body: m.body });
      emailed = true;
    } catch (e) {
      emailError = (e as Error).message?.slice(0, 200) || "Couldn't send the email";
    }
  }
  return { link, emailed, from: mb?.email ?? null, emailError };
}

export async function inviteUser(ctx: Ctx, input: { email: string; role: Role; workspaces: string[] }) {
  adminOnly(ctx);
  const email = cleanEmail(input.email);
  if (!EMAIL_RE.test(email) || email.length > 200) throw new ServiceError("Enter a valid email address.");
  const role: Role = input.role === "ADMIN" ? "ADMIN" : "REP";
  const ws = checkWorkspaces(role, input.workspaces);
  if (await db.query.users.findFirst({ where: eq(users.email, email) })) throw new ServiceError("That email already has an account.");
  // One open invite per email: re-inviting replaces the old link
  await db.update(invites).set({ revokedAt: new Date() }).where(and(eq(invites.email, email), isNull(invites.acceptedAt), isNull(invites.revokedAt)));
  const [inv] = await db
    .insert(invites)
    .values({ email, role, workspaces: ws, tokenHash: sha256(randomToken(32)), invitedBy: ctx.user.id, expiresAt: new Date() })
    .returning();
  const r = await issue(ctx, { id: inv.id, email, role, workspaces: ws });
  await audit(ctx, "team.invite", "invite", inv.id, { email, role, workspaces: ws, emailed: r.emailed });
  return { ...r, inviteId: inv.id, email };
}

export async function resendInvite(ctx: Ctx, inviteId: string) {
  adminOnly(ctx);
  const inv = await db.query.invites.findFirst({ where: eq(invites.id, inviteId) });
  if (!inv || inv.acceptedAt) throw new ServiceError("That invite was already used or doesn't exist.");
  if (await db.query.users.findFirst({ where: eq(users.email, inv.email) })) throw new ServiceError("That email already has an account.");
  const r = await issue(ctx, inv);
  await audit(ctx, "team.invite_resend", "invite", inv.id, { email: inv.email, emailed: r.emailed });
  return { ...r, email: inv.email };
}

export async function revokeInvite(ctx: Ctx, inviteId: string) {
  adminOnly(ctx);
  const [inv] = await db
    .update(invites)
    .set({ revokedAt: new Date() })
    .where(and(eq(invites.id, inviteId), isNull(invites.acceptedAt), isNull(invites.revokedAt)))
    .returning({ email: invites.email });
  if (!inv) throw new ServiceError("That invite is already used or cancelled.");
  await audit(ctx, "team.invite_revoke", "invite", inviteId, { email: inv.email });
}

export async function pendingInvites() {
  return db
    .select({ id: invites.id, email: invites.email, role: invites.role, workspaces: invites.workspaces, expiresAt: invites.expiresAt, lastSentAt: invites.lastSentAt, invitedBy: users.name })
    .from(invites)
    .leftJoin(users, eq(invites.invitedBy, users.id))
    .where(and(isNull(invites.acceptedAt), isNull(invites.revokedAt)))
    .orderBy(sql`${invites.createdAt} desc`);
}

/** The invite behind a link, if it can still be used. */
export async function inviteForToken(token: string) {
  if (!token || token.length > 100) return null;
  const inv = await db.query.invites.findFirst({ where: eq(invites.tokenHash, sha256(token)) });
  if (!inv) return { state: "invalid" as const };
  if (inv.acceptedAt) return { state: "used" as const };
  if (inv.revokedAt) return { state: "revoked" as const };
  if (inv.expiresAt <= new Date()) return { state: "expired" as const };
  return { state: "ok" as const, invite: inv };
}

/** Accept an invite: creates the account with the invited email as username. The link works once. */
export async function acceptInvite(token: string, input: { name: string; password: string }) {
  const name = input.name.trim().replace(/\s+/g, " ");
  if (name.length < 2 || name.length > 80) throw new ServiceError("Enter your full name.");
  const problem = passwordProblem(input.password);
  if (problem) throw new ServiceError(problem);
  const passwordHash = await bcrypt.hash(input.password, 10);
  return db.transaction(async (tx) => {
    // Claim the invite atomically so the link can't be used twice
    const [inv] = await tx
      .update(invites)
      .set({ acceptedAt: new Date() })
      .where(and(eq(invites.tokenHash, sha256(token)), isNull(invites.acceptedAt), isNull(invites.revokedAt), gt(invites.expiresAt, new Date())))
      .returning();
    if (!inv) throw new ServiceError("This invite link has expired or was already used. Ask your admin for a new one.");
    if (await tx.query.users.findFirst({ where: eq(users.email, inv.email) })) throw new ServiceError("That email already has an account. Sign in instead.");
    const [u] = await tx.insert(users).values({ name, email: inv.email, passwordHash, role: inv.role, workspaces: inv.workspaces, status: "ACTIVE" }).returning({ id: users.id });
    await tx.insert(schema.auditLog).values({ userId: u.id, actor: "USER", action: "team.invite_accept", entityType: "user", entityId: u.id, details: { email: inv.email, invitedBy: inv.invitedBy } });
    return { email: inv.email };
  });
}

async function activeAdmins(exceptId?: string) {
  const [r] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(users)
    .where(and(eq(users.role, "ADMIN"), eq(users.status, "ACTIVE"), exceptId ? ne(users.id, exceptId) : undefined));
  return r?.n ?? 0;
}

/** Change someone's role and workspaces. There must always be at least one active admin. */
export async function updateMember(ctx: Ctx, userId: string, input: { role: Role; workspaces: string[] }) {
  adminOnly(ctx);
  const u = await db.query.users.findFirst({ where: eq(users.id, userId) });
  if (!u) throw new ServiceError("User not found.");
  const role: Role = input.role === "ADMIN" ? "ADMIN" : "REP";
  const ws = checkWorkspaces(role, input.workspaces);
  if (u.role === "ADMIN" && role !== "ADMIN" && u.status === "ACTIVE" && (await activeAdmins(u.id)) === 0) {
    throw new ServiceError("There must be at least one admin. Make someone else admin first.");
  }
  await db.update(users).set({ role, workspaces: ws, updatedAt: new Date() }).where(eq(users.id, userId));
  await audit(ctx, "team.update", "user", userId, { email: u.email, from: { role: u.role, workspaces: u.workspaces }, to: { role, workspaces: ws } });
}

/** Deactivate (can't sign in, history kept) or reactivate someone. */
export async function setMemberActive(ctx: Ctx, userId: string, active: boolean) {
  adminOnly(ctx);
  const u = await db.query.users.findFirst({ where: eq(users.id, userId) });
  if (!u) throw new ServiceError("User not found.");
  if (!active) {
    if (u.id === ctx.user.id) throw new ServiceError("You can't deactivate yourself.");
    if (u.role === "ADMIN" && (await activeAdmins(u.id)) === 0) throw new ServiceError("There must be at least one active admin.");
  }
  await db.update(users).set({ status: active ? "ACTIVE" : "DEACTIVATED", updatedAt: new Date() }).where(eq(users.id, userId));
  if (!active) {
    // Claude connections stop working straight away
    await db.delete(schema.oauthTokens).where(eq(schema.oauthTokens.userId, userId)).catch(() => undefined);
  }
  await audit(ctx, active ? "team.reactivate" : "team.deactivate", "user", userId, { email: u.email });
}

export async function teamAudit(limit = 15) {
  return db
    .select({ id: schema.auditLog.id, action: schema.auditLog.action, details: schema.auditLog.details, createdAt: schema.auditLog.createdAt, by: users.name })
    .from(schema.auditLog)
    .leftJoin(users, eq(schema.auditLog.userId, users.id))
    .where(sql`${schema.auditLog.action} like 'team.%'`)
    .orderBy(sql`${schema.auditLog.createdAt} desc`)
    .limit(limit);
}
