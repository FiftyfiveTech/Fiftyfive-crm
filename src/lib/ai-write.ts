/**
 * "Write with Claude" (email suggestions and rewrites) and "Build with Claude" (ICP filters from a plain description).
 * One Claude call each, no tools. Uses the same API key, model and usage limits as the Ask Claude chat,
 * and records every call in ai_usage.
 */
import Anthropic from "@anthropic-ai/sdk";
import { and, asc, eq } from "drizzle-orm";
import { z } from "zod";
import { db, schema } from "@/db";
import type { Region, ServiceLine, Workspace } from "@/db/schema";
import { emptyCounts, recordUsage } from "@/lib/ai-usage";
import { EMPLOYEE_RANGES, ICP_OPTIONS, REGIONS, SERVICE_LINES, regionLabel, serviceLabel, WORKSPACE_INFO } from "@/lib/constants";
import { renderStep, stepsForProspect } from "@/lib/services/inside-sales";
import { ServiceError, type Ctx } from "@/lib/services/context";

const MODEL = () => process.env.ANTHROPIC_MODEL || "claude-sonnet-5-5";
let client: Anthropic | null = null;
const claude = () => (client ??= new Anthropic({ maxRetries: 2 }));

/** One Claude call that must answer with a JSON object; usage is recorded either way. */
async function claudeJson(ctx: Ctx, system: string, prompt: string, maxTokens = 2500): Promise<unknown> {
  if (!process.env.ANTHROPIC_API_KEY) throw new ServiceError("Claude isn't set up yet: add ANTHROPIC_API_KEY on the server.");
  const model = MODEL();
  const tokens = emptyCounts();
  let outcome = "ok";
  try {
    const res = await claude().messages.create(
      { model, max_tokens: maxTokens, system, messages: [{ role: "user", content: prompt }], metadata: { user_id: ctx.user.id } },
      { timeout: 60_000 }
    );
    tokens.inputTokens = res.usage.input_tokens ?? 0;
    tokens.outputTokens = res.usage.output_tokens ?? 0;
    tokens.cacheReadTokens = res.usage.cache_read_input_tokens ?? 0;
    tokens.cacheWriteTokens = res.usage.cache_creation_input_tokens ?? 0;
    if (res.stop_reason === "refusal") {
      outcome = "refusal";
      throw new ServiceError("Claude couldn't help with that. Try different wording.");
    }
    const text = res.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("").trim();
    const json = text.replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "");
    const start = json.indexOf("{");
    const end = json.lastIndexOf("}");
    if (start < 0 || end < start) {
      outcome = "error";
      throw new ServiceError("Claude's answer couldn't be read. Please try again.");
    }
    return JSON.parse(json.slice(start, end + 1));
  } catch (e) {
    if (outcome === "ok") outcome = "error";
    if (e instanceof ServiceError) throw e;
    if (e instanceof SyntaxError) throw new ServiceError("Claude's answer couldn't be read. Please try again.");
    const status = (e as { status?: number }).status;
    throw new ServiceError(status === 429 ? "Claude is busy right now. Try again in a minute." : "Couldn't reach Claude. Please try again.");
  } finally {
    await recordUsage({ userId: ctx.user.id, model, requests: 1, tokens, outcome }).catch(() => {});
  }
}

/* ------------------------------ Write with Claude ------------------------------ */

export type EmailSuggestion = { label: string; why: string; subject: string | null; body: string };

const PITCH: Record<Workspace, string> = {
  SOFTWARE:
    "FiftyFive Technologies builds dedicated engineering teams in India (staff augmentation, AI & data, custom development). Typically productive within 2 weeks at a fraction of local hiring cost. Clients include King, Ericsson, NIBE, Gelato, Apica, Plugsurfing and Qopla (Sweden/Europe/US); DP World, Dubai Technologies, TAQA and Artefact (Middle East). Can share 3 pre-vetted profiles within 48 hours.",
  GAMING:
    "FiftyFive Game Studio (fiftyfivegamestudio.com) does game development as a service for game and animation studios: casual, mobile, PC and WebGL games built in 1–6 months. Offers: dedicated Unity/Unreal developers on contract (USD 15–27/hour), fixed-price game MVPs in 1–3 months (USD 4,500–15,000), and support teams. Developers, game artists, animators and music artists are in-house; games are seen through to launch. Founder Amit worked at King (Candy Crush) in Stockholm before starting the studio.",
};

const EMAIL_RULES = `You write B2B outreach emails for a sales rep. Rules:
- Short: 50–120 words. Plain text, no markdown, no emojis, no hype words ("revolutionary", "game-changing").
- Specific: lead with the company's open role or situation. One clear, low-effort call to action.
- Only use facts given to you. Never invent clients, numbers, prices or case studies beyond what is provided.
- Middle East (UAE/Qatar/KSA) emails contain no links.
- Start with "Hi {first name}," and end with the sign-off exactly as given.
- Follow-ups are replies in the same email thread: no subject (null), and don't repeat the first email.
Answer with JSON only.`;

export async function emailContext(ctx: Ctx, prospectId: string) {
  const p = await db.query.prospects.findFirst({
    where: eq(schema.prospects.id, prospectId),
    with: { company: true, icpList: true, owner: { columns: { name: true, signature: true } } },
  });
  if (!p) throw new ServiceError("Prospect not found");
  if (p.workspace !== ctx.workspace) throw new ServiceError("That prospect is in the other workspace");
  const steps = await stepsForProspect(p);
  const step = steps[p.currentStep];
  if (!step) throw new ServiceError("This prospect has no step to write for");
  const sent = await db
    .select({ subject: schema.outbox.subject, body: schema.outbox.body })
    .from(schema.outbox)
    .where(and(eq(schema.outbox.prospectId, p.id), eq(schema.outbox.status, "SENT")))
    .orderBy(asc(schema.outbox.sentAt));
  const template = await renderStep(p.id, step, sent[0]?.subject ?? null);
  const sender = p.owner?.name ?? ctx.user.name;
  const signOff = step.position === 0 ? (p.workspace === "GAMING" ? `${sender}\nFiftyFive Game Studio · fiftyfivegamestudio.com` : p.owner?.signature || sender) : sender.split(" ")[0];
  const sig = p.hiringSignal;
  const chips = [
    sig?.role ? `Hiring ${sig.role}` : null,
    sig?.openJobs ? `${sig.openJobs} open roles` : null,
    [p.title, p.company?.name].filter(Boolean).join(" at ") || null,
    `${regionLabel(p.icpList.region).split(" (")[0]} · ${serviceLabel(p.icpList.serviceLine)}`,
    `Step ${p.currentStep + 1} of ${steps.length}: ${step.name}`,
    sent.length ? `${sent.length} earlier email${sent.length > 1 ? "s" : ""}, no reply` : "First email",
  ].filter(Boolean) as string[];
  return { p, step, steps, sent, template, signOff, chips };
}

function describe(c: Awaited<ReturnType<typeof emailContext>>, workspace: Workspace) {
  const { p, step, steps, sent, template, signOff } = c;
  return [
    `What we sell (${WORKSPACE_INFO[workspace].full}): ${PITCH[workspace]}`,
    `Prospect: ${p.firstName} ${p.lastName ?? ""}, ${p.title ?? "unknown title"} at ${p.company?.name ?? "their company"}${p.company?.industry ? ` (${p.company.industry})` : ""}${p.company?.employeeCount ? `, ~${p.company.employeeCount} employees` : ""}. Location: ${[p.city, p.country].filter(Boolean).join(", ") || "unknown"}. Region: ${regionLabel(p.icpList.region)}.`,
    p.hiringSignal ? `Hiring signal: the company is hiring a ${p.hiringSignal.role}${p.hiringSignal.openJobs ? ` (${p.hiringSignal.openJobs} open roles)` : ""}${p.hiringSignal.postedAt ? `, posted ${p.hiringSignal.postedAt.slice(0, 10)}` : ""}.` : "No hiring signal.",
    `ICP list: "${p.icpList.name}". Service line: ${serviceLabel(p.icpList.serviceLine)}.`,
    `This email: step ${step.position + 1} of ${steps.length} ("${step.name}")${step.position > 0 ? `, a reply in the same thread as "${sent[0]?.subject ?? template.subject}"` : ", the first email"}.`,
    sent.length ? `Emails already sent:\n${sent.map((s, i) => `--- ${i + 1}. ${s.subject}\n${s.body.slice(0, 700)}`).join("\n")}` : "No emails sent yet.",
    `Sign off exactly with:\n${signOff}`,
  ].join("\n\n");
}

const suggestionSchema = z.object({
  label: z.string().min(1).max(60),
  why: z.string().max(140).default(""),
  subject: z.string().max(200).nullable().optional(),
  body: z.string().min(10).max(4000),
});

/** Three different emails for the prospect's current step. */
export async function suggestEmails(ctx: Ctx, prospectId: string) {
  const c = await emailContext(ctx, prospectId);
  const prompt = `${describe(c, ctx.workspace)}\n\nWrite 3 different emails for this step, each with a different angle (for example: lead with their hiring, proof from similar clients, short and direct). Return JSON: {"suggestions":[{"label":"2–4 word name of the angle","why":"one short line on why it could work","subject":${c.step.position === 0 ? '"subject line"' : "null"},"body":"full email"}]}`;
  const out = z.object({ suggestions: z.array(suggestionSchema).min(1).max(4) }).parse(await claudeJson(ctx, EMAIL_RULES, prompt));
  return {
    chips: c.chips,
    suggestions: out.suggestions.slice(0, 3).map((s) => ({ ...s, subject: c.step.position === 0 ? s.subject ?? c.template.subject : c.template.subject })),
  };
}

/** Rewrites the rep's current draft following their instruction. */
export async function rewriteEmail(ctx: Ctx, prospectId: string, draft: { subject: string; body: string }, instruction: string) {
  const c = await emailContext(ctx, prospectId);
  const prompt = `${describe(c, ctx.workspace)}\n\nThe rep's current draft:\nSubject: ${draft.subject}\n${draft.body}\n\nRewrite the draft following this instruction from the rep: "${instruction}". Keep what already works. Return JSON: {"label":"Your draft, rewritten","why":"what you changed, in one short line","subject":${c.step.position === 0 ? '"subject line"' : "null"},"body":"full email"}`;
  const s = suggestionSchema.parse(await claudeJson(ctx, EMAIL_RULES, prompt));
  return { chips: c.chips, suggestions: [{ ...s, subject: c.step.position === 0 ? s.subject ?? draft.subject : c.template.subject }] };
}

/* ------------------------------ Build ICP with Claude ------------------------------ */

const ICP_RULES = `You turn a sales rep's plain description of their ideal customer into Apollo search filters. Use the provided option lists where they fit; you may add other values only when the description clearly asks for them. Keep lists short and focused. Answer with JSON only.`;

const icpSchema = z.object({
  name: z.string().min(3).max(120),
  region: z.string(),
  service_line: z.string(),
  titles: z.array(z.string()).max(12).default([]),
  locations: z.array(z.string()).max(12).default([]),
  employee_ranges: z.array(z.string()).max(6).default([]),
  industries: z.array(z.string()).max(10).default([]),
  hiring_roles: z.array(z.string()).max(12).default([]),
  job_locations: z.array(z.string()).max(10).default([]),
  min_open_jobs: z.number().int().min(0).max(100).nullable().optional(),
  posted_within_days: z.number().int().min(1).max(365).nullable().optional(),
  summary: z.string().max(400).default(""),
  unclear: z.array(z.string()).max(6).default([]),
});

export async function buildIcpFromText(ctx: Ctx, text: string) {
  const o = ICP_OPTIONS[ctx.workspace];
  const regions = REGIONS.map((r) => r.value);
  const services = SERVICE_LINES.map((s) => s.value);
  const prompt = [
    `Workspace: ${WORKSPACE_INFO[ctx.workspace].full}. ${PITCH[ctx.workspace]}`,
    `Options:\n- hiring_roles (roles the company is hiring for): ${o.roles.join(", ")}\n- titles (decision makers to contact): ${o.titles.join(", ")}\n- locations (company HQ): ${o.locations.join(", ")}\n- job_locations: ${o.jobLocations.join(", ")}\n- industries: ${o.industries.join(", ")}\n- employee_ranges (use these exact values): ${EMPLOYEE_RANGES.map((r) => `${r.value} (${r.label})`).join(", ")}\n- region (one of): ${regions.join(", ")}\n- service_line (one of): ${services.join(", ")}\n- posted_within_days: 7, 14, 30, 60 or 90`,
    `Description from the rep: """${text.slice(0, 1500)}"""`,
    `Return JSON: {"name":"short list name","region":"...","service_line":"...","titles":[],"locations":[],"employee_ranges":[],"industries":[],"hiring_roles":[],"job_locations":[],"min_open_jobs":2,"posted_within_days":30,"summary":"one line on what you set up","unclear":["anything you couldn't tell from the description"]}`,
  ].join("\n\n");
  const r = icpSchema.parse(await claudeJson(ctx, ICP_RULES, prompt, 1500));
  const within = [7, 14, 30, 60, 90].find((n) => n >= (r.posted_within_days ?? 30)) ?? 90;
  return {
    name: r.name,
    region: (regions.includes(r.region as Region) ? r.region : "OTHER") as Region,
    serviceLine: (services.includes(r.service_line as ServiceLine) ? r.service_line : WORKSPACE_INFO[ctx.workspace].defaultService) as ServiceLine,
    criteria: {
      titles: r.titles,
      locations: r.locations,
      employeeRanges: r.employee_ranges.filter((v) => EMPLOYEE_RANGES.some((e) => e.value === v)),
      industries: r.industries,
      hiringRoles: r.hiring_roles,
      jobLocations: r.job_locations,
      minOpenJobs: r.min_open_jobs ?? 2,
      postedWithinDays: within,
    },
    summary: r.summary,
    unclear: r.unclear,
  };
}
