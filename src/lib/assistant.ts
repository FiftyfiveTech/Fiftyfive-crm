/**
 * In-app "Ask Claude" assistant: Claude (Anthropic Messages API) with the CRM's own tools.
 * The same tool set as the Claude connector (src/lib/mcp/tools.ts), run as the signed-in rep (actor CLAUDE).
 * Actions that email people, spend Apollo credits or convert prospects only run after the user confirms.
 */
import { audit, type Ctx } from "@/lib/services/context";
import { callTool, toolList } from "@/lib/mcp/tools";

export type ChatTurn = { role: "user" | "assistant"; content: string };
export type AssistantStep = { tool: string; ok: boolean; note: string };
export type AssistantReply = { reply: string; steps: AssistantStep[]; needsConfirmation: boolean; changedData: boolean };

const BASE = () => (process.env.ANTHROPIC_BASE_URL || "https://api.anthropic.com").replace(/\/$/, "");
const MODEL = () => process.env.ANTHROPIC_MODEL || "claude-sonnet-5-5";
const MAX_ROUNDS = 10;

/** Tools that act outside the CRM or are hard to undo: need an explicit "yes" from the user first. */
const GATED: Record<string, (input: Record<string, unknown>) => boolean> = {
  approve_email_drafts: () => true,
  record_reply: () => true,
  refill_icp_list: () => true,
  create_icp_list: (i) => Number(i.import_count ?? 0) > 0,
};
const READ_ONLY = new Set(toolList().filter((t) => t.annotations.readOnlyHint).map((t) => t.name));

const CONFIRM_RE = /^\s*(yes|yep|yeah|yup|ok|okay|sure|confirm(ed)?|go ahead|do it|please do|send( them| it)?|approve|proceed|correct)\b/i;
export const isConfirmation = (text: string | undefined) => Boolean(text && CONFIRM_RE.test(text));

function systemPrompt(ctx: Ctx) {
  const today = new Date().toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Dubai" });
  return `You are Claude, working inside FiftyFive CRM for ${ctx.user.name} (${ctx.user.role === "ADMIN" ? "admin" : "sales rep"}). Today is ${today}.
FiftyFive Technologies builds dedicated engineering teams in India. Flow: ICP lists (Apollo filters + hiring signals) → prospects in a 6-step email + LinkedIn sequence → replies → leads in the pipeline (New, Engaged, Meeting, Proposal, Won, Lost).

Rules:
- Use the tools to look things up; never invent names, numbers or results. Start with get_my_day for questions about today.
- Before approve_email_drafts, record_reply, refill_icp_list, or create_icp_list with an import, say exactly what you will do (how many, for whom, credits if any) and ask the user to confirm. Run it only after they say yes.
- LinkedIn steps are manual: write the message, and only call complete_step when the user says they sent it.
- Outreach voice: short, specific to the company's open role, no hype. UAE/Qatar emails have no links; US emails may include https://55talent.com/.
- Reply in plain text for a small chat panel: short paragraphs, "- " bullets, **bold** for key items. No tables, no headings. Keep it under 150 words unless asked for more.`;
}

type Block =
  | { type: "text"; text: string }
  | { type: "tool_use"; id: string; name: string; input: Record<string, unknown> }
  | { type: "tool_result"; tool_use_id: string; content: string; is_error?: boolean };
type Msg = { role: "user" | "assistant"; content: string | Block[] };

async function callClaude(system: string, messages: Msg[]) {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) throw new Error("ANTHROPIC_API_KEY is not set");
  const tools = toolList().map((t) => {
    const { $schema: _s, ...schema } = t.inputSchema as Record<string, unknown>;
    return { name: t.name, description: t.description, input_schema: schema };
  });
  const res = await fetch(`${BASE()}/v1/messages`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" },
    body: JSON.stringify({ model: MODEL(), max_tokens: 1500, system, tools, messages }),
  });
  if (!res.ok) throw new Error(`Claude API error ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return (await res.json()) as { content: Block[]; stop_reason: string };
}

export async function runAssistant(ctx: Ctx, history: ChatTurn[]): Promise<AssistantReply> {
  const turns = history.filter((t) => t.content?.trim()).slice(-20);
  // A "yes" only counts as confirmation when it answers Claude's previous message (which must have
  // spelled out the action). A first message such as "approve my drafts" still gets a summary + question first.
  const last = turns[turns.length - 1];
  const prev = turns[turns.length - 2];
  const confirmed = last?.role === "user" && prev?.role === "assistant" && isConfirmation(last.content);
  const messages: Msg[] = turns.map((t) => ({ role: t.role, content: t.content }));
  const steps: AssistantStep[] = [];
  let needsConfirmation = false;
  let changedData = false;
  const system = systemPrompt(ctx);

  for (let round = 0; round < MAX_ROUNDS; round++) {
    const res = await callClaude(system, messages);
    messages.push({ role: "assistant", content: res.content });
    const uses = res.content.filter((b): b is Extract<Block, { type: "tool_use" }> => b.type === "tool_use");
    if (res.stop_reason !== "tool_use" || uses.length === 0) {
      const reply = res.content.filter((b): b is Extract<Block, { type: "text" }> => b.type === "text").map((b) => b.text).join("\n").trim();
      if (!needsConfirmation && /\?\s*$/.test(reply) && /(confirm|go ahead|shall i|should i|want me to|ok to|proceed)/i.test(reply)) needsConfirmation = true;
      return { reply: reply || "Done.", steps, needsConfirmation, changedData };
    }
    const results: Block[] = [];
    for (const u of uses) {
      const gate = GATED[u.name];
      if (gate && gate(u.input ?? {}) && !confirmed) {
        needsConfirmation = true;
        steps.push({ tool: u.name, ok: false, note: "waiting for your confirmation" });
        results.push({
          type: "tool_result",
          tool_use_id: u.id,
          is_error: true,
          content: "Not executed: this action needs the user's explicit confirmation. Tell the user exactly what you will do and ask them to confirm.",
        });
        continue;
      }
      try {
        const out = await callTool(ctx, u.name, u.input ?? {});
        if (!READ_ONLY.has(u.name)) changedData = true;
        const text = JSON.stringify(out);
        steps.push({ tool: u.name, ok: true, note: summarise(u.name, out) });
        results.push({ type: "tool_result", tool_use_id: u.id, content: text.length > 20000 ? text.slice(0, 20000) + "…(truncated)" : text });
      } catch (e) {
        steps.push({ tool: u.name, ok: false, note: (e as Error).message.slice(0, 120) });
        results.push({ type: "tool_result", tool_use_id: u.id, is_error: true, content: (e as Error).message });
      }
    }
    messages.push({ role: "user", content: results });
  }
  await audit(ctx, "assistant.round_limit");
  return { reply: "I stopped after several steps to keep things safe. Tell me what you'd like me to continue with.", steps, needsConfirmation, changedData };
}

function summarise(tool: string, out: unknown): string {
  if (Array.isArray(out)) return `${out.length} result${out.length === 1 ? "" : "s"}`;
  if (out && typeof out === "object") {
    const o = out as Record<string, unknown>;
    if (typeof o.approved === "number") return `approved ${o.approved}`;
    if (typeof o.imported === "number") return `imported ${o.imported}`;
    if (o.leadId || o.lead_url) return "converted to lead";
    if (Array.isArray(o.due_today)) return `${(o.due_today as unknown[]).length} due today`;
    if (typeof o.total === "number") return `${o.total} found`;
    if (o.ok) return "done";
  }
  return "done";
}
