"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { db, schema } from "@/db";
import { requireAdmin, requireUser } from "@/lib/auth";
import type { IcpCriteria } from "@/db/schema";
import { ApolloError, type ApolloProspect } from "@/lib/apollo";
import {
  createIcpList,
  importToList,
  markStepDone,
  previewIcpSearch,
  recordReply,
  refillList,
  removeMailbox as removeMailboxService,
  skipStep,
  updateIcpList,
  updateStep,
  type ImportResult,
} from "@/lib/services/inside-sales";
import { audit, ServiceError, type Ctx } from "@/lib/services/context";
import { createInboundSource, syncInboundSources } from "@/lib/services/inbound";
import { runWorker } from "@/lib/mail/worker";
import { saveEmailDraft, sendLeadEmail, sendManyNow, sendProspectEmailNow } from "@/lib/mail/send-now";
import type { ReplyOutcome } from "@/lib/constants";

const { outbox, mailboxes, inboundSources, users } = schema;

async function ctx(): Promise<Ctx> {
  return { user: await requireUser(), actor: "USER" };
}
const refresh = () => {
  for (const p of ["/today", "/icp", "/prospects", "/leads", "/pipeline", "/dashboard", "/settings"]) revalidatePath(p, "layout");
};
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
    const res: ImportResult = people.length ? await importToList(c, list.id, people) : { imported: 0, skipped: 0, emailsRevealed: 0, errors: [] };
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

export async function stepDone(prospectId: string, note?: string) {
  const c = await ctx();
  try {
    await markStepDone(c, prospectId, note);
    refresh();
    return { ok: true as const };
  } catch (e) {
    return fail(e);
  }
}

export async function stepSkip(prospectId: string) {
  const c = await ctx();
  try {
    await skipStep(c, prospectId);
    refresh();
    return { ok: true as const };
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

/** Sends several prospects' current emails now (up to 25 per click, stops at the daily limit). */
export async function sendAllNow(prospectIds: string[]) {
  try {
    const c = await ctx();
    const ids = z.array(z.string().uuid()).max(500).parse(prospectIds);
    const r = await sendManyNow(c, ids);
    refresh();
    const parts = [`Sent ${r.sent}`];
    if (r.failed.length) parts.push(`${r.failed.length} not sent: ${r.failed[0].error}`);
    if (r.skipped) parts.push(`${r.skipped} left for the next click`);
    return { ok: true as const, message: parts.join(" · "), sent: r.sent, failed: r.failed.length };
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
