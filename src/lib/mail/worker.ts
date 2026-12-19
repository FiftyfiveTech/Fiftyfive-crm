/**
 * Background jobs. Run every 5 minutes via /api/cron (Vercel Cron, any scheduler) or `npm run worker`.
 *  1. Re-activate snoozed prospects; move prospects with no reply after the closing step to the Marketing list
 *  2. Prepare email drafts for due steps (auto-approved if the rep's mailbox is in auto-send mode)
 *  3. Send queued "Send all" emails at their times, and auto-send emails inside each mailbox's sending window,
 *     never more than one per mailbox per run and never in bursts (spam protection), always within the daily cap
 *  4. Detect replies and bounces in each prospect's thread → stop the sequence
 *  5. Daily ICP list refill from Apollo (once per list per local day, after 07:00)
 *  6. Inbound lead emails (e.g. 55talent.com) → new leads
 */
import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lte, sql } from "drizzle-orm";
import { db, schema } from "@/db";
import type { Mailbox } from "@/db/schema";
import { systemCtx, type Ctx } from "@/lib/services/context";
import {
  completePart,
  flagReplied,
  markBounced,
  moveFinishedToMarketing,
  reactivateSnoozed,
  recordReply,
  refillList,
  renderStep,
  stepsForProspect,
} from "@/lib/services/inside-sales";
import { inboundSince, looksLikeUnsubscribe, MailError, sendEmail } from "./providers";
import { syncInboundSources } from "@/lib/services/inbound";

const { prospects, outbox, mailboxes, users, icpLists } = schema;

export function localParts(d: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone, hour: "numeric", hour12: false, weekday: "short", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return { hour: Number(get("hour")) % 24, weekday: get("weekday"), date: `${get("year")}-${get("month")}-${get("day")}` };
}

export function inSendWindow(mb: Pick<Mailbox, "timezone" | "sendWindowStart" | "sendWindowEnd">, now = new Date()) {
  const { hour, weekday } = localParts(now, mb.timezone);
  return !["Sat", "Sun"].includes(weekday) && hour >= mb.sendWindowStart && hour < mb.sendWindowEnd;
}

async function ownerUser(userId: string | null) {
  if (!userId) return null;
  return (await db.query.users.findFirst({ where: eq(users.id, userId), columns: { id: true, name: true, email: true, role: true } })) ?? null;
}

async function mailboxFor(userId: string) {
  return db.query.mailboxes.findFirst({ where: and(eq(mailboxes.userId, userId), eq(mailboxes.status, "CONNECTED")) });
}

/* --------------------------------- Drafts -------------------------------- */

export async function prepareDrafts(now = new Date()) {
  const due = await db.query.prospects.findMany({
    where: and(eq(prospects.status, "ACTIVE"), lte(prospects.nextDueAt, now), isNull(prospects.emailDoneAt), isNotNull(prospects.email), isNotNull(prospects.ownerId)),
    limit: 1000,
  });
  let created = 0;
  for (const p of due) {
    const steps = await stepsForProspect(p);
    const step = steps[p.currentStep];
    if (!step || step.channel !== "EMAIL") continue;
    const mb = await mailboxFor(p.ownerId!);
    if (!mb) continue;
    const exists = await db.query.outbox.findFirst({ where: and(eq(outbox.prospectId, p.id), eq(outbox.stepPosition, step.position)), columns: { id: true } });
    if (exists) continue;
    const first = await db.query.outbox.findFirst({ where: and(eq(outbox.prospectId, p.id), eq(outbox.status, "SENT")), orderBy: asc(outbox.sentAt), columns: { subject: true } });
    const { subject, body } = await renderStep(p.id, step, first?.subject);
    await db
      .insert(outbox)
      .values({
        prospectId: p.id,
        mailboxId: mb.id,
        stepPosition: step.position,
        toEmail: p.email!,
        subject: subject ?? "",
        body,
        status: mb.autoSend ? "APPROVED" : "DRAFT",
        approvedVia: mb.autoSend ? "SYSTEM" : null,
      })
      .onConflictDoNothing();
    created++;
  }
  return created;
}

/* ---------------------------------- Send --------------------------------- */

type OutboxRow = typeof outbox.$inferSelect;
type ProspectRow = typeof prospects.$inferSelect;

/** Emails already sent today from this mailbox, counted in the mailbox's own time zone. */
export async function sentToday(mb: Pick<Mailbox, "id" | "timezone">) {
  const [{ n }] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(outbox)
    .where(
      and(
        eq(outbox.mailboxId, mb.id),
        eq(outbox.status, "SENT"),
        sql`(${outbox.sentAt} at time zone ${mb.timezone})::date = (now() at time zone ${mb.timezone})::date`
      )
    );
  return n;
}

/**
 * Sends one outbox row that the caller has already set to SENDING, then records it:
 * outbox → SENT, prospect thread, touch, next step. On failure the row becomes FAILED
 * (and the mailbox NEEDS_RECONNECT when the provider says so). Used by the background
 * job and by "Send now", so both send the same way.
 */
export async function deliverOutbox(mb: Mailbox, o: OutboxRow, p: ProspectRow, ctx: Ctx) {
  let res: Awaited<ReturnType<typeof sendEmail>>;
  let inThread = false;
  try {
    const sameThread = p.threadId && p.mailboxId === mb.id;
    const steps = await stepsForProspect(p);
    const step = steps.find((s) => s.position === o.stepPosition);
    inThread = Boolean(sameThread && step?.replyInThread);
    res = await sendEmail(mb, {
      to: o.toEmail,
      subject: o.subject,
      body: o.body,
      threadId: inThread ? p.threadId : null,
      inReplyTo: inThread ? p.lastMessageId : null,
    });
  } catch (e) {
    const msg = (e as Error).message;
    await db.update(outbox).set({ status: "FAILED", scheduledFor: null, error: msg.slice(0, 500) }).where(eq(outbox.id, o.id));
    const reconnect = e instanceof MailError && e.reconnect;
    if (reconnect) await db.update(mailboxes).set({ status: "NEEDS_RECONNECT", lastError: msg }).where(eq(mailboxes.id, mb.id));
    return { ok: false as const, error: msg, reconnect };
  }
  // The email has left the inbox: from here on it is SENT, even if recording the rest fails,
  // so it can never be sent a second time.
  const sentAt = new Date();
  await db.update(outbox).set({ status: "SENT", sentAt, scheduledFor: null, providerMessageId: res.messageId, error: null }).where(eq(outbox.id, o.id));
  try {
    await db
      .update(prospects)
      .set({
        mailboxId: mb.id,
        threadId: inThread ? p.threadId : res.threadId,
        lastMessageId: res.rfcMessageId ?? res.messageId,
        lastSentAt: sentAt,
      })
      .where(eq(prospects.id, p.id));
    await completePart(ctx, p.id, "EMAIL", "SENT", { subject: o.subject, body: o.body, providerMessageId: res.messageId, step: o.stepPosition });
  } catch (e) {
    console.error(`Sent outbox ${o.id} but could not record the step:`, (e as Error).message);
  }
  return { ok: true as const };
}

/** Minimum gap between two background sends from the same mailbox (spam protection). */
export const MIN_GAP_MS = 7 * 60_000;

async function lastSentAt(mailboxId: string) {
  const r = await db.query.outbox.findFirst({ where: and(eq(outbox.mailboxId, mailboxId), eq(outbox.status, "SENT")), orderBy: desc(outbox.sentAt), columns: { sentAt: true } });
  return r?.sentAt ?? null;
}

export async function sendApproved(now = new Date()) {
  const mbs = await db.select().from(mailboxes).where(eq(mailboxes.status, "CONNECTED"));
  let sent = 0;
  const errors: string[] = [];
  for (const mb of mbs) {
    const n = await sentToday(mb);
    if (n >= mb.dailyCap) continue;
    const base = and(eq(outbox.mailboxId, mb.id), eq(outbox.status, "APPROVED"), eq(prospects.status, "ACTIVE"), eq(prospects.currentStep, outbox.stepPosition), isNull(prospects.emailDoneAt));
    // 1. "Send all" queue: the rep chose to send these; each goes out at its own time (already spaced 7–10 min).
    let rows = await db
      .select({ o: outbox, p: prospects })
      .from(outbox)
      .innerJoin(prospects, eq(outbox.prospectId, prospects.id))
      .where(and(base, isNotNull(outbox.scheduledFor), lte(outbox.scheduledFor, now)))
      .orderBy(asc(outbox.scheduledFor))
      .limit(1);
    // 2. Auto-send / approved by Claude: inside the sending window, at least 7 minutes after the last email.
    if (!rows.length) {
      if (!inSendWindow(mb, now)) continue;
      const last = await lastSentAt(mb.id);
      if (last && now.getTime() - last.getTime() < MIN_GAP_MS) continue;
      rows = await db
        .select({ o: outbox, p: prospects })
        .from(outbox)
        .innerJoin(prospects, eq(outbox.prospectId, prospects.id))
        .where(and(base, isNull(outbox.scheduledFor)))
        .orderBy(asc(outbox.updatedAt))
        .limit(Math.max(1, Math.min(mb.perRunLimit, 1)));
    }
    for (const { o, p } of rows) {
      const owner = await ownerUser(p.ownerId);
      if (!owner) continue;
      // Claim the row, so "Send now" and this job never send the same email twice.
      const claimed = await db.update(outbox).set({ status: "SENDING" }).where(and(eq(outbox.id, o.id), eq(outbox.status, "APPROVED"))).returning({ id: outbox.id });
      if (!claimed.length) continue;
      const ctx = { ...systemCtx(owner, p.workspace), actor: o.approvedVia === "CLAUDE" ? ("CLAUDE" as const) : o.approvedVia === "USER" ? ("USER" as const) : ("SYSTEM" as const) };
      const r = await deliverOutbox(mb, o, p, ctx);
      if (r.ok) sent++;
      else {
        errors.push(`${mb.email}: ${r.error}`);
        if (r.reconnect) break;
      }
    }
  }
  return { sent, errors };
}

/* --------------------------------- Replies ------------------------------- */

export async function syncReplies() {
  const mbs = await db.select().from(mailboxes).where(eq(mailboxes.status, "CONNECTED"));
  let replies = 0,
    bounces = 0;
  const errors: string[] = [];
  const since = new Date(Date.now() - 45 * 86_400_000);
  for (const mb of mbs) {
    const owner = await ownerUser(mb.userId);
    if (!owner) continue;
    const watched = await db
      .select()
      .from(prospects)
      .where(
        and(
          eq(prospects.mailboxId, mb.id),
          isNotNull(prospects.threadId),
          inArray(prospects.status, ["ACTIVE", "FINISHED", "MARKETING"]),
          gte(prospects.lastSentAt, since)
        )
      )
      .limit(500);
    for (const p of watched) {
      const ctx = systemCtx(owner, p.workspace);
      try {
        const inbound = await inboundSince(mb, p.threadId!, new Date(p.startedAt.getTime() - 60_000));
        if (!inbound.length) continue;
        const bounce = inbound.find((m) => m.isBounce);
        const human = inbound.filter((m) => !m.isBounce).sort((a, b) => b.date.getTime() - a.date.getTime())[0];
        if (human) {
          if (looksLikeUnsubscribe(human.snippet)) {
            await recordReply(ctx, p.id, { outcome: "UNSUBSCRIBE", note: human.snippet.slice(0, 300), channel: "EMAIL" });
          } else {
            await flagReplied(ctx, p.id, human.snippet, human.id);
          }
          replies++;
        } else if (bounce) {
          await markBounced(ctx, p.id, bounce.snippet);
          bounces++;
        }
      } catch (e) {
        errors.push(`${mb.email}/${p.id}: ${(e as Error).message}`);
        if (e instanceof MailError && e.reconnect) break;
      }
    }
    await db.update(mailboxes).set({ lastSyncAt: new Date() }).where(eq(mailboxes.id, mb.id));
  }
  return { replies, bounces, errors };
}

/* ------------------------------ Daily refill ----------------------------- */

export async function refillDueLists(now = new Date()) {
  if (!process.env.APOLLO_API_KEY) return { lists: 0, imported: 0, errors: ["APOLLO_API_KEY not set"] };
  const lists = await db
    .select({ l: icpLists, tz: users.timezone })
    .from(icpLists)
    .leftJoin(users, eq(icpLists.ownerId, users.id))
    .where(and(eq(icpLists.active, true), eq(icpLists.autoRefill, true)));
  let imported = 0,
    n = 0;
  const errors: string[] = [];
  for (const { l, tz } of lists) {
    const zone = tz ?? "Asia/Dubai";
    const local = localParts(now, zone);
    if (local.hour < 7 || ["Sat", "Sun"].includes(local.weekday)) continue;
    if (l.lastRefillAt && localParts(l.lastRefillAt, zone).date === local.date) continue;
    const owner = await ownerUser(l.ownerId);
    if (!owner) continue;
    const r = await refillList(systemCtx(owner, l.workspace), l.id);
    imported += r.imported;
    errors.push(...r.errors);
    n++;
  }
  return { lists: n, imported, errors };
}

export async function runWorker(now = new Date()) {
  const reactivated = await reactivateSnoozed();
  const marketing = await moveFinishedToMarketing(now);
  const refill = await refillDueLists(now);
  const drafts = await prepareDrafts(now);
  const send = await sendApproved(now);
  const sync = await syncReplies();
  const inbound = await syncInboundSources();
  return { at: now.toISOString(), reactivated, marketing, refill, drafts, send, sync, inbound };
}

