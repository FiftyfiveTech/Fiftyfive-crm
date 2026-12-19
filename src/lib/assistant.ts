/**
 * In-app "Ask Claude" assistant: Claude (Anthropic Messages API, official SDK) with the CRM's own tools.
 * The same tool set as the Claude connector (src/lib/mcp/tools.ts), run as the signed-in rep (actor CLAUDE).
 * Actions that email people, spend Apollo credits or convert prospects only run after the user confirms.
 * Every question's token use is recorded in ai_usage (see src/lib/ai-usage.ts) for limits and reporting.
 */
import Anthropic from "@anthropic-ai/sdk";
import type {
  BetaContentBlock,
  BetaMessageParam,
  BetaTextBlockParam,
  BetaTool,
  BetaToolResultBlockParam,
  BetaUsage,
} from "@anthropic-ai/sdk/resources/beta/messages/messages";
import { audit, type Ctx } from "@/lib/services/context";
import { callTool, toolList } from "@/lib/mcp/tools";
import { APP_TZ, emptyCounts, recordUsage, type TokenCounts } from "@/lib/ai-usage";

export type ChatTurn = { role: "user" | "assistant"; content: string };
export type AssistantStep = { tool: string; ok: boolean; note: string };
export type AssistantReply = { reply: string; steps: AssistantStep[]; needsConfirmation: boolean; changedData: boolean };

type Effort = "low" | "medium" | "high";
const MODEL = () => process.env.ANTHROPIC_MODEL || "claude-sonnet-5-5";
/** Thinking depth. "low" keeps chat replies fast and cheap; raise it if answers on multi-step work fall short. */
const EFFORT = (): Effort => {
  const e = process.env.ANTHROPIC_EFFORT;
  return e === "medium" || e === "high" ? e : "low";
};
/** Models that accept the server-side refusal fallback (`fallbacks: "default"`). */
const FALLBACK_MODELS = new Set(["claude-sonnet-5-5", "claude-opus-5-5", "claude-opus-5", "claude-fable-5-1", "claude-fable-5-2"]);

const MAX_ROUNDS = 10;
/** Covers thinking as well as the reply; the reply itself is kept short by the system prompt. */
const MAX_TOKENS = 8000;
/** Stay inside the API route's 120 s limit. */
const TIME_BUDGET_MS = 100_000;
const HISTORY_TURNS = 20;
const TOOL_RESULT_CHARS = 20_000;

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

/** Static, so it is identical for every user and request: tools + these rules form one cached prefix. */
const RULES = `You are Claude, working inside FiftyFive CRM, the sales CRM of FiftyFive Technologies, which builds dedicated engineering teams in India.
There are two workspaces with separate lists, prospects, leads and wording: SOFTWARE (FiftyFive Software Engineering: engineering teams, staff augmentation, AI & data) and GAMING (FiftyFive Gaming / Game Studio: game development for game and animation studios: Unity/Unreal developers on contract, fixed-price game MVPs in 1–3 months, in-house art, animation and music; founder Amit worked at King on Candy Crush). Tools work in the user's current workspace unless you pass workspace.
Flow: ICP lists (Apollo filters + hiring signals) → prospects in a 4-step sequence (each step = an email + a LinkedIn action; the next step unlocks only when both parts are done and its day has come; no reply 5 days after the closing step → Marketing list) → replies → leads in the pipeline (New, Engaged, Meeting, Proposal, Won, Lost).

Scope: you help the team with their sales work in this CRM: prospects, leads and deals, the pipeline, outreach emails and LinkedIn messages, replies, ICP lists, follow-ups, and sales advice or reporting on that work. If someone asks for anything else (general knowledge, coding, homework, personal tasks, or writing unrelated to FiftyFive's sales), say in one short sentence that you can only help with CRM and sales work, and don't call any tools.

Rules:
- Use the tools to look things up; never invent names, numbers or results. Start with get_my_day for questions about today.
- Before approve_email_drafts, record_reply, refill_icp_list, or create_icp_list with an import, say exactly what you will do (how many, for whom, credits if any) and ask the user to confirm. Run it only after they say yes.
- LinkedIn parts are manual: write the message, and only call complete_step with part "linkedin" when the user says they did it. Emails sent from the CRM are marked done automatically.
- Approved emails never go out in bursts: one at a time, at least 7 minutes apart, within the daily cap.
- Outreach voice: short, specific to the company's open role, no hype. UAE/Qatar emails have no links; US emails may include https://55talent.com/.
- Reply in plain text for a small chat panel: short paragraphs, "- " bullets, **bold** for key items. No tables, no headings. Keep it under 150 words unless asked for more.`;

function systemBlocks(ctx: Ctx): BetaTextBlockParam[] {
  const today = new Date().toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: APP_TZ });
  const role = ctx.user.role === "ADMIN" ? "admin" : "sales rep";
  return [
    { type: "text", text: RULES, cache_control: { type: "ephemeral" } },
    { type: "text", text: `You are working for ${ctx.user.name} (${role}) in the ${ctx.workspace} workspace. Today is ${today}.` },
  ];
}

let toolDefs: BetaTool[] | null = null;
function claudeTools(): BetaTool[] {
  toolDefs ??= toolList().map((t) => {
    const { $schema: _s, ...schema } = t.inputSchema as Record<string, unknown>;
    return { name: t.name, description: t.description, input_schema: schema as BetaTool["input_schema"] };
  });
  return toolDefs;
}

let client: Anthropic | null = null;
/** Reads ANTHROPIC_API_KEY (and ANTHROPIC_BASE_URL, if set) from the environment. */
const claude = () => (client ??= new Anthropic({ maxRetries: 2 }));

function callClaude(ctx: Ctx, model: string, system: BetaTextBlockParam[], messages: BetaMessageParam[], timeLeftMs: number) {
  return claude().beta.messages.create(
    {
      model,
      max_tokens: MAX_TOKENS,
      system,
      tools: claudeTools(),
      messages,
      output_config: { effort: EFFORT() },
      // Caches the growing conversation, so each tool round re-reads earlier rounds at the cache rate.
      cache_control: { type: "ephemeral" },
      metadata: { user_id: ctx.user.id },
      // If the model declines for safety reasons, the API retries the request on a fallback model.
      ...(FALLBACK_MODELS.has(model) ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const } : {}),
    },
    { timeout: Math.max(5_000, timeLeftMs), maxRetries: timeLeftMs > 30_000 ? 2 : 0 }
  );
}

/** Plain-text chat history → API messages: merges same-role neighbours and starts on a user turn. */
function toMessages(history: ChatTurn[]): { role: "user" | "assistant"; content: string }[] {
  const out: { role: "user" | "assistant"; content: string }[] = [];
  for (const t of history) {
    const text = t.content?.trim();
    if (!text) continue;
    const last = out[out.length - 1];
    if (last?.role === t.role) last.content += `\n\n${text}`;
    else out.push({ role: t.role, content: text });
  }
  const recent = out.slice(-HISTORY_TURNS);
  while (recent.length && recent[0].role !== "user") recent.shift();
  return recent;
}

const textOf = (content: BetaContentBlock[]) =>
  content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("\n").trim();

function addUsage(t: TokenCounts, u: BetaUsage | undefined) {
  if (!u) return;
  t.inputTokens += u.input_tokens ?? 0;
  t.outputTokens += u.output_tokens ?? 0;
  t.cacheReadTokens += u.cache_read_input_tokens ?? 0;
  t.cacheWriteTokens += u.cache_creation_input_tokens ?? 0;
}

export async function runAssistant(ctx: Ctx, history: ChatTurn[]): Promise<AssistantReply> {
  const turns = toMessages(history);
  const last = turns[turns.length - 1];
  if (last?.role !== "user") return { reply: "Ask me anything about your prospects, leads or pipeline.", steps: [], needsConfirmation: false, changedData: false };
  // A "yes" only counts as confirmation when it answers Claude's previous message (which must have
  // spelled out the action). A first message such as "approve my drafts" still gets a summary + question first.
  const prev = turns[turns.length - 2];
  const confirmed = prev?.role === "assistant" && isConfirmation(last.content);

  const messages: BetaMessageParam[] = [...turns];
  const steps: AssistantStep[] = [];
  let needsConfirmation = false;
  let changedData = false;
  const done = (reply: string): AssistantReply => ({ reply, steps, needsConfirmation, changedData });

  const model = MODEL();
  const system = systemBlocks(ctx);
  const tokens = emptyCounts();
  const started = Date.now();
  let requests = 0;
  let outcome = "error";

  try {
    for (let round = 0; round < MAX_ROUNDS; round++) {
      const timeLeft = TIME_BUDGET_MS - (Date.now() - started);
      if (timeLeft < 5_000) {
        outcome = "timeout";
        return done("This is taking longer than expected, so I stopped here. Ask me to continue, or ask for a smaller piece.");
      }
      const res = await callClaude(ctx, model, system, messages, timeLeft);
      requests++;
      addUsage(tokens, res.usage);
      // Pass the assistant turn back unchanged (thinking blocks included) and only ever append.
      messages.push({ role: "assistant", content: res.content });
      const text = textOf(res.content);

      if (res.stop_reason === "refusal") {
        outcome = "refusal";
        return done("I can't help with that one. I can help with your prospects, leads, pipeline and outreach.");
      }
      if (res.stop_reason === "max_tokens") {
        outcome = "max_tokens";
        return done(text ? `${text}\n\n(I ran out of room here. Ask me to continue.)` : "That answer got too long. Try asking for a smaller piece at a time.");
      }
      if (res.stop_reason === "model_context_window_exceeded") {
        outcome = "max_tokens";
        return done("This conversation has grown too long for me. Start a new chat and ask again.");
      }
      const uses = res.content.filter((b) => b.type === "tool_use");
      if (res.stop_reason !== "tool_use" || uses.length === 0) {
        outcome = "ok";
        if (!needsConfirmation && /\?\s*$/.test(text) && /(confirm|go ahead|shall i|should i|want me to|ok to|proceed)/i.test(text)) needsConfirmation = true;
        return done(text || "Done.");
      }

      const results: BetaToolResultBlockParam[] = [];
      for (const u of uses) {
        if (u.type !== "tool_use") continue;
        const input = (u.input ?? {}) as Record<string, unknown>;
        const gate = GATED[u.name];
        if (gate && gate(input) && !confirmed) {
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
          const out = await callTool(ctx, u.name, input);
          if (!READ_ONLY.has(u.name)) changedData = true;
          const json = JSON.stringify(out) ?? "null";
          steps.push({ tool: u.name, ok: true, note: summarise(u.name, out) });
          results.push({ type: "tool_result", tool_use_id: u.id, content: json.length > TOOL_RESULT_CHARS ? json.slice(0, TOOL_RESULT_CHARS) + "…(truncated)" : json });
        } catch (e) {
          steps.push({ tool: u.name, ok: false, note: (e as Error).message.slice(0, 120) });
          results.push({ type: "tool_result", tool_use_id: u.id, is_error: true, content: (e as Error).message });
        }
      }
      messages.push({ role: "user", content: results });
    }
    outcome = "round_limit";
    await audit(ctx, "assistant.round_limit");
    return done("I stopped after several steps to keep things safe. Tell me what you'd like me to continue with.");
  } finally {
    if (requests > 0) {
      await recordUsage({ userId: ctx.user.id, model, requests, tokens, outcome }).catch((e) => console.error("ai_usage insert failed", e));
    }
  }
}

/** A message the chat can show for a failed request, and the HTTP status to send it with. */
export function assistantError(e: unknown): { status: number; message: string } {
  if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError) {
    return { status: 503, message: "Claude isn't available: the company's Anthropic API key was rejected. Ask an admin to check it." };
  }
  if (e instanceof Anthropic.BadRequestError && /credit balance/i.test(e.message)) {
    return { status: 503, message: "Claude isn't available: the Anthropic account is out of credits. Ask an admin to top it up." };
  }
  if (e instanceof Anthropic.RateLimitError) return { status: 429, message: "Claude is handling a lot of requests right now. Try again in a minute." };
  if (e instanceof Anthropic.APIConnectionTimeoutError) return { status: 504, message: "Claude took too long to answer. Try again, or ask for a smaller piece." };
  if (e instanceof Anthropic.APIConnectionError) return { status: 502, message: "Couldn't reach Claude. Try again in a moment." };
  if (e instanceof Anthropic.InternalServerError) return { status: 502, message: "Claude is temporarily unavailable. Try again in a moment." };
  return { status: 502, message: "Claude couldn't finish that. Try again in a moment." };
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
