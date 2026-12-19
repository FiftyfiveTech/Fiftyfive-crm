/**
 * Tests "Send now" (prospect emails sent on a rep's click), saving edited drafts, and one-off lead emails,
 * with Gmail and Outlook mocked at the HTTP layer.
 * Run: npx tsx scripts/test/send-now.ts   (needs DATABASE_URL to a DISPOSABLE database — it truncates tables)
 */
import "dotenv/config";
import assert from "node:assert/strict";
import bcrypt from "bcryptjs";
import { and, eq, sql } from "drizzle-orm";
import { db, schema } from "../../src/db";
import * as IS from "../../src/lib/services/inside-sales";
import { connectMailbox } from "../../src/lib/mail/providers";
import { runWorker } from "../../src/lib/mail/worker";
import { myQueue, saveEmailDraft, sendAllSpaced, sendLeadEmail, sendProspectEmailNow, unqueue } from "../../src/lib/mail/send-now";

const REP1 = "rep.one@example.test";
const REP2 = "rep.two@example.test";

/* ----------------------------- HTTP mocks ----------------------------- */
type Sent = { id: string; threadId: string; to: string; subject: string; body: string; inReplyTo?: string; via: "gmail" | "outlook" };
const sent: Sent[] = [];
let gid = 0;
let failNextFor: string | null = null; // the next Gmail send to this address fails with HTTP 500
let slowGmail = 0; // ms delay on Gmail sends, to test two clicks at once
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === "string" ? input : input.toString();
  const method = init?.method ?? "GET";
  const body = init?.body ? String(init.body) : "";
  if (url === "https://oauth2.googleapis.com/token" || url.includes("login.microsoftonline.com")) {
    return json({ access_token: `at_${Date.now()}`, refresh_token: "rt", expires_in: 3600 });
  }
  if (url === "https://gmail.googleapis.com/gmail/v1/users/me/profile") return json({ emailAddress: REP1 });
  if (url === "https://gmail.googleapis.com/gmail/v1/users/me/messages/send") {
    const b = JSON.parse(body);
    const raw = Buffer.from(b.raw, "base64url").toString("utf8");
    const subjectRaw = raw.match(/^Subject: (.*)$/m)![1];
    const subject = subjectRaw.startsWith("=?UTF-8?B?") ? Buffer.from(subjectRaw.slice(10, -2), "base64").toString("utf8") : subjectRaw;
    const to = raw.match(/^To: (.*)$/m)![1];
    const inReplyTo = raw.match(/^In-Reply-To: (.*)$/m)?.[1];
    const text = Buffer.from(raw.split("\r\n\r\n")[1].replace(/\r\n/g, ""), "base64").toString("utf8");
    if (slowGmail) await new Promise((r) => setTimeout(r, slowGmail));
    if (failNextFor && to.includes(failNextFor)) { failNextFor = null; return json({ error: { message: "Backend Error" } }, 500); }
    const id = `g${++gid}`;
    sent.push({ id, threadId: b.threadId ?? `t${id}`, to, subject, body: text, inReplyTo, via: "gmail" });
    return json({ id, threadId: b.threadId ?? `t${id}` });
  }
  const gMsg = url.match(/gmail\/v1\/users\/me\/messages\/([^/?]+)\?format=metadata/);
  if (gMsg) return json({ payload: { headers: [{ name: "Message-ID", value: `<${gMsg[1]}@mail.gmail.com>` }] } });
  if (url.startsWith("https://graph.microsoft.com/v1.0/me?")) return json({ mail: REP2, userPrincipalName: REP2 });
  if (url === "https://graph.microsoft.com/v1.0/me/messages" && method === "POST") {
    const b = JSON.parse(body);
    const id = `m${++gid}`;
    sent.push({ id, threadId: `conv_${id}`, to: b.toRecipients[0].emailAddress.address, subject: b.subject, body: b.body.content, via: "outlook" });
    return json({ id, conversationId: `conv_${id}` });
  }
  const gm = url.match(/graph\.microsoft\.com\/v1\.0\/me\/messages\/([^/?]+)(\/send)?(\?.*)?$/);
  if (gm && gm[2] === "/send") return new Response(null, { status: 202 });
  if (gm && method === "GET") return json({ conversationId: `conv_${gm[1]}`, internetMessageId: `<${gm[1]}@outlook>` });
  throw new Error(`Unmocked fetch: ${method} ${url}`);
}) as typeof fetch;

/* -------------------------------- Test -------------------------------- */
const log = (...a: unknown[]) => console.log("✓", ...a);
const byId = (id: string) => db.query.prospects.findFirst({ where: eq(schema.prospects.id, id) });
const outboxFor = (pid: string, pos: number) =>
  db.query.outbox.findFirst({ where: and(eq(schema.outbox.prospectId, pid), eq(schema.outbox.stepPosition, pos)) });
async function rejects(p: Promise<unknown>, re: RegExp, what: string) {
  await assert.rejects(p, (e: Error) => { assert.match(e.message, re, what); return true; });
}

async function main() {
  await db.execute(sql`truncate users, companies, leads, activities, icp_lists, prospects, touches, outbox, mailboxes, audit_log, sequences cascade`);
  IS.clearStepCache();
  const [u1] = await db.insert(schema.users).values({ name: "Rep One", email: REP1, role: "REP", passwordHash: await bcrypt.hash("test-password", 10), signature: "Rep One\nFiftyFive Technologies" }).returning();
  const [u2] = await db.insert(schema.users).values({ name: "Rep Two", email: REP2, role: "REP", passwordHash: await bcrypt.hash("test-password", 10) }).returning();
  const ctx1 = { user: { id: u1.id, name: u1.name, email: u1.email, role: "REP" as const }, actor: "USER" as const, workspace: "SOFTWARE" as const };
  const ctx2 = { user: { id: u2.id, name: u2.name, email: u2.email, role: "REP" as const }, actor: "USER" as const, workspace: "SOFTWARE" as const };

  // Rep 1 on Gmail in review mode, with a sending window that is CLOSED right now:
  // Send now is a person's click, so it must still go out.
  const mb1 = await connectMailbox("GOOGLE", u1.id, "code1");
  const nowHour = new Date().getUTCHours();
  await db.update(schema.mailboxes).set({ timezone: "UTC", sendWindowStart: (nowHour + 2) % 24, sendWindowEnd: (nowHour + 3) % 24 || 24, dailyCap: 50 }).where(eq(schema.mailboxes.id, mb1));
  const mb2 = await connectMailbox("MICROSOFT", u2.id, "code2");

  const list = await IS.createIcpList(ctx1, { name: "Send-now test list", region: "MIDDLE_EAST", serviceLine: "STAFF_AUGMENTATION", dailyLimit: 10, criteria: { titles: [], locations: [], employeeRanges: [], industries: [], hiringRoles: [], jobLocations: [] } });
  const mk = (first: string, owner: string, email: string | null = `${first.toLowerCase()}@acme-test.example`) =>
    db.insert(schema.prospects).values({ icpListId: list.id, ownerId: owner, firstName: first, lastName: "Test", title: "CTO", email, linkedinUrl: `https://www.linkedin.com/in/${first.toLowerCase()}-test`, nextDueAt: new Date(Date.now() - 60_000) }).returning().then((r) => r[0]);
  const A = await mk("Amal", u1.id);
  const B = await mk("Bilal", u1.id);
  const C = await mk("Chen", u1.id);
  const D = await mk("Dana", u2.id);
  const E = await mk("Eli", u1.id, null);
  const F = await mk("Farah", u1.id);

  // 1. Edit and save a draft before any background job has run
  await saveEmailDraft(ctx1, A.id, { subject: "Quick question, Amal", body: "Hi Amal,\n\nEdited by the rep.\n\nRep One" });
  let o = await outboxFor(A.id, 0);
  assert.equal(o?.status, "DRAFT"); assert.equal(o?.subject, "Quick question, Amal"); assert.match(o!.body, /Edited by the rep/);
  log("Edited email saved as a draft without waiting for the background job");

  // 2. Send now with further edits, outside the sending window
  await sendProspectEmailNow(ctx1, A.id, { subject: "Quick question for Amal", body: "Hi Amal,\n\nFinal edit before sending.\n\nRep One" });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, "amal@acme-test.example"); assert.equal(sent[0].subject, "Quick question for Amal"); assert.match(sent[0].body, /Final edit before sending/);
  o = await outboxFor(A.id, 0);
  assert.equal(o?.status, "SENT"); assert.equal(o?.approvedVia, "USER"); assert.equal(o?.approvedBy, u1.id);
  let a = await byId(A.id);
  assert.equal(a!.currentStep, 0, "still step 1 until the LinkedIn part is done"); assert.ok(a!.emailDoneAt, "email part marked done"); assert.ok(a!.threadId); assert.equal(a!.mailboxId, mb1);
  const touch = await db.query.touches.findFirst({ where: eq(schema.touches.prospectId, A.id) });
  assert.equal(touch?.kind, "SENT"); assert.equal(touch?.actor, "USER");
  const aud = await db.query.auditLog.findFirst({ where: eq(schema.auditLog.action, "outbox.send_now") });
  assert.ok(aud, "send is audit-logged");
  log("Send now: edited email sent at once from Gmail (even outside the sending window), email part done, logged");

  // 3. Guardrails
  await rejects(sendProspectEmailNow(ctx1, A.id, null), /already been sent/, "the step's email can't go twice");
  await rejects(sendProspectEmailNow({ ...ctx1, workspace: "GAMING" }, B.id, null), /not found/, "not from the other workspace");
  await rejects(sendProspectEmailNow(ctx1, D.id, null), /Only the prospect's owner/, "can't send from someone else's prospect");
  await rejects(sendProspectEmailNow(ctx1, E.id, null), /no email address/, "no address");
  await rejects(sendProspectEmailNow(ctx1, F.id, { subject: "  ", body: "Hi" }), /Add a subject/, "empty subject");
  await db.update(schema.prospects).set({ status: "UNSUBSCRIBED" }).where(eq(schema.prospects.id, F.id));
  await rejects(sendProspectEmailNow(ctx1, F.id, null), /unsubscribed/, "unsubscribed never emailed");
  assert.equal(sent.length, 1, "none of those sent anything");
  log("Blocked: email already sent for this step, other workspace, another rep's prospect, no address, empty subject, unsubscribed");

  // 4. No draft yet → sends the sequence email as written
  await sendProspectEmailNow(ctx1, B.id, null);
  assert.equal(sent.length, 2); assert.match(sent[1].body, /Bilal/); assert.match(sent[1].body, /Rep One/);
  log("Send now without edits sends the sequence email (personalised, with signature)");

  // 5. Two clicks at once → exactly one email
  slowGmail = 150;
  const both = await Promise.allSettled([sendProspectEmailNow(ctx1, C.id, null), sendProspectEmailNow(ctx1, C.id, null)]);
  slowGmail = 0;
  assert.equal(sent.filter((s) => s.to.startsWith("chen@")).length, 1, "only one email to Chen");
  assert.equal(both.filter((r) => r.status === "fulfilled").length, 1);
  log("Double click: exactly one email sent");

  // 6. Send failure → FAILED, step unchanged, retry works
  const G = await mk("Gita", u1.id);
  failNextFor = "gita@";
  await rejects(sendProspectEmailNow(ctx1, G.id, null), /Not sent/, "send failure reported");
  assert.equal((await outboxFor(G.id, 0))?.status, "FAILED");
  assert.equal((await byId(G.id))!.currentStep, 0, "step not advanced on failure");
  await sendProspectEmailNow(ctx1, G.id, null);
  assert.equal((await outboxFor(G.id, 0))?.status, "SENT");
  log("Failed send is shown, nothing advances, and a retry sends it");

  // 7. Follow-up: not before its day; then in the same thread, as Re: <edited subject>
  await IS.markPartDone(ctx1, A.id, "LINKEDIN", "Connection request sent", 0);
  a = await byId(A.id);
  assert.equal(a!.currentStep, 1);
  await rejects(sendProspectEmailNow(ctx1, A.id, null), /isn't due yet/, "follow-up 1 waits for day 4");
  await db.update(schema.prospects).set({ nextDueAt: new Date(Date.now() - 1000) }).where(eq(schema.prospects.id, A.id));
  await sendProspectEmailNow(ctx1, A.id, null);
  const fu = sent[sent.length - 1];
  a = await byId(A.id);
  assert.equal(fu.threadId, sent[0].threadId, "same Gmail thread");
  assert.ok(fu.inReplyTo, "In-Reply-To set");
  assert.equal(fu.subject, "Re: Quick question for Amal");
  log("Follow-up not sent before its day; then sent in the same thread as 'Re: <the subject the rep sent>'");

  // 8. Background job and Send now don't double-send an approved email
  const H = await mk("Hana", u1.id);
  await saveEmailDraft(ctx1, H.id, { subject: "Hello Hana", body: "Hi Hana" });
  await db.update(schema.outbox).set({ status: "APPROVED" }).where(eq(schema.outbox.prospectId, H.id));
  await sendProspectEmailNow(ctx1, H.id, null);
  await db.update(schema.mailboxes).set({ sendWindowStart: 0, sendWindowEnd: 24 }).where(eq(schema.mailboxes.id, mb1));
  const tue = new Date(); tue.setUTCHours(10, 0, 0, 0); tue.setUTCDate(tue.getUTCDate() + ((2 - tue.getUTCDay() + 7) % 7 || 7));
  await db.update(schema.icpLists).set({ lastRefillAt: tue, autoRefill: false }).where(eq(schema.icpLists.id, list.id));
  await runWorker(tue);
  assert.equal(sent.filter((s) => s.to.startsWith("hana@")).length, 1, "Hana got one email");
  log("A scheduled email sent with Send now is not sent again by the background job");

  // 9. Daily cap applies to Send now
  const sentToday = (await db.select({ n: sql<number>`count(*)::int` }).from(schema.outbox).where(and(eq(schema.outbox.mailboxId, mb1), eq(schema.outbox.status, "SENT"))))[0].n;
  await db.update(schema.mailboxes).set({ dailyCap: sentToday }).where(eq(schema.mailboxes.id, mb1));
  const I = await mk("Imran", u1.id);
  await rejects(sendProspectEmailNow(ctx1, I.id, null), /Daily limit reached/, "cap enforced");
  assert.notEqual((await outboxFor(I.id, 0))?.status, "SENT");
  log(`Daily cap enforced on Send now (${sentToday}/${sentToday})`);

  // 10. Send all: first email now (if nothing went out in the last 7 minutes), the rest queued 7–10 minutes apart, within the cap
  await db.update(schema.mailboxes).set({ dailyCap: sentToday + 3 }).where(eq(schema.mailboxes.id, mb1));
  const J = await mk("Jana", u1.id); const K = await mk("Kofi", u1.id); const M = await mk("Maya", u1.id);
  let many = await sendAllSpaced(ctx1, [I.id, J.id, K.id, M.id]);
  assert.equal(many.sentNow, 0, "an email went out less than 7 minutes ago, so nothing goes this second");
  assert.equal(many.queued, 3); assert.equal(many.overCap, 1, "the 4th is over the daily cap");
  let q = await myQueue(ctx1);
  assert.equal(q.length, 3);
  const gaps = q.slice(1).map((x, i) => (x.scheduledFor!.getTime() - q[i].scheduledFor!.getTime()) / 60_000);
  assert.ok(gaps.every((g) => g >= 7 && g <= 10.01), `queued 7–10 minutes apart (${gaps.map((g) => g.toFixed(1)).join(", ")})`);
  assert.equal((await outboxFor(I.id, 0))?.status, "APPROVED");
  // Remove one, then cancel the rest
  assert.equal(await unqueue(ctx1, J.id), 1);
  assert.equal((await outboxFor(J.id, 0))?.status, "DRAFT");
  assert.equal((await myQueue(ctx1)).length, 2);
  assert.equal(await unqueue(ctx1), 2);
  assert.equal((await myQueue(ctx1)).length, 0);
  // Nothing sent recently → the first goes straight away
  await db.update(schema.outbox).set({ sentAt: new Date(Date.now() - 30 * 60_000) }).where(eq(schema.outbox.mailboxId, mb1));
  many = await sendAllSpaced(ctx1, [I.id, J.id]);
  assert.equal(many.sentNow, 1); assert.equal(many.queued, 1);
  q = await myQueue(ctx1);
  const wait = (q[0].scheduledFor!.getTime() - Date.now()) / 60_000;
  assert.ok(wait > 6.9 && wait <= 10.01, `second email ~7–10 minutes after the first (${wait.toFixed(1)})`);
  // The background job sends the queued one at its time, even outside the sending window
  await db.update(schema.mailboxes).set({ sendWindowStart: (new Date().getUTCHours() + 2) % 24, sendWindowEnd: (new Date().getUTCHours() + 3) % 24 || 24, dailyCap: 500 }).where(eq(schema.mailboxes.id, mb1));
  const n0 = sent.length;
  await runWorker(new Date(Date.now() + 2 * 60_000));
  assert.equal(sent.length, n0, "not before its time");
  await runWorker(new Date(q[0].scheduledFor!.getTime() + 1000));
  assert.equal(sent.length, n0 + 1, "sent at its time");
  assert.equal((await outboxFor(q[0].prospectId, 0))?.status, "SENT");
  log("Send all: never a burst; first now only if nothing went out in 7 min, rest queued 7–10 min apart, cap respected, cancel/remove work");

  // 11. Outlook works too
  await sendProspectEmailNow(ctx2, D.id, { subject: "Hello Dana", body: "Hi Dana,\n\nFrom Outlook." });
  const last = sent[sent.length - 1];
  assert.equal(last.via, "outlook"); assert.equal(last.subject, "Hello Dana");
  assert.equal((await byId(D.id))!.mailboxId, mb2);
  log("Send now from Outlook");

  // 12. Lead emails: in the outreach thread, or a fresh email; logged; owner-only
  await db.update(schema.mailboxes).set({ dailyCap: 500 }).where(eq(schema.mailboxes.id, mb1));
  const [lead] = await db.insert(schema.leads).values({ workspace: "SOFTWARE", firstName: "Amal", lastName: "Test", email: "amal@acme-test.example", ownerId: u1.id, region: "MIDDLE_EAST", serviceLine: "STAFF_AUGMENTATION", source: "ICP_OUTREACH" }).returning();
  await db.update(schema.prospects).set({ leadId: lead.id }).where(eq(schema.prospects.id, A.id));
  const r1 = await sendLeadEmail(ctx1, lead.id, { subject: "Re: Quick question for Amal", body: "Hi Amal,\n\nThanks for the call." }, { inThread: true });
  assert.equal(r1.inThread, true);
  assert.equal(sent[sent.length - 1].threadId, sent[0].threadId, "lead email in the outreach thread");
  const r2 = await sendLeadEmail(ctx1, lead.id, { subject: "Proposal", body: "Hi Amal,\n\nProposal attached in the link." }, { inThread: false });
  assert.equal(r2.inThread, false); assert.notEqual(sent[sent.length - 1].threadId, sent[0].threadId);
  const acts = await db.query.activities.findMany({ where: eq(schema.activities.leadId, lead.id) });
  assert.equal(acts.filter((x) => x.type === "EMAIL").length, 2);
  assert.match(acts.find((x) => /Proposal/.test(x.body))!.body, /Sent from rep\.one@example\.test/);
  assert.ok((await db.query.leads.findFirst({ where: eq(schema.leads.id, lead.id) }))!.lastContactedAt, "last contacted updated");
  await rejects(sendLeadEmail(ctx2, lead.id, { subject: "Hi", body: "Hi" }), /owner or an admin/, "other rep blocked");
  const [noEmail] = await db.insert(schema.leads).values({ firstName: "Nadia", ownerId: u1.id, region: "MIDDLE_EAST", serviceLine: "STAFF_AUGMENTATION", source: "OTHER" }).returning();
  await rejects(sendLeadEmail(ctx1, noEmail.id, { subject: "Hi", body: "Hi" }), /no email address/, "lead without email");
  log("Lead email: reply in the outreach thread or a new email, logged in the activity, owner/admin only");

  // 13. Mailbox needing reconnect → clear message, nothing sent, status flagged
  await db.update(schema.mailboxes).set({ refreshToken: null, expiresAt: new Date(0) }).where(eq(schema.mailboxes.id, mb1));
  const before = sent.length;
  const L = await mk("Lara", u1.id);
  await rejects(sendProspectEmailNow(ctx1, L.id, null), /reconnect/i, "reconnect message");
  assert.equal(sent.length, before);
  assert.equal((await db.query.mailboxes.findFirst({ where: eq(schema.mailboxes.id, mb1) }))!.status, "NEEDS_RECONNECT");
  await rejects(sendProspectEmailNow(ctx1, L.id, null), /needs to be reconnected in Settings/, "next try says reconnect");
  log("Expired mailbox: nothing sent, marked for reconnect, rep told to reconnect in Settings");

  console.log("\nAll send-now checks passed.");
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
