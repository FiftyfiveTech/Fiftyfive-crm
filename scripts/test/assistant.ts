/**
 * Tests the in-app Claude assistant loop against a local mock of the Anthropic Messages API.
 * Run after scripts/test/integration.ts (uses its data). Needs DATABASE_URL to a disposable DB.
 */
import "dotenv/config";
import assert from "node:assert/strict";
import http from "node:http";
import { and, eq } from "drizzle-orm";
import { db, schema } from "../../src/db";
import { runAssistant, isConfirmation, assistantError } from "../../src/lib/assistant";
import { checkAllowance, estimateCostUsd } from "../../src/lib/ai-usage";
import { acquireSlot } from "../../src/lib/assistant-load";

let draftIds: string[] = [];
const seen: { tools: string[]; system: string; body: Record<string, any>; headers: http.IncomingHttpHeaders }[] = [];
const USAGE = { input_tokens: 1000, output_tokens: 120, cache_read_input_tokens: 3000, cache_creation_input_tokens: 400 };

// --- Mock Anthropic API: decides the next step from the conversation it receives ---
const server = http.createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", () => {
    assert.ok(req.headers["anthropic-version"], "API version header sent");
    const key = req.headers["x-api-key"] ?? req.headers.authorization?.replace(/^Bearer\s+/i, "");
    assert.equal(key, "test-key", "API key sent");
    const body = JSON.parse(raw);
    seen.push({ tools: body.tools.map((t: { name: string }) => t.name), system: body.system.map((b: { text: string }) => b.text).join("\n"), body, headers: req.headers });
    assert.equal(body.messages[0].role, "user", "conversation starts with a user turn");
    const last = body.messages[body.messages.length - 1];
    const send = (content: unknown[], stop = "end_turn") => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ id: "msg", type: "message", role: "assistant", model: body.model, content, stop_reason: stop, usage: USAGE }));
    };
    const fail = (status: number, type: string, message: string) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify({ type: "error", error: { type, message } }));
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
    if (/refuse me/i.test(text)) return send([], "refusal");
    if (/long answer/i.test(text)) return send([{ type: "thinking", thinking: "", signature: "sig" }, { type: "text", text: "Here is the start" }], "max_tokens");
    if (/bad key/i.test(text)) return fail(401, "authentication_error", "invalid x-api-key");
    if (/no credit/i.test(text)) return fail(400, "invalid_request_error", "Your credit balance is too low to access the Anthropic API.");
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
  const ctx = { user: { id: user.id, name: user.name, email: user.email, role: user.role }, actor: "CLAUDE" as const, workspace: "SOFTWARE" as const, allowedWorkspaces: ["SOFTWARE" as const] };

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
  assert.match(seen[0].system, /only help with CRM and sales work/, "off-topic guardrail in the system prompt");
  assert.match(seen[0].system, new RegExp(user.name), "per-user line in the system prompt");
  const b0 = seen[0].body;
  assert.equal(b0.system[0].cache_control?.type, "ephemeral", "static rules cached");
  assert.equal(b0.system[1].cache_control, undefined, "per-user line after the cache breakpoint");
  assert.equal(b0.cache_control?.type, "ephemeral", "conversation tail auto-cached");
  assert.equal(b0.output_config?.effort, "low");
  assert.equal(b0.max_tokens, 8000);
  assert.equal(b0.fallbacks, "default");
  assert.match(String(seen[0].headers["anthropic-beta"]), /server-side-fallback-2026-07-01/);
  assert.equal(b0.metadata?.user_id, user.id);
  assert.equal(b0.temperature, undefined);
  assert.deepEqual(seen[1].body.messages[1], { role: "assistant", content: [{ type: "tool_use", id: "t1", name: "get_my_day", input: {} }] }, "assistant turn passed back unchanged");
  assert.equal(seen[1].body.messages[2].content[0].type, "tool_result");
  console.log("✓ Claude can read the CRM (get_my_day) — tools, rules, caching, effort and fallback sent to the API");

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

  // 5. Refusals, cut-off answers and history clean-up
  const r6 = await runAssistant(ctx, [{ role: "user", content: "refuse me" }]);
  assert.match(r6.reply, /can't help with that/);
  const r7 = await runAssistant(ctx, [{ role: "user", content: "long answer please" }]);
  assert.match(r7.reply, /Here is the start[\s\S]*continue/);
  const before = seen.length;
  await runAssistant(ctx, [
    { role: "assistant", content: "Earlier reply without its question" },
    { role: "user", content: "Hi" },
    { role: "user", content: "there" },
  ]);
  const sent = seen[before].body.messages;
  assert.equal(sent.length, 1);
  assert.equal(sent[0].content, "Hi\n\nthere", "consecutive user turns merged, leading assistant turn dropped");
  const r8 = await runAssistant(ctx, [{ role: "user", content: "Hi" }, { role: "assistant", content: "Hello!" }]);
  assert.equal(seen.length, before + 1, "no API call when the last turn is not the user's");
  assert.match(r8.reply, /Ask me/);
  console.log("✓ Refusal, max_tokens and history normalisation handled");

  // 6. API errors become clear messages
  for (const [prompt, re] of [["bad key", /API key was rejected/], ["no credit", /out of credits/]] as const) {
    const err = await runAssistant(ctx, [{ role: "user", content: prompt }]).then(() => null, (e) => e);
    assert.ok(err, `${prompt} throws`);
    assert.match(assistantError(err).message, re);
  }
  console.log("✓ Invalid key and empty credit balance give clear messages");

  // 7. Usage is recorded per question, and limits are enforced
  const rows = await db.query.aiUsage.findMany({ where: eq(schema.aiUsage.userId, user.id) });
  assert.ok(rows.length >= 6, `usage rows recorded (${rows.length})`);
  const r = rows.find((x) => x.requests === 2)!;
  assert.ok(r, "two-round question recorded as one row");
  assert.equal(r.inputTokens, 2000);
  assert.equal(r.cacheReadTokens, 6000);
  assert.ok(Math.abs(r.costUsd - estimateCostUsd("claude-sonnet-5-5", { inputTokens: 2000, outputTokens: 240, cacheReadTokens: 6000, cacheWriteTokens: 800 })) < 1e-9);
  assert.ok(rows.some((x) => x.outcome === "refusal") && rows.some((x) => x.outcome === "max_tokens"));
  const rep = { id: user.id, role: "REP" as const };
  process.env.ASSISTANT_DAILY_LIMIT = "1";
  process.env.ASSISTANT_MONTHLY_BUDGET_USD = "0";
  const blocked = await checkAllowance(rep);
  assert.equal(blocked.ok, false);
  assert.match(!blocked.ok ? blocked.reason : "", /today's 1 Ask Claude questions/);
  assert.equal((await checkAllowance({ ...rep, role: "ADMIN" })).ok, true, "admins skip the daily limit");
  process.env.ASSISTANT_DAILY_LIMIT = "0";
  assert.equal((await checkAllowance(rep)).ok, true, "0 = no daily limit");
  process.env.ASSISTANT_MONTHLY_BUDGET_USD = "0.000001";
  const broke = await checkAllowance({ ...rep, role: "ADMIN" });
  assert.equal(broke.ok, false, "monthly budget applies to admins too");
  assert.match(!broke.ok ? broke.reason : "", /budget is used up/);
  delete process.env.ASSISTANT_DAILY_LIMIT;
  delete process.env.ASSISTANT_MONTHLY_BUDGET_USD;
  console.log("✓ Usage recorded per question; daily limit and monthly budget enforced");

  // 8. Overload protection: one question per user, capped server-wide, short queue
  assert.equal((await checkAllowance({ id: user.id, role: "REP" })).ok, true, "no usage caps unless configured");
  process.env.ASSISTANT_MAX_CONCURRENT = "1";
  const a = await acquireSlot("user-a");
  assert.ok(a.ok);
  const twice = await acquireSlot("user-a");
  assert.equal(!twice.ok && twice.status, 429, "same user can't run two questions at once");
  const tooBusy = await acquireSlot("user-b", 50);
  assert.equal(!tooBusy.ok && tooBusy.status, 503, "server full: busy message after a short wait");
  const queued = acquireSlot("user-c", 2000);
  if (a.ok) a.release();
  const c = await queued;
  assert.ok(c.ok, "queued question gets the freed slot");
  assert.equal((await acquireSlot("user-a", 50)).ok, false, "slot went to the waiter, so still full");
  if (c.ok) c.release();
  const again = await acquireSlot("user-a", 50);
  assert.ok(again.ok, "free again after release");
  if (again.ok) again.release();
  delete process.env.ASSISTANT_MAX_CONCURRENT;
  console.log("✓ Overload protection: one question per user, server-wide cap with a short queue");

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
