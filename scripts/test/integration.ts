/**
 * End-to-end test of the inside-sales engine with Apollo, Gmail and Outlook mocked at the HTTP layer.
 * Run: npx tsx scripts/test/integration.ts   (needs DATABASE_URL to a disposable database — it truncates tables)
 */
import "dotenv/config";
import assert from "node:assert/strict";
import bcrypt from "bcryptjs";
import { eq, sql } from "drizzle-orm";
import { db, schema } from "../../src/db";
import * as IS from "../../src/lib/services/inside-sales";
import { connectMailbox } from "../../src/lib/mail/providers";
import { runWorker } from "../../src/lib/mail/worker";
import { syncInboundSources, createInboundSource } from "../../src/lib/services/inbound";

const REP1 = "rep.one@example.test";
const REP2 = "rep.two@example.test";

/* ----------------------------- HTTP mocks ----------------------------- */
type Msg = { id: string; threadId: string; from: string; to?: string; subject: string; body: string; date: number; sent: boolean; inReplyTo?: string };
const gmail: Msg[] = [];
const graph: (Msg & { conversationId: string; isDraft: boolean })[] = [];
const calls: string[] = [];
let gid = 0;
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });

const people = Array.from({ length: 30 }, (_, i) => ({
  id: `ap_${i}`, first_name: ["Sara", "Omar", "Lina", "Tom", "Rami", "Hessa"][i % 6], last_name_obfuscated: "K***", title: i % 2 ? "CTO" : "VP Engineering",
  city: "Dubai", country: "United Arab Emirates",
  organization: { id: `org_${i % 10}`, name: `Company ${i % 10}`, primary_domain: `company${i % 10}.example`, estimated_num_employees: 120, industry: "SaaS", country: "United Arab Emirates" },
}));

// People that only exist for the "left out" checks: not returned by search, only by people/match.
const extras = ["ap_x_unverified", "ap_x_noemail", "ap_x_nolinkedin", "ap_x_companypage", "ap_x_ok"].map((id) => ({
  ...people[0], id, organization: { ...people[0].organization, id: "org_x", name: "Extra Test Co", primary_domain: "extra-test.example" },
}));

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === "string" ? input : input.toString();
  const method = init?.method ?? "GET";
  const body = init?.body ? String(init.body) : "";
  calls.push(`${method} ${url.split("?")[0]}`);
  // Apollo
  if (url.startsWith("https://api.apollo.io/api/v1/mixed_people/api_search")) {
    const b = JSON.parse(body);
    assert.deepEqual(b.q_organization_job_titles, ["Java Developer", "DevOps Engineer"], "hiring signal filter sent");
    assert.equal(b.organization_num_jobs_range.min, 2);
    assert.ok(b.organization_job_posted_at_range.min, "posted-at filter sent");
    assert.deepEqual(b.contact_email_status, ["verified"], "only people with a verified email");
    const page = b.page ?? 1;
    return json({ people: people.slice((page - 1) * 10, page * 10), total_entries: 30, pagination: { total_pages: 3 } });
  }
  if (url.includes("api.apollo.io/api/v1/people/match")) {
    const id = JSON.parse(body).id as string;
    const p = [...people, ...extras].find((x) => x.id === id)!;
    return json({
      person: {
        ...p,
        last_name: "Khan",
        email: id.endsWith("_noemail") ? null : `${p.first_name.toLowerCase()}.${id}@${p.organization.primary_domain}`,
        email_status: id.endsWith("_unverified") ? "unverified" : id.endsWith("_noemail") ? "unavailable" : "verified",
        linkedin_url: id.endsWith("_nolinkedin") ? null : id.endsWith("_companypage") ? "https://www.linkedin.com/company/acme-test" : `https://www.linkedin.com/in/${p.first_name.toLowerCase()}-${id}`,
      },
    });
  }
  if (url.includes("/job_postings")) {
    return json({ organization_job_postings: [
      { title: "Senior Java Developer", posted_at: new Date(Date.now() - 5 * 864e5).toISOString(), url: "https://jobs.example/1" },
      { title: "Office Manager", posted_at: new Date().toISOString() },
      { title: "DevOps Engineer", posted_at: new Date(Date.now() - 20 * 864e5).toISOString() },
    ] });
  }
  // OAuth tokens
  if (url === "https://oauth2.googleapis.com/token" || url.includes("login.microsoftonline.com")) {
    return json({ access_token: `at_${Date.now()}`, refresh_token: "rt", expires_in: 3600 });
  }
  // Gmail
  if (url === "https://gmail.googleapis.com/gmail/v1/users/me/profile") return json({ emailAddress: REP1 });
  if (url === "https://gmail.googleapis.com/gmail/v1/users/me/messages/send") {
    const b = JSON.parse(body);
    const raw = Buffer.from(b.raw, "base64url").toString("utf8");
    const subject = raw.match(/^Subject: (.*)$/m)![1];
    const to = raw.match(/^To: (.*)$/m)![1];
    const inReplyTo = raw.match(/^In-Reply-To: (.*)$/m)?.[1];
    const bodyText = Buffer.from(raw.split("\r\n\r\n")[1].replace(/\r\n/g, ""), "base64").toString("utf8");
    const id = `g${++gid}`;
    gmail.push({ id, threadId: b.threadId ?? `t${id}`, from: REP1, to, subject, body: bodyText, date: Date.now(), sent: true, inReplyTo });
    return json({ id, threadId: b.threadId ?? `t${id}` });
  }
  const gMsg = url.match(/gmail\/v1\/users\/me\/messages\/([^/?]+)\?format=metadata/);
  if (gMsg) return json({ payload: { headers: [{ name: "Message-ID", value: `<${gMsg[1]}@mail.gmail.com>` }] } });
  const gThread = url.match(/gmail\/v1\/users\/me\/threads\/([^/?]+)/);
  if (gThread) {
    const msgs = gmail.filter((m) => m.threadId === gThread[1]);
    return json({ messages: msgs.map((m) => ({ id: m.id, internalDate: String(m.date), snippet: m.body.slice(0, 120), labelIds: m.sent ? ["SENT"] : ["INBOX"], payload: { headers: [{ name: "From", value: m.from }, { name: "Subject", value: m.subject }] } })) });
  }
  if (url.startsWith("https://gmail.googleapis.com/gmail/v1/users/me/messages?")) {
    const q = decodeURIComponent(new URL(url).searchParams.get("q") ?? "");
    const from = q.match(/from:(\S+)/)?.[1] ?? "";
    return json({ messages: gmail.filter((m) => !m.sent && m.from.includes(from)).map((m) => ({ id: m.id })) });
  }
  const gFull = url.match(/gmail\/v1\/users\/me\/messages\/([^/?]+)\?format=full/);
  if (gFull) {
    const m = gmail.find((x) => x.id === gFull[1])!;
    return json({ id: m.id, internalDate: String(m.date), payload: { mimeType: "multipart/alternative", headers: [{ name: "From", value: m.from }, { name: "Subject", value: m.subject }], parts: [{ mimeType: "text/plain", body: { data: Buffer.from(m.body).toString("base64url") } }] } });
  }
  // Microsoft Graph
  if (url.startsWith("https://graph.microsoft.com/v1.0/me?")) return json({ mail: REP2, userPrincipalName: REP2 });
  if (url === "https://graph.microsoft.com/v1.0/me/messages" && method === "POST") {
    const b = JSON.parse(body);
    const id = `m${++gid}`;
    graph.push({ id, threadId: "", conversationId: `conv_${id}`, isDraft: true, from: REP2, to: b.toRecipients[0].emailAddress.address, subject: b.subject, body: b.body.content, date: Date.now(), sent: true });
    return json({ id, conversationId: `conv_${id}` });
  }
  const reply = url.match(/graph\.microsoft\.com\/v1\.0\/me\/messages\/([^/?]+)\/createReply/);
  if (reply) {
    const orig = graph.find((m) => m.id === reply[1])!;
    const id = `m${++gid}`;
    graph.push({ ...orig, id, isDraft: true, subject: `RE: ${orig.subject}`, body: "", date: Date.now(), from: REP2 });
    return json({ id });
  }
  const gm = url.match(/graph\.microsoft\.com\/v1\.0\/me\/messages\/([^/?]+)(\/send)?(\?.*)?$/);
  if (gm && gm[2] === "/send") { graph.find((m) => m.id === gm[1])!.isDraft = false; return new Response(null, { status: 202 }); }
  if (gm && method === "PATCH") { const m = graph.find((x) => x.id === gm[1])!; const b = JSON.parse(body); Object.assign(m, { subject: b.subject, body: b.body.content, to: b.toRecipients[0].emailAddress.address }); return json({}); }
  if (gm && method === "GET") { const m = graph.find((x) => x.id === gm[1])!; return json({ conversationId: m.conversationId, internetMessageId: `<${m.id}@outlook>` }); }
  if (url.startsWith("https://graph.microsoft.com/v1.0/me/messages?")) {
    const f = new URL(url).searchParams.get("$filter") ?? "";
    const conv = f.match(/conversationId eq '([^']+)'/)?.[1];
    const list = graph.filter((m) => (conv ? m.conversationId === conv : true));
    return json({ value: list.map((m) => ({ id: m.id, isDraft: m.isDraft, receivedDateTime: new Date(m.date).toISOString(), bodyPreview: m.body.slice(0, 120), subject: m.subject, from: { emailAddress: { address: m.from } } })) });
  }
  throw new Error(`Unmocked fetch: ${method} ${url}`);
}) as typeof fetch;

/* -------------------------------- Test -------------------------------- */
const log = (...a: unknown[]) => console.log("✓", ...a);
const byId = (id: string) => db.query.prospects.findFirst({ where: eq(schema.prospects.id, id) });

async function main() {
  await db.execute(sql`truncate users, companies, leads, icp_lists, prospects, touches, outbox, mailboxes, audit_log, inbound_sources, inbound_messages, sequences cascade`);
  IS.clearStepCache();
  const [u1] = await db.insert(schema.users).values({ name: "Rep One", email: REP1, role: "ADMIN", passwordHash: await bcrypt.hash("test-password", 10), signature: "Rep One\nFiftyFive Technologies\n+000 00 000 0000" }).returning();
  const [u2] = await db.insert(schema.users).values({ name: "Rep Two", email: REP2, role: "REP", passwordHash: await bcrypt.hash("test-password", 10) }).returning();
  const ctx1 = { user: { id: u1.id, name: u1.name, email: u1.email, role: "ADMIN" as const }, actor: "USER" as const };
  const ctx2 = { user: { id: u2.id, name: u2.name, email: u2.email, role: "REP" as const }, actor: "USER" as const };

  // 1. ICP list with hiring signals
  const criteria = { titles: ["CTO", "VP Engineering"], locations: ["United Arab Emirates"], employeeRanges: ["51,200"], industries: ["SaaS"], hiringRoles: ["Java Developer", "DevOps Engineer"], jobLocations: ["United Arab Emirates"], minOpenJobs: 2, postedWithinDays: 30 };
  const preview = await IS.previewIcpSearch(criteria);
  assert.equal(preview.prospects.length, 10);
  const list = await IS.createIcpList(ctx1, { name: "UAE SaaS hiring Java & DevOps", region: "MIDDLE_EAST", serviceLine: "STAFF_AUGMENTATION", dailyLimit: 6, criteria });
  const imp = await IS.importToList(ctx1, list.id, preview.prospects.slice(0, 4));
  assert.equal(imp.imported, 4); assert.equal(imp.emailsRevealed, 4);
  const again = await IS.importToList(ctx1, list.id, preview.prospects.slice(0, 4));
  assert.equal(again.imported, 0); assert.equal(again.skipped, 4);
  const p0 = (await db.query.prospects.findMany({ where: eq(schema.prospects.icpListId, list.id) }))[0];
  assert.equal(p0.hiringSignal?.role, "Senior Java Developer");
  assert.equal(p0.hiringSignal?.openJobs, 3);
  log("ICP list created; 4 imported with emails + hiring signal; duplicates skipped");

  const refill = await IS.refillList(ctx1, list.id);
  assert.equal(refill.imported, 6, "refill respects daily limit");
  log("Daily refill pulled 6 new prospects (= daily limit)");

  // Only verified email + LinkedIn profile
  assert.equal(IS.qualifies({ email: "a@b.example", emailStatus: "Verified", linkedinUrl: "linkedin.com/in/a-b" }), "ok");
  assert.equal(IS.qualifies({ email: "a@b.example", emailStatus: "extrapolated", linkedinUrl: "https://www.linkedin.com/in/a" }), "notVerified");
  assert.equal(IS.qualifies({ email: "a@b.example", emailStatus: "verified", linkedinUrl: "https://www.linkedin.com/search/results/people/?keywords=a" }), "noLinkedin");
  const extraIn = extras.map((x) => ({ kind: "person" as const, apolloId: x.id, firstName: x.first_name, lastName: null, title: x.title, email: null, emailStatus: null, phone: null, linkedinUrl: null, city: null, country: null, company: { name: "Extra Test Co", domain: "extra-test.example", industry: null, employeeCount: null, linkedinUrl: null, apolloOrgId: "org_x", country: null } }));
  const strict = await IS.importToList(ctx1, list.id, extraIn);
  assert.equal(strict.imported, 1, "only the person with a verified email + LinkedIn profile");
  assert.equal(strict.notVerified, 2, "unverified email and no email left out");
  assert.equal(strict.noLinkedin, 2, "no LinkedIn and a company page instead of a profile left out");
  const inList = await db.query.prospects.findMany({ where: eq(schema.prospects.icpListId, list.id) });
  assert.ok(inList.every((x) => x.email && /linkedin\.com\/in\//.test(x.linkedinUrl ?? "")), "every prospect in the list has an email and a LinkedIn profile");
  assert.ok(inList.some((x) => x.apolloPersonId === "ap_x_ok"));
  await db.delete(schema.prospects).where(eq(schema.prospects.apolloPersonId, "ap_x_ok")); // keep the counts below unchanged
  log("Only people with a verified email and a LinkedIn profile are added (4 left out: unverified, no email, no LinkedIn, company page)");

  // 2. Mailboxes: rep 1 on Gmail (review mode), rep 2 on Outlook (auto-send)
  const mb1 = await connectMailbox("GOOGLE", u1.id, "code1");
  const mb2 = await connectMailbox("MICROSOFT", u2.id, "code2");
  const allDay = { sendWindowStart: 0, sendWindowEnd: 24, timezone: "UTC", perRunLimit: 20 };
  await db.update(schema.mailboxes).set(allDay).where(eq(schema.mailboxes.id, mb1));
  await db.update(schema.mailboxes).set({ ...allDay, autoSend: true }).where(eq(schema.mailboxes.id, mb2));
  const stored = await db.query.mailboxes.findFirst({ where: eq(schema.mailboxes.id, mb1) });
  assert.ok(!stored!.accessToken.startsWith("at_"), "tokens encrypted at rest");
  log("Gmail + Outlook mailboxes connected; tokens encrypted at rest");

  const all = await db.query.prospects.findMany({ where: eq(schema.prospects.icpListId, list.id), orderBy: (p, { asc }) => asc(p.createdAt) });
  await db.update(schema.prospects).set({ ownerId: u2.id }).where(sql`${schema.prospects.id} in (${sql.join([all[8].id, all[9].id].map((i) => sql`${i}`), sql`,`)})`);

  // 3. Worker: drafts → review (Gmail) vs auto-send (Outlook). Pin to the next Tuesday, 10:00 UTC:
  // a future date, so prospects imported now are already due.
  const tue = new Date();
  tue.setUTCHours(10, 0, 0, 0);
  tue.setUTCDate(tue.getUTCDate() + ((2 - tue.getUTCDay() + 7) % 7 || 7));
  await db.update(schema.icpLists).set({ lastRefillAt: tue }).where(eq(schema.icpLists.id, list.id)); // the refill above counts as that day's
  let r = await runWorker(tue);
  assert.equal(r.drafts, 10);
  assert.equal(r.send.sent, 2, "only rep 2's auto-send emails go out");
  const drafts = await db.select().from(schema.outbox).where(eq(schema.outbox.status, "DRAFT"));
  assert.equal(drafts.length, 8);
  assert.match(drafts[0].body, /Senior Java Developer/);
  assert.match(drafts[0].body, /DP World/);
  assert.match(drafts[0].body, /\+000 00 000 0000/);
  log("10 intro emails drafted; Outlook auto-sent 2; Gmail drafts wait for review (mention hiring role, regional clients, signature)");

  await db.update(schema.outbox).set({ status: "APPROVED", approvedVia: "USER" }).where(eq(schema.outbox.status, "DRAFT"));
  r = await runWorker(tue);
  assert.equal(r.send.sent, 8);
  const pA = await byId(all[0].id);
  assert.equal(pA!.currentStep, 1, "moved to LinkedIn step");
  assert.ok(pA!.threadId && pA!.lastMessageId);
  log("Approved drafts sent from Gmail; prospects advanced to step 2 (LinkedIn)");

  // Daily cap blocks extra sends
  await db.update(schema.mailboxes).set({ dailyCap: 8 }).where(eq(schema.mailboxes.id, mb1));
  await IS.markStepDone(ctx1, all[0].id, "Connection request sent");
  await db.update(schema.prospects).set({ nextDueAt: new Date(Date.now() - 1000) }).where(eq(schema.prospects.id, all[0].id));
  await runWorker(tue);
  const fu = await db.query.outbox.findFirst({ where: (o, { and, eq }) => and(eq(o.prospectId, all[0].id), eq(o.stepPosition, 2)) });
  assert.ok(fu); assert.match(fu!.subject, /^Re: /); assert.equal(fu!.status, "DRAFT");
  await db.update(schema.outbox).set({ status: "APPROVED" }).where(eq(schema.outbox.id, fu!.id));
  r = await runWorker(tue);
  assert.equal(r.send.sent, 0, "daily cap of 8 reached");
  log("Daily cap respected (8/8 sent → follow-up held)");

  // 4. Follow-up in the same thread once cap allows
  await db.update(schema.mailboxes).set({ dailyCap: 50 }).where(eq(schema.mailboxes.id, mb1));
  await runWorker(tue);
  const sentFu = gmail.filter((m) => m.sent && m.subject.startsWith("Re: "));
  assert.equal(sentFu.length, 1);
  assert.equal(sentFu[0].threadId, pA!.threadId, "follow-up in same Gmail thread");
  assert.ok(sentFu[0].inReplyTo, "In-Reply-To header set");
  log("Follow-up sent as 'Re: …' in the same Gmail thread with In-Reply-To");

  // 5. Reply detection → REPLIED → convert to lead
  gmail.push({ id: "in1", threadId: pA!.threadId!, from: "Sara Khan <sara@company0.example>", subject: "Re: hi", body: "Thanks, can you send 2 Java profiles and rates?", date: Date.now() + 1000, sent: false });
  r = await runWorker(tue);
  assert.equal(r.sync.replies, 1);
  assert.equal((await byId(all[0].id))!.status, "REPLIED");
  const { leadId } = await IS.recordReply(ctx1, all[0].id, { outcome: "INTERESTED", note: "Wants 2 Java profiles + rates", dealValue: 90000 });
  const lead = await db.query.leads.findFirst({ where: eq(schema.leads.id, leadId!), with: { activities: true, tasks: true } });
  assert.equal(lead!.stage, "ENGAGED"); assert.equal(lead!.source, "ICP_OUTREACH"); assert.equal(lead!.dealValue, 90000);
  assert.ok(lead!.activities.length >= 5, "outreach history carried over");
  assert.equal(lead!.tasks[0].title, "Book discovery call");
  log(`Gmail reply detected → sequence stopped → converted to lead with ${lead!.activities.length} history items + follow-up`);

  // 6. Outlook unsubscribe + Gmail bounce
  const sP = await byId(all[8].id);
  graph.push({ id: "rin", threadId: "", conversationId: sP!.threadId!, isDraft: false, from: "client@company8.example", subject: "RE", body: "Please remove me from your list", date: Date.now() + 2000, sent: false });
  const bP = await byId(all[1].id);
  gmail.push({ id: "b1", threadId: bP!.threadId!, from: "Mail Delivery Subsystem <mailer-daemon@googlemail.com>", subject: "Delivery Status Notification", body: "Address not found", date: Date.now() + 3000, sent: false });
  await runWorker(tue);
  assert.equal((await byId(all[8].id))!.status, "UNSUBSCRIBED");
  assert.equal((await byId(all[1].id))!.status, "BOUNCED");
  log("Outlook 'remove me' reply → unsubscribed; Gmail bounce → bounced");

  // 7. Outlook follow-up in conversation
  await IS.markStepDone(ctx2, all[9].id);
  await db.update(schema.prospects).set({ nextDueAt: new Date(Date.now() - 1000) }).where(eq(schema.prospects.id, all[9].id));
  await runWorker(tue);
  const conv = (await byId(all[9].id))!;
  assert.equal(graph.filter((m) => m.conversationId === conv.threadId && !m.isDraft).length, 2, "Outlook follow-up in same conversation");
  log("Outlook follow-up auto-sent via createReply in the same conversation");

  // 8. Weekend / window
  await db.update(schema.mailboxes).set({ sendWindowStart: 9, sendWindowEnd: 17, timezone: "Asia/Dubai" }).where(eq(schema.mailboxes.id, mb1));
  const before = gmail.filter((m) => m.sent).length;
  await db.update(schema.outbox).set({ status: "APPROVED" }).where(eq(schema.outbox.status, "DRAFT"));
  await runWorker(new Date(tue.getTime() + 4 * 864e5 - 2 * 36e5)); // the Saturday after, 08:00 UTC
  assert.equal(gmail.filter((m) => m.sent).length, before, "no sending on Saturday");
  log("No sends on weekends / outside the window");

  // 9. Not now → snooze → reactivate
  await IS.recordReply(ctx1, all[2].id, { outcome: "NOT_NOW", note: "Q2" });
  await db.update(schema.prospects).set({ snoozeUntil: new Date(Date.now() - 1000) }).where(eq(schema.prospects.id, all[2].id));
  await IS.reactivateSnoozed();
  assert.equal((await byId(all[2].id))!.status, "ACTIVE");
  log("'Not now' snoozed, then re-activated");

  if (process.env.SKIP_INBOUND) { console.log("\nAll integration checks passed (inbound skipped)."); process.exit(0); }
  // 10. 55talent inbound
  await createInboundSource(ctx1, { name: "55talent.com", mailboxId: mb1, matchFrom: "55talent.com" });
  gmail.push({ id: "t55", threadId: "t55", from: "55talent <noreply@55talent.com>", subject: "New interview request", sent: false, date: Date.now(),
    body: "Name: Mariam Nasser\nEmail: mariam@dunespay.example\nCompany: Dunes Pay\nPhone: +000 0000 0000\nEngineer: Senior React Developer\nInterview time: 17 Dec, 2pm\nMessage: Need 2 React devs" });
  let inb = await syncInboundSources();
  assert.equal(inb.created, 1);
  inb = await syncInboundSources();
  assert.equal(inb.created, 0, "same email not imported twice");
  const il = await db.query.leads.findFirst({ where: eq(schema.leads.email, "mariam@dunespay.example"), with: { tasks: true } });
  assert.equal(il!.source, "INBOUND"); assert.equal(il!.serviceLine, "TALENT_55"); assert.equal(il!.hiringFor, "Senior React Developer");
  assert.match(il!.tasks[0].title, /Confirm interview slot/);
  log("55talent.com email → inbound lead (55talent) + 'confirm interview' follow-up; no duplicates");

  const stats = await IS.outreachStats();
  log("Outreach stats:", JSON.stringify(stats.totals), `reply rate ${stats.replyRate}%`);

  // 11. Remove a mailbox: gone as if never connected, sent-email history kept
  const touchesBefore = (await db.select().from(schema.touches)).length;
  assert.ok((await db.query.outbox.findMany({ where: eq(schema.outbox.mailboxId, mb1) })).length > 0, "mailbox has outbox rows to clean up");
  await assert.rejects(IS.removeMailbox(ctx1, mb1), /Disconnect/, "a connected mailbox can't be removed");
  await db.update(schema.mailboxes).set({ status: "DISCONNECTED", accessToken: "", refreshToken: null }).where(eq(schema.mailboxes.id, mb1));
  await assert.rejects(IS.removeMailbox(ctx2, mb1), /Not your mailbox/, "a rep can't remove someone else's mailbox");
  await IS.removeMailbox(ctx1, mb1);
  assert.equal(await db.query.mailboxes.findFirst({ where: eq(schema.mailboxes.id, mb1) }), undefined, "mailbox row deleted");
  assert.equal((await db.query.outbox.findMany({ where: eq(schema.outbox.mailboxId, mb1) })).length, 0, "its drafts deleted");
  assert.equal((await db.query.inboundSources.findMany({ where: eq(schema.inboundSources.mailboxId, mb1) })).length, 0, "its inbound source deleted");
  assert.equal((await db.select().from(schema.touches)).length, touchesBefore, "sent-email history kept");
  assert.ok(await db.query.mailboxes.findFirst({ where: eq(schema.mailboxes.id, mb2) }), "other mailboxes untouched");
  log("Disconnected mailbox removed: drafts and inbound source gone, sent history kept");

  console.log("\nAll integration checks passed.");
  process.exit(0);
}
main().catch((e) => { console.error("✗", e); console.error(calls.slice(-5)); process.exit(1); });
