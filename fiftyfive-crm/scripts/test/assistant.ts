/**
 * Tests the in-app Claude assistant loop against a local mock of the Anthropic Messages API.
 * Run after scripts/test/integration.ts (uses its data). Needs DATABASE_URL to a disposable DB.
 */
import "dotenv/config";
import assert from "node:assert/strict";
import http from "node:http";
import { and, eq } from "drizzle-orm";
import { db, schema } from "../../src/db";
import { runAssistant, isConfirmation } from "../../src/lib/assistant";

let draftIds: string[] = [];
const seen: { tools: string[]; system: string }[] = [];

// --- Mock Anthropic API: decides the next step from the conversation it receives ---
const server = http.createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", () => {
    assert.equal(req.headers["anthropic-version"], "2023-06-01");
    assert.equal(req.headers["x-api-key"], "test-key");
    const body = JSON.parse(raw);
    seen.push({ tools: body.tools.map((t: { name: string }) => t.name), system: body.system });
    const last = body.messages[body.messages.length - 1];
    const send = (content: unknown[], stop = "end_turn") => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ id: "msg", type: "message", role: "assistant", content, stop_reason: stop }));
    };
    if (Array.isArray(last.content) && last.content[0]?.type === "tool_result") {
      const r = last.content[0];
      if (r.is_error && /confirmation/.test(r.content)) return send([{ type: "text", text: `I'm ready to send **${draftIds.length} emails** from your inbox. Shall I go ahead?` }]);
      if (r.is_error) return send([{ type: "text", text: `That didn't work: ${r.content}` }]);
      const data = JSON.parse(r.content);
      if (data.due_today) return send([{ type: "text", text: `You have **${data.due_today.length} touches** due today.\n- Replies: ${data.replies_to_triage.length}` }]);
      if (typeof data.approved === "number") return send([{ type: "text", text: `Done. ${data.approved} emails approved.` }]);
      return send([{ type: "text", text: "Done." }]);
    }
    const text = String(typeof last.content === "string" ? last.content : "");
    if (/run my day/i.test(text)) return send([{ type: "tool_use", id: "t1", name: "get_my_day", input: {} }], "tool_use");
    if (/approve|^yes/i.test(text)) return send([{ type: "tool_use", id: "t2", name: "approve_email_drafts", input: { draft_ids: draftIds } }], "tool_use");
    if (/bad tool/i.test(text)) return send([{ type: "tool_use", id: "t3", name: "move_lead_stage", input: { lead_id: "not-a-uuid", stage: "WON" } }], "tool_use");
    return send([{ type: "text", text: "Hello!" }]);
  });
});

async function main() {
  await new Promise<void>((r) => server.listen(4555, r));
  process.env.ANTHROPIC_BASE_URL = "http://127.0.0.1:4555";
  process.env.ANTHROPIC_API_KEY = "test-key";

  const user = await db.query.users.findFirst({ where: eq(schema.users.role, "ADMIN") });
  assert.ok(user, "run integration.ts first");
  const ctx = { user: { id: user.id, name: user.name, email: user.email, role: user.role }, actor: "CLAUDE" as const };

  // A draft to approve
  const p = await db.query.prospects.findFirst({ where: and(eq(schema.prospects.status, "ACTIVE"), eq(schema.prospects.ownerId, user.id)) });
  const mb = await db.query.mailboxes.findFirst({ where: eq(schema.mailboxes.userId, user.id) });
  assert.ok(p && mb);
  await db.delete(schema.outbox).where(and(eq(schema.outbox.prospectId, p.id), eq(schema.outbox.stepPosition, p.currentStep)));
  const [d] = await db.insert(schema.outbox).values({ prospectId: p.id, mailboxId: mb.id, stepPosition: p.currentStep, toEmail: p.email ?? "x@example.test", subject: "Hi", body: "Hello", status: "DRAFT" }).returning();
  draftIds = [d.id];

  // 1. Read-only tool runs freely
  const r1 = await runAssistant(ctx, [{ role: "user", content: "Run my day" }]);
  assert.equal(r1.steps[0].tool, "get_my_day");
  assert.ok(r1.steps[0].ok);
  assert.match(r1.reply, /touches/);
  assert.equal(r1.changedData, false);
  assert.ok(seen[0].tools.includes("approve_email_drafts") && seen[0].tools.length >= 20, "CRM tools passed to Claude");
  assert.match(seen[0].system, /ask the user to confirm/);
  console.log("✓ Claude can read the CRM (get_my_day) — tools + rules sent to the API");

  // 2. Sending emails is blocked until the user confirms
  const r2 = await runAssistant(ctx, [{ role: "user", content: "Approve all my drafts" }]);
  assert.equal(r2.needsConfirmation, true);
  assert.equal(r2.steps[0].ok, false);
  assert.equal((await db.query.outbox.findFirst({ where: eq(schema.outbox.id, d.id) }))!.status, "DRAFT", "not approved yet");
  console.log("✓ approve_email_drafts blocked without confirmation; Claude asks first");

  // 3. After "yes" it runs, as Claude, and is audited
  const r3 = await runAssistant(ctx, [
    { role: "user", content: "Approve all my drafts" },
    { role: "assistant", content: r2.reply },
    { role: "user", content: "Yes, go ahead" },
  ]);
  assert.equal(r3.steps[0].ok, true);
  assert.equal(r3.changedData, true);
  const after = await db.query.outbox.findFirst({ where: eq(schema.outbox.id, d.id) });
  assert.equal(after!.status, "APPROVED");
  assert.equal(after!.approvedVia, "CLAUDE");
  const log = await db.query.auditLog.findFirst({ where: and(eq(schema.auditLog.actor, "CLAUDE"), eq(schema.auditLog.action, "claude.approve_email_drafts")) });
  assert.ok(log, "audited");
  console.log("✓ After “Yes” the drafts are approved via Claude and written to the audit log");

  // 4. Tool errors come back to Claude instead of crashing
  const r4 = await runAssistant(ctx, [{ role: "user", content: "bad tool please" }]);
  assert.equal(r4.steps[0].ok, false);
  assert.match(r4.steps[0].note, /Invalid arguments/);
  console.log("✓ Invalid tool input is reported back safely");

  assert.ok(isConfirmation("yes") && isConfirmation("Go ahead") && !isConfirmation("no") && !isConfirmation("what would you send?"));
  // "yes" as the very first message is not a confirmation of anything
  const r5 = await runAssistant(ctx, [{ role: "user", content: "yes" }]);
  assert.equal(r5.needsConfirmation, true, "first-message yes does not approve");
  console.log("✓ Confirmation detection");
  console.log("\nAll assistant checks passed.");
  server.close();
  process.exit(0);
}
main().catch((e) => { console.error("✗", e); process.exit(1); });
