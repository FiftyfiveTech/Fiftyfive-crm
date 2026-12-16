/**
 * Ask Claude usage: token counts and estimated cost per question, the per-user daily limit and the
 * monthly budget. Costs are estimates from list prices; the Anthropic Console is the billing source of truth.
 */
import { and, count, eq, gt, gte, sql } from "drizzle-orm";
import { db, schema } from "@/db";

/** Days and months for limits are counted in this time zone. */
export const APP_TZ = "Asia/Dubai";

export type TokenCounts = { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number };
export const emptyCounts = (): TokenCounts => ({ inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 });

/** US$ per million tokens. Cache writes use the 5-minute rate. Unknown models are priced as Sonnet 5.5. */
type Price = { input: number; output: number; cacheRead: number; cacheWrite: number };
const PRICES: Record<string, Price> = {
  "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
  "claude-fable-5-2": { input: 8, output: 40, cacheRead: 0.2, cacheWrite: 10 },
};

export function estimateCostUsd(model: string, t: TokenCounts) {
  const p = PRICES[model] ?? PRICES["claude-sonnet-5-5"];
  return (t.inputTokens * p.input + t.outputTokens * p.output + t.cacheReadTokens * p.cacheRead + t.cacheWriteTokens * p.cacheWrite) / 1_000_000;
}

const limit = (v: string | undefined, fallback: number) => {
  if (v === undefined || v.trim() === "") return fallback;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
};

/**
 * Optional caps, off unless set (blank or 0 = no limit). Admins are not held to the daily limit;
 * the monthly budget applies to everyone. Overload protection is separate: see assistant-load.ts.
 */
export function assistantLimits() {
  return {
    dailyPerUser: limit(process.env.ASSISTANT_DAILY_LIMIT, 0),
    monthlyBudgetUsd: limit(process.env.ASSISTANT_MONTHLY_BUDGET_USD, 0),
  };
}

const u = schema.aiUsage;
const dayStart = sql`(date_trunc('day', now() at time zone ${APP_TZ}) at time zone ${APP_TZ})`;
const monthStart = sql`(date_trunc('month', now() at time zone ${APP_TZ}) at time zone ${APP_TZ})`;

async function monthCostUsd() {
  const [row] = await db.select({ cost: sql<number>`coalesce(sum(${u.costUsd}), 0)` }).from(u).where(gte(u.createdAt, monthStart));
  return Number(row?.cost ?? 0);
}

export type Allowance = { ok: true } | { ok: false; reason: string };

export async function checkAllowance(user: { id: string; role: "ADMIN" | "REP" }): Promise<Allowance> {
  const { dailyPerUser, monthlyBudgetUsd } = assistantLimits();
  if (monthlyBudgetUsd > 0 && (await monthCostUsd()) >= monthlyBudgetUsd) {
    return { ok: false, reason: "Ask Claude is paused: this month's AI budget is used up. Ask an admin to raise it." };
  }
  if (dailyPerUser > 0 && user.role !== "ADMIN") {
    const [row] = await db
      .select({ n: count() })
      .from(u)
      .where(and(eq(u.userId, user.id), gte(u.createdAt, dayStart), gt(u.requests, 0)));
    if (Number(row?.n ?? 0) >= dailyPerUser) {
      return { ok: false, reason: `You've used today's ${dailyPerUser} Ask Claude questions. They reset at midnight (UAE time).` };
    }
  }
  return { ok: true };
}

export async function recordUsage(v: { userId: string; model: string; requests: number; tokens: TokenCounts; outcome: string }) {
  await db.insert(u).values({
    userId: v.userId,
    model: v.model,
    requests: v.requests,
    ...v.tokens,
    costUsd: estimateCostUsd(v.model, v.tokens),
    outcome: v.outcome,
  });
}

/** This month's spend and per-user counts, for Settings. */
export async function usageSummary() {
  const rows = await db
    .select({
      userId: u.userId,
      questions: count(),
      today: sql<number>`count(*) filter (where ${u.createdAt} >= ${dayStart})`,
      cost: sql<number>`coalesce(sum(${u.costUsd}), 0)`,
    })
    .from(u)
    .where(and(gte(u.createdAt, monthStart), gt(u.requests, 0)))
    .groupBy(u.userId);
  const users = rows
    .map((r) => ({ userId: r.userId, questions: Number(r.questions), today: Number(r.today), costUsd: Number(r.cost) }))
    .sort((a, b) => b.costUsd - a.costUsd);
  return { limits: assistantLimits(), monthCostUsd: users.reduce((s, r) => s + r.costUsd, 0), users };
}
