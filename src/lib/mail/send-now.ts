/**
 * Sending from the CRM on a rep's click ("Send now"), and saving edited emails as drafts.
 *
 * Send now goes out at once from the signed-in rep's own connected Gmail / Outlook. Because a person
 * chose to send it, it ignores the sending window and weekends that apply to background sending.
 * It still keeps every other protection: the mailbox's daily cap, only prospects still in their
 * sequence, only the current email step, never the same email twice, and replies stay in the thread.
 */
import { and, asc, desc, eq, inArray, isNotNull } from "drizzle-orm";
import { db, schema } from "@/db";
import type { SequenceStep } from "@/db/schema";
import { audit, ServiceError, type Ctx } from "@/lib/services/context";
import { logLeadActivity } from "@/lib/services/leads";
import { renderStep, stepsForProspect } from "@/lib/services/inside-sales";
import { sendEmail, MailError } from "./providers";
import { deliverOutbox, MIN_GAP_MS, sentToday } from "./worker";

const { outbox, prospects, mailboxes, icpLists, leads } = schema;

export type EmailEdit = { subject: string; body: string };

const MAX_SUBJECT = 300;
const endOfToday = () => {
  const d = new Date();
  d.setHours(23, 59, 59, 999);
  return d.getTime();
};
const MAX_BODY = 20_000;

function cleanEdit(e: EmailEdit): EmailEdit {
  const subject = e.subject.replace(/[\r\n]+/g, " ").trim();
  const body = e.body.replace(/\r\n/g, "\n").trim();
  if (!subject) throw new ServiceError("Add a subject before sending.");
  if (!body) throw new ServiceError("The email is empty.");
  if (subject.length > MAX_SUBJECT) throw new ServiceError(`Subject is too long (max ${MAX_SUBJECT} characters).`);
  if (body.length > MAX_BODY) throw new ServiceError("The email is too long.");
  return { subject, body };
}

/** The signed-in rep's connected mailbox, or a clear error saying what to do. */
export async function myMailbox(ctx: Ctx) {
  const mb = await db.query.mailboxes.findFirst({ where: eq(mailboxes.userId, ctx.user.id) });
  if (!mb) throw new ServiceError("Connect your Gmail or Outlook in Settings first.");
  if (mb.status !== "CONNECTED") throw new ServiceError(`Your mailbox ${mb.email} needs to be reconnected in Settings.`);
  return mb;
}

async function checkCap(mb: Awaited<ReturnType<typeof myMailbox>>) {
  const n = await sentToday(mb);
  if (n >= mb.dailyCap) {
    throw new ServiceError(`Daily limit reached: ${n} of ${mb.dailyCap} emails sent from ${mb.email} today. You can change the limit in Settings.`);
  }
}

/** The email a prospect's current step would send: subject and body as the rep will see them. */
export async function emailForStep(prospectId: string, step: SequenceStep) {
  const first = await db.query.outbox.findFirst({
    where: and(eq(outbox.prospectId, prospectId), eq(outbox.status, "SENT")),
    orderBy: asc(outbox.sentAt),
    columns: { subject: true },
  });
  return renderStep(prospectId, step, first?.subject);
}

/** Loads a prospect the rep may send to, with its current email step. */
async function sendableProspect(ctx: Ctx, prospectId: string) {
  const p = await db.query.prospects.findFirst({ where: eq(prospects.id, prospectId) });
  if (!p || p.workspace !== ctx.workspace) throw new ServiceError("Prospect not found.");
  if (p.ownerId !== ctx.user.id) {
    throw new ServiceError("Only the prospect's owner can send this email, because it goes from their own inbox.");
  }
  if (p.status !== "ACTIVE") throw new ServiceError(`This prospect is ${p.status.toLowerCase().replace("_", " ")}, so no more sequence emails go out.`);
  if (!p.email) throw new ServiceError("This prospect has no email address.");
  if (p.emailDoneAt) throw new ServiceError("This step's email has already been sent. Do the LinkedIn part to finish the step.");
  if (p.nextDueAt && p.nextDueAt.getTime() > endOfToday()) throw new ServiceError("This step isn't due yet.");
  const steps = await stepsForProspect(p);
  const step = steps[p.currentStep];
  if (!step || step.channel !== "EMAIL") throw new ServiceError("The current step for this prospect has no email.");
  return { p, step };
}

/** Creates or updates the outbox row for the prospect's current step. Returns it. */
async function upsertDraft(ctx: Ctx, prospectId: string, edit: EmailEdit | null) {
  const { p, step } = await sendableProspect(ctx, prospectId);
  const mb = await myMailbox(ctx);
  const existing = await db.query.outbox.findFirst({ where: and(eq(outbox.prospectId, p.id), eq(outbox.stepPosition, step.position)) });
  if (existing?.status === "SENT") throw new ServiceError("This email has already been sent.");
  if (existing?.status === "SENDING") throw new ServiceError("This email is being sent right now.");

  const content = edit ? cleanEdit(edit) : existing ? { subject: existing.subject, body: existing.body } : await emailForStep(p.id, step);
  if (!existing) {
    await db
      .insert(outbox)
      .values({ prospectId: p.id, mailboxId: mb.id, stepPosition: step.position, toEmail: p.email!, subject: content.subject ?? "", body: content.body, status: "DRAFT" })
      .onConflictDoNothing();
  } else {
    await db
      .update(outbox)
      .set({ subject: content.subject ?? "", body: content.body, toEmail: p.email!, mailboxId: mb.id, error: null, ...(existing.status === "CANCELLED" ? { status: "DRAFT" as const } : {}) })
      .where(and(eq(outbox.id, existing.id), inArray(outbox.status, ["DRAFT", "APPROVED", "FAILED", "CANCELLED"])));
  }
  const row = await db.query.outbox.findFirst({ where: and(eq(outbox.prospectId, p.id), eq(outbox.stepPosition, step.position)) });
  if (!row) throw new ServiceError("Could not save the email.");
  return { row, p, mb };
}

/** Saves the rep's edits to the prospect's current email (creating the draft if there isn't one yet). */
export async function saveEmailDraft(ctx: Ctx, prospectId: string, edit: EmailEdit) {
  const { row } = await upsertDraft(ctx, prospectId, edit);
  await audit(ctx, "outbox.edit", "outbox", row.id);
  return row;
}

/** Sends the prospect's current email now, with the rep's edits if given. */
export async function sendProspectEmailNow(ctx: Ctx, prospectId: string, edit: EmailEdit | null) {
  const { row, mb } = await upsertDraft(ctx, prospectId, edit);
  await checkCap(mb);
  // Claim the row: only one click (or the background job) can send it.
  const [claimed] = await db
    .update(outbox)
    .set({ status: "SENDING", scheduledFor: null, approvedBy: ctx.user.id, approvedVia: ctx.actor === "CLAUDE" ? "CLAUDE" : "USER", error: null })
    .where(and(eq(outbox.id, row.id), inArray(outbox.status, ["DRAFT", "APPROVED", "FAILED", "CANCELLED"])))
    .returning();
  if (!claimed) throw new ServiceError("This email is already being sent.");
  const p = await db.query.prospects.findFirst({ where: eq(prospects.id, prospectId) });
  const r = await deliverOutbox(mb, claimed, p!, ctx);
  await audit(ctx, "outbox.send_now", "outbox", claimed.id, { ok: r.ok });
  if (!r.ok) {
    throw new ServiceError(r.reconnect ? `Not sent: your mailbox needs to be reconnected in Settings (${r.error}).` : `Not sent: ${r.error}`);
  }
  return { to: claimed.toEmail, subject: claimed.subject };
}

/* ------------------------------ Send all (spaced) ------------------------------ */

/** Gap between queued emails: 7–10 minutes, random so the sending pattern looks natural. */
export const queueGapMs = () => Math.round((7 + Math.random() * 3) * 60) * 1000;

/** Emails waiting in the rep's "Send all" queue, earliest first. */
export async function myQueue(ctx: Ctx) {
  const mb = await db.query.mailboxes.findFirst({ where: eq(mailboxes.userId, ctx.user.id) });
  if (!mb) return [];
  return db
    .select({ id: outbox.id, prospectId: outbox.prospectId, scheduledFor: outbox.scheduledFor, toEmail: outbox.toEmail })
    .from(outbox)
    .innerJoin(prospects, eq(outbox.prospectId, prospects.id))
    .where(and(eq(outbox.mailboxId, mb.id), eq(outbox.status, "APPROVED"), isNotNull(outbox.scheduledFor), eq(prospects.workspace, ctx.workspace)))
    .orderBy(asc(outbox.scheduledFor));
}

/**
 * "Send all": never a burst. If nothing is queued yet, the first email goes now; the rest are queued one every
 * 7–10 minutes after the last one (the background job sends each at its time). Stops at the mailbox's daily cap.
 */
export async function sendAllSpaced(ctx: Ctx, prospectIds: string[], max = 25) {
  const mb = await myMailbox(ctx);
  const capLeft = mb.dailyCap - (await sentToday(mb)) - (await queuedCount(mb.id));
  const ids = prospectIds.slice(0, Math.max(0, Math.min(max, capLeft)));
  const overCap = Math.max(0, prospectIds.length - ids.length);
  if (!ids.length) throw new ServiceError(`Daily limit reached (${mb.dailyCap} emails from ${mb.email}). The rest can go tomorrow.`);
  const last = await db.query.outbox.findFirst({
    where: and(eq(outbox.mailboxId, mb.id), eq(outbox.status, "APPROVED"), isNotNull(outbox.scheduledFor)),
    orderBy: desc(outbox.scheduledFor),
    columns: { scheduledFor: true },
  });
  // Spaced from whatever went out last: the end of the queue, or the last email sent from this mailbox.
  const lastSent = await db.query.outbox.findFirst({ where: and(eq(outbox.mailboxId, mb.id), eq(outbox.status, "SENT")), orderBy: desc(outbox.sentAt), columns: { sentAt: true } });
  const recent = lastSent?.sentAt && Date.now() - lastSent.sentAt.getTime() < MIN_GAP_MS ? lastSent.sentAt.getTime() : null;
  let t = last?.scheduledFor?.getTime() ?? recent;
  let sentNow = 0,
    queued = 0;
  const failed: { prospectId: string; error: string }[] = [];
  for (const id of ids) {
    try {
      if (t === null) {
        await sendProspectEmailNow(ctx, id, null);
        sentNow++;
        t = Date.now();
      } else {
        const { row } = await upsertDraft(ctx, id, null);
        if (row.status === "APPROVED" && row.scheduledFor) continue; // already queued
        const at = Math.max(t + queueGapMs(), Date.now() + 60_000);
        const [q] = await db
          .update(outbox)
          .set({ status: "APPROVED", scheduledFor: new Date(at), approvedBy: ctx.user.id, approvedVia: ctx.actor === "CLAUDE" ? "CLAUDE" : "USER", error: null })
          .where(and(eq(outbox.id, row.id), inArray(outbox.status, ["DRAFT", "FAILED", "CANCELLED", "APPROVED"])))
          .returning({ id: outbox.id });
        if (q) {
          queued++;
          t = at;
        }
      }
    } catch (e) {
      failed.push({ prospectId: id, error: (e as Error).message });
      if (/reconnect|Connect your Gmail/.test((e as Error).message)) break;
    }
  }
  await audit(ctx, "outbox.send_all", "mailbox", mb.id, { sentNow, queued, failed: failed.length });
  return { sentNow, queued, lastAt: t ? new Date(t) : null, failed, overCap };
}

async function queuedCount(mailboxId: string) {
  const rows = await db.select({ id: outbox.id }).from(outbox).where(and(eq(outbox.mailboxId, mailboxId), eq(outbox.status, "APPROVED"), isNotNull(outbox.scheduledFor)));
  return rows.length;
}

/** Takes one email (or the whole queue when no id is given) out of the queue, back to drafts. */
export async function unqueue(ctx: Ctx, prospectId?: string) {
  const mb = await db.query.mailboxes.findFirst({ where: eq(mailboxes.userId, ctx.user.id) });
  if (!mb) return 0;
  const rows = await db
    .update(outbox)
    .set({ status: "DRAFT", scheduledFor: null })
    .where(and(eq(outbox.mailboxId, mb.id), eq(outbox.status, "APPROVED"), isNotNull(outbox.scheduledFor), prospectId ? eq(outbox.prospectId, prospectId) : undefined))
    .returning({ id: outbox.id });
  await audit(ctx, prospectId ? "outbox.unqueue" : "outbox.cancel_queue", "mailbox", mb.id, { count: rows.length });
  return rows.length;
}

/* ------------------------------ Lead emails ------------------------------ */

/**
 * A one-off email to a lead from the rep's own inbox, logged in the lead's activity.
 * If the lead came from outreach sent from this same mailbox, it can go as a reply in that thread.
 */
export async function sendLeadEmail(ctx: Ctx, leadId: string, edit: EmailEdit, opts: { inThread?: boolean } = {}) {
  const lead = await db.query.leads.findFirst({ where: eq(leads.id, leadId) });
  if (!lead) throw new ServiceError("Lead not found.");
  if (lead.ownerId && lead.ownerId !== ctx.user.id && ctx.user.role !== "ADMIN") {
    throw new ServiceError("Only the lead's owner or an admin can email this lead.");
  }
  if (!lead.email) throw new ServiceError("This lead has no email address. Add one with Edit.");
  const { subject, body } = cleanEdit(edit);
  const mb = await myMailbox(ctx);
  await checkCap(mb);

  const thread = opts.inThread ? await leadThread(leadId, mb.id) : null;
  let res: Awaited<ReturnType<typeof sendEmail>>;
  try {
    res = await sendEmail(mb, { to: lead.email, subject, body, threadId: thread?.threadId ?? null, inReplyTo: thread?.lastMessageId ?? null });
  } catch (e) {
    const msg = (e as Error).message;
    if (e instanceof MailError && e.reconnect) {
      await db.update(mailboxes).set({ status: "NEEDS_RECONNECT", lastError: msg }).where(eq(mailboxes.id, mb.id));
      throw new ServiceError(`Not sent: your mailbox needs to be reconnected in Settings (${msg}).`);
    }
    throw new ServiceError(`Not sent: ${msg}`);
  }
  if (thread) {
    await db.update(prospects).set({ lastMessageId: res.rfcMessageId ?? res.messageId, lastSentAt: new Date() }).where(eq(prospects.id, thread.prospectId));
  }
  await logLeadActivity(ctx, leadId, "EMAIL", `Sent from ${mb.email} to ${lead.email}\nSubject: ${subject}\n\n${body}`);
  await audit(ctx, "lead.email_sent", "lead", leadId, { mailbox: mb.email, inThread: Boolean(thread) });
  return { to: lead.email, subject, inThread: Boolean(thread) };
}

/** The outreach thread this lead came from, if it was sent from the given mailbox. */
export async function leadThread(leadId: string, mailboxId: string) {
  const p = await db.query.prospects.findFirst({
    where: and(eq(prospects.leadId, leadId), eq(prospects.mailboxId, mailboxId)),
    columns: { id: true, threadId: true, lastMessageId: true },
  });
  if (!p?.threadId) return null;
  const first = await db.query.outbox.findFirst({
    where: and(eq(outbox.prospectId, p.id), eq(outbox.status, "SENT")),
    orderBy: asc(outbox.sentAt),
    columns: { subject: true },
  });
  return { prospectId: p.id, threadId: p.threadId, lastMessageId: p.lastMessageId, subject: first?.subject ?? null };
}
