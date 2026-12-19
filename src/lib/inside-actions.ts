"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { cookies } from "next/headers";
import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { db, schema } from "@/db";
import { requireAdmin, requireUser, WS_COOKIE } from "@/lib/auth";
import type { IcpCriteria, Workspace } from "@/db/schema";
import { ApolloError, type ApolloProspect } from "@/lib/apollo";
import {
  createIcpList,
  importToList,
  emptyImportResult,
  markPartDone,
  previewIcpSearch,
  recordReply,
  refillList,
  removeMailbox as removeMailboxService,
  restartOutreach,
  deleteProspects as deleteProspectsService,
  checkProspectUpload,
  uploadProspects as uploadProspectsService,
  type UploadRow,
  updateIcpList,
  updateStep,
  type ImportResult,
} from "@/lib/services/inside-sales";
import { audit, ServiceError, type Ctx } from "@/lib/services/context";
import { createInboundSource, syncInboundSources } from "@/lib/services/inbound";
import { runWorker } from "@/lib/mail/worker";
import * as team from "@/lib/services/team";
import { saveEmailDraft, sendAllSpaced, sendLeadEmail, sendProspectEmailNow, unqueue } from "@/lib/mail/send-now";
import { isWorkspace, WORKSPACE_INFO, type ReplyOutcome } from "@/lib/constants";

const { outbox, mailboxes, inboundSources, users } = schema;

async function ctx(): Promise<Ctx> {
  const u = await requireUser();
  return { user: { id: u.id, name: u.name, email: u.email, role: u.role }, actor: "USER", workspace: u.workspace, allowedWorkspaces: u.workspaces };
}
const refresh = () => {
  for (const p of ["/today", "/icp", "/prospects", "/marketing", "/leads", "/pipeline", "/dashboard", "/settings", "/team"]) revalidatePath(p, "layout");
};

/** Switches the workspace for this browser (only to one the person can use). */
export async function setWorkspace(ws: string) {
  const u = await requireUser();
  if (!isWorkspace(ws) || !u.workspaces.includes(ws)) return { ok: false as const, error: "You don't have access to that workspace" };
  cookies().set(WS_COOKIE, ws, { path: "/", httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", maxAge: 60 * 60 * 24 * 365 });
  revalidatePath("/", "layout");
  return { ok: true as const, name: WORKSPACE_INFO[ws as Workspace].full };
}
const fail = (e: unknown) => ({ ok: false as const, error: e instanceof ServiceError || e instanceof ApolloError ? e.message : (e as Error).message ?? "Something went wrong" });

/* ------------------------------- ICP lists ------------------------------- */

export type IcpFormInput = {
  name: string;
  region: string;
  serviceLine: string;
  ownerId?: string;
  dailyLimit: number;
  revealEmails: boolean;
  autoRefill: boolean;
  criteria: IcpCriteria;
};

const criteriaSchema = z.object({
  titles: z.array(z.string()).default([]),
  locations: z.array(z.string()).default([]),
  employeeRanges: z.array(z.string()).default([]),
  industries: z.array(z.string()).default([]),
  keywords: z.string().optional(),
  hiringRoles: z.array(z.string()).default([]),
  jobLocations: z.array(z.string()).default([]),
  minOpenJobs: z.coerce.number().int().min(0).optional(),
  postedWithinDays: z.coerce.number().int().min(1).optional(),
});

export async function previewIcp(criteria: IcpCriteria, page = 1) {
  await requireUser();
  try {
    return { ok: true as const, result: await previewIcpSearch(criteriaSchema.parse(criteria), page) };
  } catch (e) {
    return fail(e);
  }
}

export async function createIcpAndImport(input: IcpFormInput, people: ApolloProspect[]) {
  const c = await ctx();
  try {
    const list = await createIcpList(c, {
      name: input.name,
      region: z.enum(schema.regionEnum.enumValues).parse(input.region),
      serviceLine: z.enum(schema.serviceLineEnum.enumValues).parse(input.serviceLine),
      ownerId: input.ownerId || c.user.id,
      dailyLimit: input.dailyLimit,
      revealEmails: input.revealEmails,
      autoRefill: input.autoRefill,
      criteria: criteriaSchema.parse(input.criteria),
    });
    const res: ImportResult = people.length ? await importToList(c, list.id, people) : emptyImportResult();
    refresh();
    return { ok: true as const, listId: list.id, result: res };
  } catch (e) {
    return fail(e);
  }
}

export async function refillNow(listId: string, count?: number) {
  const c = await ctx();
  try {
    const r = await refillList(c, listId, count);
    refresh();
    return { ok: true as const, result: r };
  } catch (e) {
    return fail(e);
  }
}

export async function toggleIcp(listId: string, field: "active" | "autoRefill", value: boolean) {
  const c = await ctx();
  await updateIcpList(c, listId, { [field]: value });
  refresh();
}

/* ------------------------------ Daily queue ------------------------------ */

/** Marks the email or LinkedIn part of a prospect's current step as done. */
export async function partDone(prospectId: string, part: "EMAIL" | "LINKEDIN", step?: number, note?: string) {
  try {
    const c = await ctx();
    if (part !== "EMAIL" && part !== "LINKEDIN") throw new ServiceError("Unknown part");
    const r = await markPartDone(c, z.string().uuid().parse(prospectId), part, note ? String(note).slice(0, 1000) : undefined, typeof step === "number" && Number.isInteger(step) ? step : undefined);
    refresh();
    return { ok: true as const, ...r, nextDueAt: r.nextDueAt?.toISOString() ?? null };
  } catch (e) {
    return fail(e);
  }
}

export async function restartProspect(prospectId: string) {
  try {
    await restartOutreach(await ctx(), z.string().uuid().parse(prospectId));
    refresh();
    return { ok: true as const };
  } catch (e) {
    return fail(e);
  }
}

export async function deleteProspects(ids: string[]) {
  try {
    const n = await deleteProspectsService(await ctx(), z.array(z.string().uuid()).min(1).max(1000).parse(ids));
    refresh();
    return { ok: true as const, deleted: n };
  } catch (e) {
    return fail(e);
  }
}

const uploadRow = z.object({
  firstName: z.string().max(200).optional(), lastName: z.string().max(200).optional(), title: z.string().max(300).optional(),
  company: z.string().max(300).optional(), email: z.string().max(320).optional(), linkedinUrl: z.string().max(500).optional(),
  city: z.string().max(200).optional(), country: z.string().max(200).optional(), phone: z.string().max(60).optional(),
});

/** Checks uploaded rows (email, LinkedIn, duplicates) before anything is added. */
export async function checkUpload(rows: UploadRow[]) {
  try {
    await ctx();
    return { ok: true as const, rows: await checkProspectUpload(z.array(uploadRow).max(2000).parse(rows)) };
  } catch (e) {
    return fail(e);
  }
}

export async function uploadProspects(listId: string, rows: UploadRow[]) {
  try {
    const r = await uploadProspectsService(await ctx(), z.string().uuid().parse(listId), z.array(uploadRow).max(2000).parse(rows));
    refresh();
    return { ok: true as const, ...r };
  } catch (e) {
    return fail(e);
  }
}

export async function saveReply(prospectId: string, input: { outcome: ReplyOutcome; note?: string; channel?: "EMAIL" | "LINKEDIN" | "CALL"; dealValue?: number | null }) {
  const c = await ctx();
  let leadId: string | null = null;
  try {
    leadId = (await recordReply(c, prospectId, input)).leadId;
  } catch (e) {
    return fail(e);
  }
  refresh();
  if (leadId) redirect(`/leads/${leadId}`);
  return { ok: true as const };
}

export async function updateDraft(id: string, subject: string, body: string) {
  const c = await ctx();
  await db.update(outbox).set({ subject, body }).where(and(eq(outbox.id, id), inArray(outbox.status, ["DRAFT", "APPROVED", "FAILED"])));
  await audit(c, "outbox.edit", "outbox", id);
  refresh();
}

export async function approveDrafts(ids: string[]) {
  const c = await ctx();
  if (!ids.length) return;
  await db
    .update(outbox)
    .set({ status: "APPROVED", approvedBy: c.user.id, approvedVia: "USER", error: null })
    .where(and(inArray(outbox.id, ids), inArray(outbox.status, ["DRAFT", "FAILED"])));
  await audit(c, "outbox.approve", "outbox", ids.join(","), { count: ids.length });
  refresh();
}

export async function unapproveDraft(id: string) {
  await ctx();
  await db.update(outbox).set({ status: "DRAFT", approvedVia: null }).where(and(eq(outbox.id, id), eq(outbox.status, "APPROVED")));
  refresh();
}

const emailEdit = z.object({ subject: z.string().max(300), body: z.string().max(20_000) });

/** Saves edits to a prospect's current email, creating the draft if needed. */
export async function saveEmail(prospectId: string, subject: string, body: string) {
  try {
    const c = await ctx();
    await saveEmailDraft(c, z.string().uuid().parse(prospectId), emailEdit.parse({ subject, body }));
  } catch (e) {
    return fail(e);
  }
  refresh();
  return { ok: true as const };
}

/** Sends a prospect's current email right now from the rep's own inbox (with their edits, if any). */
export async function sendNow(prospectId: string, edit?: { subject: string; body: string }) {
  try {
    const c = await ctx();
    const r = await sendProspectEmailNow(c, z.string().uuid().parse(prospectId), edit ? emailEdit.parse(edit) : null);
    refresh();
    return { ok: true as const, message: `Sent to ${r.to}` };
  } catch (e) {
    refresh();
    return fail(e);
  }
}

/**
 * "Send all": never a burst. The first email goes now (if nothing is queued yet), the rest are queued one every
 * 7–10 minutes and sent by the background job at their times. Up to 25 per click, within the daily limit.
 */
export async function sendAll(prospectIds: string[]) {
  try {
    const c = await ctx();
    const ids = z.array(z.string().uuid()).max(500).parse(prospectIds);
    const r = await sendAllSpaced(c, ids);
    refresh();
    const at = (d: Date | null) => (d ? d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Dubai" }) : "");
    const parts = [];
    if (r.sentNow) parts.push("Sent 1 now");
    if (r.queued) parts.push(`${r.queued} queued, one every 7–10 minutes (last at ${at(r.lastAt)})`);
    if (r.failed.length) parts.push(`${r.failed.length} not sent: ${r.failed[0].error}`);
    if (r.overCap) parts.push(`${r.overCap} left for later (daily limit or 25 per click)`);
    return { ok: true as const, message: parts.join(" · ") || "Nothing to send", ...r, lastAt: r.lastAt?.toISOString() ?? null };
  } catch (e) {
    return fail(e);
  }
}

/** Takes one email out of the Send all queue (or cancels the whole queue), back to drafts. */
export async function removeFromQueue(prospectId?: string) {
  try {
    const n = await unqueue(await ctx(), prospectId ? z.string().uuid().parse(prospectId) : undefined);
    refresh();
    return { ok: true as const, count: n };
  } catch (e) {
    return fail(e);
  }
}

/** A one-off email to a lead from the rep's own inbox, logged in the lead's activity. */
export async function emailLead(leadId: string, subject: string, body: string, inThread: boolean) {
  try {
    const c = await ctx();
    const r = await sendLeadEmail(c, z.string().uuid().parse(leadId), emailEdit.parse({ subject, body }), { inThread });
    revalidatePath(`/leads/${leadId}`);
    refresh();
    return { ok: true as const, message: `Sent to ${r.to}${r.inThread ? " (in the same thread)" : ""}` };
  } catch (e) {
    return fail(e);
  }
}

/** Lets an admin trigger the background run from the UI (sending still respects windows and caps). */
export async function runWorkerNow() {
  await requireAdmin();
  const r = await runWorker();
  refresh();
  return r;
}

/* ------------------------------- Settings -------------------------------- */

export async function updateMailbox(id: string, patch: { autoSend?: boolean; dailyCap?: number; sendWindowStart?: number; sendWindowEnd?: number; timezone?: string }) {
  const c = await ctx();
  const mb = await db.query.mailboxes.findFirst({ where: eq(mailboxes.id, id) });
  if (!mb || (mb.userId !== c.user.id && c.user.role !== "ADMIN")) throw new Error("Not your mailbox");
  await db.update(mailboxes).set(patch).where(eq(mailboxes.id, id));
  await audit(c, "mailbox.update", "mailbox", id, patch);
  refresh();
}

export async function disconnectMailbox(id: string) {
  const c = await ctx();
  const mb = await db.query.mailboxes.findFirst({ where: eq(mailboxes.id, id) });
  if (!mb || (mb.userId !== c.user.id && c.user.role !== "ADMIN")) throw new Error("Not your mailbox");
  await db.update(mailboxes).set({ status: "DISCONNECTED", accessToken: "", refreshToken: null }).where(eq(mailboxes.id, id));
  await audit(c, "mailbox.disconnect", "mailbox", id);
  refresh();
}

export async function removeMailbox(id: string) {
  await removeMailboxService(await ctx(), id);
  refresh();
}

export async function saveStep(stepId: string, fd: FormData) {
  const c = await ctx();
  await updateStep(c, stepId, {
    name: String(fd.get("name") ?? ""),
    dayOffset: Number(fd.get("dayOffset") ?? 0),
    subject: (String(fd.get("subject") ?? "").trim() || null) as string | null,
    body: String(fd.get("body") ?? ""),
    ...(fd.has("linkedinBody") ? { linkedinBody: String(fd.get("linkedinBody") ?? "").trim() || null } : {}),
  });
  refresh();
}

export async function saveProfile(fd: FormData) {
  const c = await ctx();
  await db
    .update(users)
    .set({ signature: String(fd.get("signature") ?? "").trim() || null, timezone: String(fd.get("timezone") ?? "Asia/Dubai") })
    .where(eq(users.id, c.user.id));
  refresh();
}

export async function addInboundSource(fd: FormData) {
  const c = await ctx();
  await createInboundSource(c, {
    name: String(fd.get("name") || "55talent.com"),
    mailboxId: String(fd.get("mailboxId")),
    matchFrom: String(fd.get("matchFrom") ?? ""),
    matchSubject: String(fd.get("matchSubject") ?? ""),
    ownerId: String(fd.get("ownerId") ?? "") || null,
    responseMinutes: Number(fd.get("responseMinutes") || 60),
  });
  refresh();
}

export async function toggleInboundSource(id: string, active: boolean) {
  await ctx();
  await db.update(inboundSources).set({ active }).where(eq(inboundSources.id, id));
  refresh();
}

export async function checkInboundNow() {
  await ctx();
  const r = await syncInboundSources();
  refresh();
  return r;
}

/* ------------------------------ Team & access ----------------------------- */


async function adminCtx(): Promise<Ctx> {
  const u = await requireAdmin();
  return { user: { id: u.id, name: u.name, email: u.email, role: u.role }, actor: "USER", workspace: u.workspace, allowedWorkspaces: u.workspaces };
}

const roleOf = (r: unknown): "ADMIN" | "REP" => (r === "ADMIN" ? "ADMIN" : "REP");
const wsOf = (w: unknown) => (Array.isArray(w) ? w.map(String) : []);

export async function inviteMember(input: { email: string; role: string; workspaces: string[] }) {
  try {
    const r = await team.inviteUser(await adminCtx(), { email: String(input.email ?? ""), role: roleOf(input.role), workspaces: wsOf(input.workspaces) });
    revalidatePath("/team");
    return { ok: true as const, link: r.link, emailed: r.emailed, from: r.from, emailError: r.emailError, email: r.email };
  } catch (e) {
    return fail(e);
  }
}

export async function resendInvite(inviteId: string) {
  try {
    const r = await team.resendInvite(await adminCtx(), inviteId);
    revalidatePath("/team");
    return { ok: true as const, link: r.link, emailed: r.emailed, from: r.from, emailError: r.emailError, email: r.email };
  } catch (e) {
    return fail(e);
  }
}

export async function revokeInvite(inviteId: string) {
  try {
    await team.revokeInvite(await adminCtx(), inviteId);
    revalidatePath("/team");
    return { ok: true as const };
  } catch (e) {
    return fail(e);
  }
}

export async function updateMember(userId: string, input: { role: string; workspaces: string[] }) {
  try {
    await team.updateMember(await adminCtx(), userId, { role: roleOf(input.role), workspaces: wsOf(input.workspaces) });
    revalidatePath("/team");
    return { ok: true as const };
  } catch (e) {
    return fail(e);
  }
}

export async function setMemberActive(userId: string, active: boolean) {
  try {
    await team.setMemberActive(await adminCtx(), userId, Boolean(active));
    revalidatePath("/team");
    return { ok: true as const };
  } catch (e) {
    return fail(e);
  }
}
