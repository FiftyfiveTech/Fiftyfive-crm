/**
 * Tools exposed to Claude through the FiftyFive CRM connector (MCP).
 * Every call runs as the signed-in rep and is written to the audit log with actor CLAUDE.
 * There are deliberately no delete tools.
 */
import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";
import { and, asc, desc, eq, inArray, isNull, lt } from "drizzle-orm";
import { db, schema } from "@/db";
import { audit, type Ctx } from "@/lib/services/context";
import * as IS from "@/lib/services/inside-sales";
import * as LS from "@/lib/services/leads";
import { fullName, stageLabel } from "@/lib/constants";

type Annotations = { readOnlyHint?: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint?: boolean; title?: string };
type Tool<S extends z.ZodTypeAny = z.ZodTypeAny> = {
  name: string;
  description: string;
  schema: S;
  annotations: Annotations;
  run: (ctx: Ctx, args: z.infer<S>) => Promise<unknown>;
};
const tool = <S extends z.ZodTypeAny>(t: Tool<S>) => t as unknown as Tool;
const READ: Annotations = { readOnlyHint: true, openWorldHint: false };
const WRITE: Annotations = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };

const regionE = z.enum(schema.regionEnum.enumValues);
const serviceE = z.enum(schema.serviceLineEnum.enumValues);
const stageE = z.enum(schema.stageEnum.enumValues);
const appUrl = () => (process.env.APP_URL || process.env.NEXTAUTH_URL || "").replace(/\/$/, "");
const link = (path: string) => `${appUrl()}${path}`;

const criteria = z.object({
  titles: z.array(z.string()).describe("Decision-maker titles to contact, e.g. ['CTO','VP Engineering']").default([]),
  locations: z.array(z.string()).describe("Company HQ locations, e.g. ['United Arab Emirates']").default([]),
  employee_ranges: z.array(z.string()).describe("Apollo ranges like '51,200', '201,500'").default([]),
  industries: z.array(z.string()).describe("Industry keywords, e.g. ['SaaS','Fintech']").default([]),
  hiring_roles: z.array(z.string()).describe("Hiring signal: roles in the company's active job posts, e.g. ['Java Developer']").default([]),
  job_locations: z.array(z.string()).describe("Where those jobs are, e.g. ['United Arab Emirates','Remote']").default([]),
  min_open_jobs: z.number().int().min(0).optional().describe("Minimum active job postings at the company"),
  posted_within_days: z.number().int().min(1).optional().describe("Only jobs posted in the last N days"),
});
const toCriteria = (c: z.infer<typeof criteria>) => ({
  titles: c.titles, locations: c.locations, employeeRanges: c.employee_ranges, industries: c.industries,
  hiringRoles: c.hiring_roles, jobLocations: c.job_locations, minOpenJobs: c.min_open_jobs, postedWithinDays: c.posted_within_days,
});

async function userByEmail(email?: string) {
  if (!email) return undefined;
  const u = await db.query.users.findFirst({ where: eq(schema.users.email, email.toLowerCase()), columns: { id: true } });
  if (!u) throw new Error(`No CRM user with email ${email}`);
  return u.id;
}

export const TOOLS: Tool[] = [
  /* ------------------------------ Overview ------------------------------ */
  tool({
    name: "get_my_day",
    description: "Start here. The signed-in rep's day: outreach due today (emails, LinkedIn, calls), drafts waiting for approval, replies to triage, overdue lead follow-ups and pipeline headline numbers.",
    schema: z.object({ team: z.boolean().default(false).describe("true = whole team instead of just me") }),
    annotations: READ,
    run: async (ctx, a) => {
      const owner = a.team ? undefined : ctx.user.id;
      const [queue, replies, done, pipeline] = await Promise.all([IS.todayQueue(owner), IS.repliesToTriage(owner), IS.touchesToday(owner), LS.pipelineSummary(owner)]);
      const overdue = await db
        .select({ id: schema.tasks.id, title: schema.tasks.title, dueAt: schema.tasks.dueAt, leadId: schema.tasks.leadId })
        .from(schema.tasks)
        .where(and(isNull(schema.tasks.completedAt), lt(schema.tasks.dueAt, new Date()), owner ? eq(schema.tasks.assigneeId, owner) : undefined))
        .orderBy(asc(schema.tasks.dueAt))
        .limit(25);
      return {
        user: ctx.user.name,
        touches_done_today: done,
        due_today: queue.map((q) => ({
          prospect_id: q.prospect.id,
          name: fullName(q.prospect),
          company: q.prospect.company?.name,
          step: `${q.step.position + 1}/${q.totalSteps} ${q.step.name}`,
          channel: q.step.channel,
          hiring_signal: q.prospect.hiringSignal?.role,
          draft: q.draft ? { id: q.draft.id, status: q.draft.status } : null,
          has_email: Boolean(q.prospect.email),
        })),
        replies_to_triage: replies.map((r) => ({ prospect_id: r.id, name: fullName(r), company: r.company?.name, reply: r.replySummary, url: link(`/prospects/${r.id}`) })),
        overdue_lead_follow_ups: overdue,
        pipeline: { open: pipeline.openPipeline, weighted: pipeline.weightedPipeline, open_deals: pipeline.openDeals, deals_with_no_next_step: pipeline.dealsWithNoNextStep.length },
      };
    },
  }),

  /* ------------------------------ ICP lists ------------------------------ */
  tool({
    name: "list_icp_lists",
    description: "All ICP lists with their criteria, hiring signals and funnel stats (prospects, contacted, replied, converted, reply rate).",
    schema: z.object({}),
    annotations: READ,
    run: async () => {
      const lists = await db.query.icpLists.findMany({ with: { owner: { columns: { name: true } } }, orderBy: asc(schema.icpLists.createdAt) });
      const stats = await IS.icpListStats();
      return lists.map((l) => {
        const s = stats.find((x) => x.listId === l.id);
        return { id: l.id, name: l.name, owner: l.owner?.name, region: l.region, service_line: l.serviceLine, active: l.active, daily_limit: l.dailyLimit, auto_refill: l.autoRefill, criteria: l.criteria, stats: s ?? null, reply_rate_pct: s?.contacted ? Math.round((s.replied / s.contacted) * 100) : 0, url: link(`/icp/${l.id}`) };
      });
    },
  }),
  tool({
    name: "search_apollo",
    description: "Preview Apollo matches for ICP criteria including hiring signals (no credits used, nothing saved). Shows who is already in the CRM.",
    schema: z.object({ criteria, page: z.number().int().min(1).default(1) }),
    annotations: { ...READ, openWorldHint: true },
    run: async (_ctx, a) => {
      const r = await IS.previewIcpSearch(toCriteria(a.criteria), a.page);
      return { total_matches: r.totalEntries, page: r.page, total_pages: r.totalPages, people: r.prospects.map((p) => ({ name: `${p.firstName} ${p.lastName ?? ""}`.trim(), title: p.title, company: p.company.name, employees: p.company.employeeCount, location: [p.city, p.country].filter(Boolean).join(", "), already_in_crm: p.alreadyInCrm })) };
    },
  }),
  tool({
    name: "create_icp_list",
    description: "Create an ICP list from Apollo criteria + hiring signals. With import_count > 0 it immediately pulls that many new prospects (reveals emails with Apollo credits) and starts them on step 1 today. Only people with an Apollo-verified email and a LinkedIn profile are added; the result counts those left out (notVerified, noLinkedin). The list then refills daily.",
    schema: z.object({
      name: z.string().min(3),
      region: regionE,
      service_line: serviceE,
      criteria,
      daily_limit: z.number().int().min(1).max(200).default(25),
      owner_email: z.string().email().optional().describe("Rep who owns the list; default: me"),
      import_count: z.number().int().min(0).max(200).default(0),
    }),
    annotations: { ...WRITE, openWorldHint: true },
    run: async (ctx, a) => {
      const list = await IS.createIcpList(ctx, { name: a.name, region: a.region, serviceLine: a.service_line, ownerId: await userByEmail(a.owner_email), dailyLimit: a.daily_limit, criteria: toCriteria(a.criteria) });
      const imported = a.import_count ? await IS.refillList(ctx, list.id, a.import_count) : null;
      return { id: list.id, url: link(`/icp/${list.id}`), imported };
    },
  }),
  tool({
    name: "refill_icp_list",
    description: "Pull the next batch of new matching prospects from Apollo into an ICP list now (skips anyone already in the CRM; reveals emails with Apollo credits).",
    schema: z.object({ list_id: z.string().uuid(), count: z.number().int().min(1).max(200).optional() }),
    annotations: { ...WRITE, openWorldHint: true },
    run: (ctx, a) => IS.refillList(ctx, a.list_id, a.count),
  }),

  /* ------------------------------ Prospects ------------------------------ */
  tool({
    name: "list_prospects",
    description: "Search prospects (pre-lead contacts in ICP lists) by list, status or text.",
    schema: z.object({
      list_id: z.string().uuid().optional(),
      status: z.enum(schema.prospectStatusEnum.enumValues).optional(),
      query: z.string().optional(),
      mine: z.boolean().default(false),
      limit: z.number().int().min(1).max(200).default(50),
    }),
    annotations: READ,
    run: async (ctx, a) => {
      const r = await IS.listProspects({ listId: a.list_id, status: a.status, q: a.query, ownerId: a.mine ? ctx.user.id : undefined, limit: a.limit });
      return { total: r.total, prospects: r.rows.map((p) => ({ id: p.id, name: fullName(p), title: p.title, company: p.company, email: p.email, status: p.status, step_index: p.currentStep, next_due: p.nextDueAt, hiring_signal: p.hiringSignal, reply: p.replySummary, list: p.listName, owner: p.owner, lead_id: p.leadId })) };
    },
  }),
  tool({
    name: "get_prospect",
    description: "Full prospect record: contact details, hiring signal, sequence progress and every touch (emails sent, LinkedIn steps, replies).",
    schema: z.object({ prospect_id: z.string().uuid() }),
    annotations: READ,
    run: async (_ctx, a) => {
      const p = await IS.getProspect(a.prospect_id);
      if (!p) throw new Error("Prospect not found");
      return {
        id: p.id, name: fullName(p), title: p.title, email: p.email, phone: p.phone, linkedin: p.linkedinUrl, company: p.company?.name,
        company_domain: p.company?.domain, status: p.status, hiring_signal: p.hiringSignal, list: p.icpList.name, owner: p.owner?.name,
        sequence: p.steps.map((s, i) => ({ step: i + 1, day: s.dayOffset + 1, channel: s.channel, name: s.name, state: i < p.currentStep ? "done" : i === p.currentStep && p.status === "ACTIVE" ? "current" : "pending" })),
        touches: p.touches.map((t) => ({ at: t.createdAt, kind: t.kind, channel: t.channel, subject: t.subject, body: t.body, by: t.actor })),
        reply: p.replySummary, lead_id: p.leadId, url: link(`/prospects/${p.id}`),
      };
    },
  }),
  tool({
    name: "complete_step",
    description: "Mark the prospect's current sequence step as done (e.g. LinkedIn request sent, call made, or email sent manually) and schedule the next step.",
    schema: z.object({ prospect_id: z.string().uuid(), note: z.string().optional() }),
    annotations: WRITE,
    run: async (ctx, a) => {
      await IS.markStepDone(ctx, a.prospect_id, a.note);
      return { ok: true };
    },
  }),
  tool({
    name: "skip_step",
    description: "Skip the prospect's current sequence step and move to the next one.",
    schema: z.object({ prospect_id: z.string().uuid() }),
    annotations: WRITE,
    run: async (ctx, a) => {
      await IS.skipStep(ctx, a.prospect_id);
      return { ok: true };
    },
  }),
  tool({
    name: "record_reply",
    description:
      "Record how a prospect replied. INTERESTED or MEETING converts them into a lead in the pipeline (with full outreach history and a 'book discovery call' follow-up) and stops the sequence. NOT_NOW pauses 60 days; NOT_INTERESTED / WRONG_PERSON close; UNSUBSCRIBE never emails again.",
    schema: z.object({
      prospect_id: z.string().uuid(),
      outcome: z.enum(["INTERESTED", "MEETING", "NOT_NOW", "NOT_INTERESTED", "WRONG_PERSON", "UNSUBSCRIBE"]),
      note: z.string().optional().describe("What they said, in one line"),
      channel: z.enum(["EMAIL", "LINKEDIN", "CALL"]).default("EMAIL"),
      deal_value_usd: z.number().int().min(0).optional(),
    }),
    annotations: WRITE,
    run: async (ctx, a) => {
      const r = await IS.recordReply(ctx, a.prospect_id, { outcome: a.outcome, note: a.note, channel: a.channel, dealValue: a.deal_value_usd ?? null });
      return { ...r, lead_url: r.leadId ? link(`/leads/${r.leadId}`) : null };
    },
  }),

  /* ------------------------------ Email drafts ------------------------------ */
  tool({
    name: "list_email_drafts",
    description: "Outreach emails waiting to be sent: DRAFT (needs approval), APPROVED (queued for the sending window) or FAILED.",
    schema: z.object({ status: z.enum(["DRAFT", "APPROVED", "FAILED"]).default("DRAFT"), mine: z.boolean().default(true), limit: z.number().int().min(1).max(100).default(50) }),
    annotations: READ,
    run: async (ctx, a) => {
      const rows = await db
        .select({ o: schema.outbox, p: schema.prospects, c: schema.companies.name })
        .from(schema.outbox)
        .innerJoin(schema.prospects, eq(schema.outbox.prospectId, schema.prospects.id))
        .leftJoin(schema.companies, eq(schema.prospects.companyId, schema.companies.id))
        .where(and(eq(schema.outbox.status, a.status), a.mine ? eq(schema.prospects.ownerId, ctx.user.id) : undefined))
        .orderBy(asc(schema.outbox.createdAt))
        .limit(a.limit);
      return rows.map(({ o, p, c }) => ({ draft_id: o.id, prospect_id: p.id, to: `${fullName(p)} <${o.toEmail}>`, company: c, hiring_signal: p.hiringSignal?.role, step: o.stepPosition + 1, subject: o.subject, body: o.body, error: o.error }));
    },
  }),
  tool({
    name: "update_email_draft",
    description: "Rewrite a draft's subject and/or body before it is sent (e.g. to personalise using the prospect's company and hiring signal).",
    schema: z.object({ draft_id: z.string().uuid(), subject: z.string().optional(), body: z.string().optional() }),
    annotations: WRITE,
    run: async (ctx, a) => {
      const patch: { subject?: string; body?: string } = {};
      if (a.subject) patch.subject = a.subject;
      if (a.body) patch.body = a.body;
      await db.update(schema.outbox).set(patch).where(and(eq(schema.outbox.id, a.draft_id), inArray(schema.outbox.status, ["DRAFT", "APPROVED", "FAILED"])));
      await audit(ctx, "outbox.edit", "outbox", a.draft_id);
      return { ok: true };
    },
  }),
  tool({
    name: "approve_email_drafts",
    description: "Approve drafts so they are SENT to the prospects from the rep's own Gmail/Outlook during the sending window. This emails real people: confirm with the user first unless they asked you to send.",
    schema: z.object({ draft_ids: z.array(z.string().uuid()).min(1).max(100) }),
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true, title: "Approve & send emails" },
    run: async (ctx, a) => {
      const res = await db
        .update(schema.outbox)
        .set({ status: "APPROVED", approvedBy: ctx.user.id, approvedVia: "CLAUDE", error: null })
        .where(and(inArray(schema.outbox.id, a.draft_ids), inArray(schema.outbox.status, ["DRAFT", "FAILED"])))
        .returning({ id: schema.outbox.id });
      await audit(ctx, "outbox.approve", "outbox", a.draft_ids.join(","), { count: res.length });
      return { approved: res.length, note: "They will be sent from the rep's mailbox within its sending window and daily cap." };
    },
  }),

  /* -------------------------------- Leads -------------------------------- */
  tool({
    name: "search_leads",
    description: "Search leads/deals in the sales pipeline.",
    schema: z.object({ query: z.string().optional(), stage: z.union([stageE, z.literal("OPEN")]).optional(), mine: z.boolean().default(false), limit: z.number().int().min(1).max(100).default(25) }),
    annotations: READ,
    run: (ctx, a) => LS.searchLeads({ q: a.query, stage: a.stage, ownerId: a.mine ? ctx.user.id : undefined, limit: a.limit }),
  }),
  tool({
    name: "get_lead",
    description: "Full lead: contact, company, stage, value, activity timeline and follow-ups.",
    schema: z.object({ lead_id: z.string().uuid() }),
    annotations: READ,
    run: async (_ctx, a) => {
      const l = await db.query.leads.findFirst({
        where: eq(schema.leads.id, a.lead_id),
        with: { company: true, owner: { columns: { name: true } }, activities: { orderBy: desc(schema.activities.createdAt), limit: 50 }, tasks: { orderBy: asc(schema.tasks.dueAt) } },
      });
      if (!l) throw new Error("Lead not found");
      return {
        id: l.id, name: fullName(l), title: l.title, email: l.email, phone: l.phone, company: l.company?.name, stage: stageLabel(l.stage),
        deal_value_usd: l.dealValue, region: l.region, service_line: l.serviceLine, source: l.source, hiring_for: l.hiringFor, owner: l.owner?.name,
        follow_ups: l.tasks.map((t) => ({ id: t.id, title: t.title, due: t.dueAt, done: Boolean(t.completedAt) })),
        activity: l.activities.map((x) => ({ at: x.createdAt, type: x.type, body: x.body })),
        url: link(`/leads/${l.id}`),
      };
    },
  }),
  tool({
    name: "create_lead",
    description: "Create a lead directly (e.g. from a referral, event or inbound message).",
    schema: z.object({
      first_name: z.string().min(1), last_name: z.string().optional(), email: z.string().email().optional(), title: z.string().optional(),
      company: z.string().optional(), region: regionE, service_line: serviceE, stage: stageE.default("NEW"),
      source: z.enum(schema.sourceEnum.enumValues).default("OTHER"), deal_value_usd: z.number().int().min(0).optional(),
      hiring_for: z.string().optional(), owner_email: z.string().email().optional(),
    }),
    annotations: WRITE,
    run: async (ctx, a) => {
      if (a.email && (await db.query.leads.findFirst({ where: eq(schema.leads.email, a.email.toLowerCase()) }))) throw new Error(`A lead with ${a.email} already exists`);
      let companyId: string | null = null;
      if (a.company) {
        const ex = await db.query.companies.findFirst({ where: eq(schema.companies.name, a.company) });
        companyId = ex?.id ?? (await db.insert(schema.companies).values({ name: a.company }).returning({ id: schema.companies.id }))[0].id;
      }
      const [l] = await db.insert(schema.leads).values({
        firstName: a.first_name, lastName: a.last_name, email: a.email?.toLowerCase(), title: a.title, companyId, region: a.region,
        serviceLine: a.service_line, stage: a.stage, source: a.source, dealValue: a.deal_value_usd, hiringFor: a.hiring_for,
        ownerId: (await userByEmail(a.owner_email)) ?? ctx.user.id,
      }).returning({ id: schema.leads.id });
      await LS.logLeadActivity(ctx, l.id, "SYSTEM", "Lead created");
      await audit(ctx, "lead.create", "lead", l.id);
      return { id: l.id, url: link(`/leads/${l.id}`) };
    },
  }),
  tool({
    name: "move_lead_stage",
    description: "Move a lead to another pipeline stage (NEW, ENGAGED, MEETING, PROPOSAL, WON, LOST).",
    schema: z.object({ lead_id: z.string().uuid(), stage: stageE, lost_reason: z.string().optional() }),
    annotations: WRITE,
    run: async (ctx, a) => {
      await LS.moveLeadStage(ctx, a.lead_id, a.stage, a.lost_reason);
      return { ok: true };
    },
  }),
  tool({
    name: "log_lead_activity",
    description: "Log a note, call, email or meeting on a lead's timeline.",
    schema: z.object({ lead_id: z.string().uuid(), type: z.enum(["NOTE", "CALL", "EMAIL", "MEETING"]), body: z.string().min(1) }),
    annotations: WRITE,
    run: async (ctx, a) => {
      await LS.logLeadActivity(ctx, a.lead_id, a.type, a.body);
      await audit(ctx, "lead.log_activity", "lead", a.lead_id, { type: a.type });
      return { ok: true };
    },
  }),
  tool({
    name: "add_follow_up",
    description: "Schedule a follow-up task on a lead.",
    schema: z.object({ lead_id: z.string().uuid(), title: z.string().min(1), due_at: z.string().describe("ISO 8601 date-time"), assignee_email: z.string().email().optional() }),
    annotations: WRITE,
    run: async (ctx, a) => {
      const due = new Date(a.due_at);
      if (Number.isNaN(due.getTime())) throw new Error("due_at must be an ISO date-time");
      const t = await LS.addLeadTask(ctx, a.lead_id, a.title, due, await userByEmail(a.assignee_email));
      return { task_id: t.id };
    },
  }),
  tool({
    name: "complete_follow_up",
    description: "Mark a lead follow-up task as done.",
    schema: z.object({ task_id: z.string().uuid() }),
    annotations: WRITE,
    run: async (ctx, a) => {
      await LS.completeLeadTask(ctx, a.task_id);
      return { ok: true };
    },
  }),

  /* ------------------------------- Reporting ------------------------------- */
  tool({
    name: "pipeline_summary",
    description: "Pipeline by stage with values, open and weighted pipeline, deals with no next step, overdue follow-ups.",
    schema: z.object({ mine: z.boolean().default(false) }),
    annotations: READ,
    run: (ctx, a) => LS.pipelineSummary(a.mine ? ctx.user.id : undefined),
  }),
  tool({
    name: "outreach_stats",
    description: "Inside-sales performance: touches in the last 7 days, reply rate, conversions, and results per ICP list.",
    schema: z.object({ mine: z.boolean().default(false) }),
    annotations: READ,
    run: (ctx, a) => IS.outreachStats(a.mine ? ctx.user.id : undefined),
  }),
];

export function toolList() {
  return TOOLS.map((t) => ({
    name: t.name,
    description: t.description,
    inputSchema: zodToJsonSchema(t.schema, { target: "jsonSchema7", $refStrategy: "none" }) as Record<string, unknown>,
    annotations: t.annotations,
  }));
}

export async function callTool(ctx: Ctx, name: string, args: unknown) {
  const t = TOOLS.find((x) => x.name === name);
  if (!t) throw new Error(`Unknown tool: ${name}`);
  const parsed = t.schema.safeParse(args ?? {});
  if (!parsed.success) throw new Error(`Invalid arguments: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
  const result = await t.run(ctx, parsed.data);
  if (!t.annotations.readOnlyHint) await audit(ctx, `claude.${name}`, undefined, undefined, { args: parsed.data });
  return result;
}
