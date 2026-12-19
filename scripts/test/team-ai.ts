/**
 * Team & access (invites, roles, deactivate), workspace isolation in Claude's tools, and Write / Build with Claude
 * (Anthropic API and Gmail mocked).
 * Run: npx tsx --conditions=react-server scripts/test/team-ai.ts   (needs DATABASE_URL to a DISPOSABLE database — it truncates tables)
 */
import "dotenv/config";
import assert from "node:assert/strict";
import http from "node:http";
import bcrypt from "bcryptjs";
import { eq, sql } from "drizzle-orm";
import { db, schema } from "../../src/db";
import * as T from "../../src/lib/services/team";
import * as IS from "../../src/lib/services/inside-sales";
import { callTool } from "../../src/lib/mcp/tools";
import { buildIcpFromText, rewriteEmail, suggestEmails } from "../../src/lib/ai-write";
import { connectMailbox } from "../../src/lib/mail/providers";
import { sha256 } from "../../src/lib/crypto";

const log = (...a: unknown[]) => console.log("✓", ...a);
const ADMIN = "admin@example.test";

/* ---------------------------- Gmail mock (invite emails) ---------------------------- */
const mails: { to: string; subject: string; body: string }[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
  const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { "Content-Type": "application/json" } });
  if (url === "https://oauth2.googleapis.com/token") return json({ access_token: "at", refresh_token: "rt", expires_in: 3600 });
  if (url === "https://gmail.googleapis.com/gmail/v1/users/me/profile") return json({ emailAddress: ADMIN });
  if (url === "https://gmail.googleapis.com/gmail/v1/users/me/messages/send") {
    const raw = Buffer.from(JSON.parse(String(init!.body)).raw, "base64url").toString("utf8");
    const subjectRaw = raw.match(/^Subject: (.*)$/m)![1];
    mails.push({
      to: raw.match(/^To: (.*)$/m)![1],
      subject: subjectRaw.startsWith("=?UTF-8?B?") ? Buffer.from(subjectRaw.slice(10, -2), "base64").toString("utf8") : subjectRaw,
      body: Buffer.from(raw.split("\r\n\r\n")[1].replace(/\r\n/g, ""), "base64").toString("utf8"),
    });
    return json({ id: `g${mails.length}`, threadId: `t${mails.length}` });
  }
  if (/gmail\/v1\/users\/me\/messages\/[^/?]+\?format=metadata/.test(url)) return json({ payload: { headers: [] } });
  return realFetch(input as RequestInfo, init);
}) as typeof fetch;

/* ------------------------------- Anthropic mock ------------------------------- */
let nextReply: unknown = null;
const prompts: string[] = [];
const server = http.createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", () => {
    const body = JSON.parse(raw);
    prompts.push(`${body.system}\n${body.messages[0].content}`);
    res.writeHead(200, { "content-type": "application/json" });
    const text = typeof nextReply === "string" ? nextReply : "```json\n" + JSON.stringify(nextReply) + "\n```";
    res.end(JSON.stringify({ id: "m", type: "message", role: "assistant", model: body.model, content: [{ type: "text", text }], stop_reason: "end_turn", usage: { input_tokens: 800, output_tokens: 300 } }));
  });
});

async function main() {
  await new Promise<void>((r) => server.listen(4556, r));
  process.env.ANTHROPIC_BASE_URL = "http://127.0.0.1:4556";
  process.env.ANTHROPIC_API_KEY = "test-key";
  process.env.APP_URL = "https://crm.example.test";

  await db.execute(sql`truncate users, companies, leads, icp_lists, prospects, touches, outbox, mailboxes, audit_log, sequences, invites, oauth_tokens, ai_usage cascade`);
  IS.clearStepCache();
  const [admin] = await db.insert(schema.users).values({ name: "Abhi Admin", email: ADMIN, role: "ADMIN", workspaces: ["SOFTWARE", "GAMING"], passwordHash: await bcrypt.hash("x", 4) }).returning();
  const [rep] = await db.insert(schema.users).values({ name: "Riya Rep", email: "riya@example.test", role: "REP", workspaces: ["SOFTWARE"], passwordHash: await bcrypt.hash("x", 4) }).returning();
  const actx = { user: { id: admin.id, name: admin.name, email: admin.email, role: "ADMIN" as const }, actor: "USER" as const, workspace: "SOFTWARE" as const, allowedWorkspaces: ["SOFTWARE", "GAMING"] as ("SOFTWARE" | "GAMING")[] };
  const rctx = { user: { id: rep.id, name: rep.name, email: rep.email, role: "REP" as const }, actor: "USER" as const, workspace: "SOFTWARE" as const, allowedWorkspaces: ["SOFTWARE"] as ("SOFTWARE" | "GAMING")[] };

  /* ------------------------------ 1. Invites ------------------------------ */
  await assert.rejects(T.inviteUser(rctx, { email: "x@example.test", role: "REP", workspaces: ["SOFTWARE"] }), /Only admins/);
  await assert.rejects(T.inviteUser(actx, { email: "not-an-email", role: "REP", workspaces: ["SOFTWARE"] }), /valid email/);
  await assert.rejects(T.inviteUser(actx, { email: "RIYA@example.test", role: "REP", workspaces: ["SOFTWARE"] }), /already has an account/);
  await assert.rejects(T.inviteUser(actx, { email: "g@example.test", role: "REP", workspaces: [] }), /at least one workspace/);

  // No mailbox: the admin gets a link to send themselves
  const inv1 = await T.inviteUser(actx, { email: " Gamer@Example.test ", role: "REP", workspaces: ["GAMING"] });
  assert.equal(inv1.emailed, false); assert.equal(inv1.email, "gamer@example.test");
  assert.match(inv1.link, /^https:\/\/crm\.example\.test\/invite\/[A-Za-z0-9_-]{40,}$/);
  const token1 = inv1.link.split("/").pop()!;
  const row1 = await db.query.invites.findFirst({ where: eq(schema.invites.id, inv1.inviteId) });
  assert.equal(row1!.tokenHash, sha256(token1), "only a hash of the token is stored");
  assert.ok(Math.abs(row1!.expiresAt.getTime() - (Date.now() + 7 * 864e5)) < 60_000, "expires in 7 days");
  log("Admin-only invites; email checked; link is single-use token (only its hash stored), 7-day expiry");

  // With a connected mailbox: sent from the admin's own inbox
  await connectMailbox("GOOGLE", admin.id, "code");
  const inv2 = await T.inviteUser(actx, { email: "dev@example.test", role: "ADMIN", workspaces: [] });
  assert.equal(inv2.emailed, true); assert.equal(inv2.from, ADMIN);
  assert.equal(mails.length, 1); assert.equal(mails[0].to, "dev@example.test");
  assert.match(mails[0].subject, /Abhi Admin invited you to FiftyFive CRM/);
  assert.ok(mails[0].body.includes(inv2.link), "email has the link");
  assert.equal((await db.query.invites.findFirst({ where: eq(schema.invites.id, inv2.inviteId) }))!.workspaces.length, 2, "admins get both workspaces");
  log("Invite emailed from the admin's connected Gmail with the link");

  // Resend: new link, old one stops working
  const re = await T.resendInvite(actx, inv1.inviteId);
  assert.notEqual(re.link, inv1.link);
  assert.equal((await T.inviteForToken(token1))!.state, "invalid", "old link no longer works");
  const token1b = re.link.split("/").pop()!;
  assert.equal((await T.inviteForToken(token1b))!.state, "ok");
  // Re-inviting the same email replaces the open invite
  const inv3 = await T.inviteUser(actx, { email: "gamer@example.test", role: "REP", workspaces: ["GAMING"] });
  assert.equal((await T.inviteForToken(token1b))!.state, "revoked");
  const token3 = inv3.link.split("/").pop()!;
  log("Resend makes a new link (old one dead); re-inviting replaces the open invite");

  // Accept
  await assert.rejects(T.acceptInvite(token3, { name: "Gamer", password: "short1" }), /at least 10/);
  await assert.rejects(T.acceptInvite(token3, { name: "Gamer", password: "onlyletterslong" }), /number/);
  await assert.rejects(T.acceptInvite(token3, { name: "G", password: "goodpassword1" }), /full name/);
  const acc = await T.acceptInvite(token3, { name: "  Gita   Gamer ", password: "goodpassword1" });
  assert.equal(acc.email, "gamer@example.test");
  const gita = await db.query.users.findFirst({ where: eq(schema.users.email, "gamer@example.test") });
  assert.equal(gita!.name, "Gita Gamer"); assert.equal(gita!.role, "REP"); assert.deepEqual(gita!.workspaces, ["GAMING"]); assert.equal(gita!.status, "ACTIVE");
  assert.ok(await bcrypt.compare("goodpassword1", gita!.passwordHash));
  await assert.rejects(T.acceptInvite(token3, { name: "Again", password: "goodpassword1" }), /expired or was already used/, "link works once");
  assert.equal((await T.inviteForToken(token3))!.state, "used");
  // Two tabs submitting at once: exactly one account
  const inv4 = await T.inviteUser(actx, { email: "twice@example.test", role: "REP", workspaces: ["SOFTWARE"] });
  const t4 = inv4.link.split("/").pop()!;
  const two = await Promise.allSettled([T.acceptInvite(t4, { name: "Twice One", password: "goodpassword1" }), T.acceptInvite(t4, { name: "Twice Two", password: "goodpassword2" })]);
  assert.equal(two.filter((x) => x.status === "fulfilled").length, 1);
  assert.equal((await db.select().from(schema.users).where(eq(schema.users.email, "twice@example.test"))).length, 1);
  // Expired and revoked
  const inv5 = await T.inviteUser(actx, { email: "late@example.test", role: "REP", workspaces: ["SOFTWARE"] });
  await db.update(schema.invites).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(schema.invites.id, inv5.inviteId));
  assert.equal((await T.inviteForToken(inv5.link.split("/").pop()!))!.state, "expired");
  await assert.rejects(T.acceptInvite(inv5.link.split("/").pop()!, { name: "Late", password: "goodpassword1" }), /expired/);
  await T.revokeInvite(actx, inv2.inviteId);
  await assert.rejects(T.acceptInvite(inv2.link.split("/").pop()!, { name: "Dev", password: "goodpassword1" }), /expired or was already used/);
  assert.equal((await T.inviteForToken("nonsense"))!.state, "invalid");
  log("Accept: email locked as username, password rules, works once (even with two tabs), expired/revoked links refused");

  /* --------------------------- 2. Roles & deactivate --------------------------- */
  await assert.rejects(T.updateMember(actx, admin.id, { role: "REP", workspaces: ["SOFTWARE"] }), /at least one admin/, "last admin protected");
  await T.updateMember(actx, rep.id, { role: "ADMIN", workspaces: [] });
  assert.equal((await db.query.users.findFirst({ where: eq(schema.users.id, rep.id) }))!.role, "ADMIN");
  await T.updateMember(actx, admin.id, { role: "REP", workspaces: ["SOFTWARE"] }); // now allowed: Riya is admin
  await T.updateMember({ ...rctx, user: { ...rctx.user, role: "ADMIN" } }, admin.id, { role: "ADMIN", workspaces: [] });
  await T.updateMember(actx, rep.id, { role: "REP", workspaces: ["SOFTWARE", "GAMING"] });
  assert.deepEqual((await db.query.users.findFirst({ where: eq(schema.users.id, rep.id) }))!.workspaces, ["SOFTWARE", "GAMING"]);
  await assert.rejects(T.setMemberActive(actx, admin.id, false), /yourself/);
  await db.insert(schema.oauthTokens).values({ clientId: "c1", userId: gita!.id, accessHash: sha256("a"), refreshHash: sha256("r"), accessExpiresAt: new Date(Date.now() + 3600e3), refreshExpiresAt: new Date(Date.now() + 864e5) });
  await T.setMemberActive(actx, gita!.id, false);
  assert.equal((await db.query.users.findFirst({ where: eq(schema.users.id, gita!.id) }))!.status, "DEACTIVATED");
  assert.equal((await db.select().from(schema.oauthTokens).where(eq(schema.oauthTokens.userId, gita!.id))).length, 0, "Claude connection revoked");
  await T.setMemberActive(actx, gita!.id, true);
  assert.equal((await db.query.users.findFirst({ where: eq(schema.users.id, gita!.id) }))!.status, "ACTIVE");
  const audit = await T.teamAudit(50);
  for (const a of ["team.invite", "team.invite_resend", "team.invite_revoke", "team.invite_accept", "team.update", "team.deactivate", "team.reactivate"]) {
    assert.ok(audit.some((x) => x.action === a), `${a} in the audit log`);
  }
  log("Roles and workspaces changed; last admin protected; deactivate (Claude access revoked) / reactivate; all in the audit log");

  /* ------------------------ 3. Workspaces in Claude's tools ------------------------ */
  const sw = await IS.createIcpList(actx, { name: "UAE SaaS", region: "MIDDLE_EAST", serviceLine: "STAFF_AUGMENTATION", dailyLimit: 5, criteria: { titles: [], locations: [], employeeRanges: [], industries: [], hiringRoles: [], jobLocations: [] } });
  const gm = await IS.createIcpList({ ...actx, workspace: "GAMING" }, { name: "Swedish studios", region: "NORDICS", serviceLine: "GAME_STUDIO", dailyLimit: 5, criteria: { titles: [], locations: [], employeeRanges: [], industries: [], hiringRoles: [], jobLocations: [] } });
  const [co] = await db.insert(schema.companies).values({ name: "Pixel Forge", industry: "Mobile games", employeeCount: 80 }).returning();
  const mkP = (list: typeof sw, ws: "SOFTWARE" | "GAMING", first: string) =>
    db.insert(schema.prospects).values({ icpListId: list.id, workspace: ws, ownerId: rep.id, companyId: co.id, firstName: first, lastName: "Test", title: "Studio Head", email: `${first.toLowerCase()}@pixelforge.example`, linkedinUrl: `https://www.linkedin.com/in/${first.toLowerCase()}`, country: "Sweden", hiringSignal: { role: "Unity Developer", openJobs: 3 }, nextDueAt: new Date() }).returning().then((r) => r[0]);
  const sP = await mkP(sw, "SOFTWARE", "Sam");
  const gP = await mkP(gm, "GAMING", "Greta");
  const rOnlySw = { ...rctx, allowedWorkspaces: ["SOFTWARE"] as ("SOFTWARE" | "GAMING")[] };
  await assert.rejects(callTool(rOnlySw, "list_prospects", { workspace: "GAMING" }), /don't have access/);
  await assert.rejects(callTool(rOnlySw, "list_prospects", { workspace: "SALES" }), /must be/);
  const swList = (await callTool(rOnlySw, "list_prospects", {})) as { prospects?: { id: string }[] } & Record<string, unknown>;
  const ids = JSON.stringify(swList);
  assert.ok(ids.includes(sP.id) && !ids.includes(gP.id), "Software list shows only Software prospects");
  await assert.rejects(callTool(rOnlySw, "get_prospect", { prospect_id: gP.id }), /not found|other workspace/i, "can't open a Gaming prospect from Software");
  const gList = JSON.stringify(await callTool({ ...actx, allowedWorkspaces: ["SOFTWARE", "GAMING"] }, "list_prospects", { workspace: "GAMING" }));
  assert.ok(gList.includes(gP.id) && !gList.includes(sP.id), "admin can pick the Gaming workspace");
  await assert.rejects(callTool({ ...rctx, actor: "CLAUDE" }, "complete_step", { prospect_id: sP.id, part: "linkedin", step: 2 }), /Step 2 is already done|already done/, "complete_step refuses the wrong step");
  const ok = (await callTool({ ...rctx, actor: "CLAUDE" }, "complete_step", { prospect_id: sP.id, part: "linkedin", step: 1 })) as { step_done: boolean };
  assert.equal(ok.step_done, false, "LinkedIn done, email still to do");
  log("Claude's tools: workspace picked per call, checked against the person's access; no cross-workspace reads; step-checked completion");

  /* --------------------------- 4. Write with Claude --------------------------- */
  const gctx = { ...rctx, workspace: "GAMING" as const, actor: "CLAUDE" as const };
  nextReply = { suggestions: [
    { label: "Lead with hiring", why: "They have 3 Unity roles open", subject: "Unity help for Pixel Forge", body: "Hi Greta,\n\nSaw Pixel Forge is hiring Unity developers..." },
    { label: "King proof", why: "Founder ex-King", subject: "From the Candy Crush team", body: "Hi Greta,\n\nOur founder Amit worked at King..." },
    { label: "Short and direct", why: "Busy studio head", subject: "Quick one", body: "Hi Greta,\n\nNeed extra Unity hands? We can start in a week." },
  ] };
  const sug = await suggestEmails(gctx, gP.id);
  assert.equal(sug.suggestions.length, 3);
  assert.equal(sug.suggestions[0].subject, "Unity help for Pixel Forge");
  assert.ok(sug.chips.some((c) => /Hiring Unity Developer/.test(c)), "chips show the hiring signal");
  const lastPrompt = prompts[prompts.length - 1];
  assert.match(lastPrompt, /FiftyFive Game Studio/, "Gaming pitch used");
  assert.match(lastPrompt, /Greta/); assert.match(lastPrompt, /Unity Developer/);
  assert.doesNotMatch(lastPrompt, /staff augmentation, AI & data/, "not the Software pitch");
  await assert.rejects(suggestEmails({ ...gctx, workspace: "SOFTWARE" }, gP.id), /other workspace/);
  nextReply = { label: "Your draft, rewritten", why: "Shorter", subject: "Unity help", body: "Hi Greta,\n\nShorter version of the draft." };
  const rw = await rewriteEmail(gctx, gP.id, { subject: "Unity help", body: "Hi Greta, long draft..." }, "make it shorter");
  assert.equal(rw.suggestions.length, 1); assert.match(rw.suggestions[0].body, /Shorter version/);
  assert.match(prompts[prompts.length - 1], /make it shorter/);
  nextReply = "Sorry, I can't produce JSON today";
  await assert.rejects(suggestEmails(gctx, gP.id), /couldn't be read/);
  const usage = await db.select().from(schema.aiUsage);
  assert.ok(usage.length >= 1, "usage recorded");
  log("Write with Claude: 3 suggestions using the prospect, step and Gaming pitch; rewrite on instruction; bad answers handled; usage recorded");

  /* ---------------------------- 5. Build ICP with Claude ---------------------------- */
  nextReply = { name: "Swedish casual studios hiring Unity", region: "NOWHERE", service_line: "GAME_STUDIO", titles: ["Studio Head"], locations: ["Sweden"], employee_ranges: ["51,200", "lots"], industries: ["Casual games"], hiring_roles: ["Unity Developer"], job_locations: ["Sweden", "Remote"], min_open_jobs: 2, posted_within_days: 45, summary: "Studios in Sweden hiring Unity devs", unclear: ["company size"] };
  const icp = await buildIcpFromText({ ...actx, workspace: "GAMING", actor: "CLAUDE" }, "Casual game studios in Sweden hiring Unity developers, contact studio heads");
  assert.equal(icp.region, "OTHER", "unknown region falls back");
  assert.equal(icp.serviceLine, "GAME_STUDIO");
  assert.deepEqual(icp.criteria.employeeRanges, ["51,200"], "invalid size dropped");
  assert.equal(icp.criteria.postedWithinDays, 60, "rounded up to an allowed value");
  assert.deepEqual(icp.criteria.hiringRoles, ["Unity Developer"]);
  assert.deepEqual(icp.unclear, ["company size"]);
  assert.match(prompts[prompts.length - 1], /Unity Developer/, "Gaming option lists sent");
  log("Build ICP with Claude: description → Apollo filters, cleaned to valid values");

  server.close();
  console.log("\nAll team, workspace and Claude-writing checks passed.");
  process.exit(0);
}

main().catch((e) => {
  console.error("✗", e);
  process.exit(1);
});
