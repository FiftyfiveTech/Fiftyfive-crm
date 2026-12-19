import { and, asc, desc, eq, ilike, inArray, lte, or, sql } from "drizzle-orm";
import { db, schema } from "@/db";
import type { HiringSignal, IcpCriteria, Prospect, ProspectStatus, Region, SequenceStep, ServiceLine, Stage } from "@/db/schema";
import {
  ApolloError,
  enrichPerson,
  fetchJobPostings,
  matchHiringSignal,
  searchPeople,
  type ApolloProspect,
} from "@/lib/apollo";
import { regionLabel, type ReplyOutcome } from "@/lib/constants";
import { render, type TemplateVars } from "@/lib/templates";
import { audit, ServiceError, type Ctx } from "./context";
import { logLeadActivity } from "./leads";

const { icpLists, prospects, touches, sequences, sequenceSteps, companies, leads, outbox, users, activities, tasks } = schema;
const DAY = 86_400_000;

/* ------------------------------- Sequences ------------------------------- */

export const DEFAULT_STEPS: Omit<SequenceStep, "id" | "sequenceId">[] = [
  {
    position: 0, dayOffset: 0, channel: "EMAIL", name: "Intro email", replyInThread: false,
    subject: "{{first_name}}, re: {{company}}'s {{hiring_role|engineering}} opening",
    body:
      "Hi {{first_name}},\n\nSaw {{company}} is hiring for {{hiring_role|engineers}}{{open_roles_text}}. FiftyFive builds dedicated engineering teams from India for companies like {{client_examples}}, usually productive within 2 weeks at a fraction of local hiring cost.\n\nWorth a 15-minute call this week?\n\n{{signature}}",
  },
  {
    position: 1, dayOffset: 0, channel: "LINKEDIN", name: "Connection request", replyInThread: false, subject: null,
    body: "Hi {{first_name}}, I work with engineering leaders in {{region}} on scaling teams for {{hiring_role|engineering}} roles. Would be glad to connect.",
  },
  {
    position: 2, dayOffset: 3, channel: "EMAIL", name: "Follow-up 1", replyInThread: true, subject: null,
    body: "Hi {{first_name}},\n\nQuick follow-up. We can share 3 pre-vetted {{hiring_role|engineer}} profiles within 48 hours, no commitment. Want me to send them over?\n\n{{sender_first_name}}",
  },
  {
    position: 3, dayOffset: 5, channel: "LINKEDIN", name: "LinkedIn message", replyInThread: false, subject: null,
    body: "Thanks for connecting, {{first_name}}. If {{company}} is still hiring for {{hiring_role|engineering}}, happy to share how we helped similar teams ship faster. Open to a short chat?",
  },
  {
    position: 4, dayOffset: 8, channel: "EMAIL", name: "Follow-up 2 (case study)", replyInThread: true, subject: null,
    body: "Hi {{first_name}},\n\nSharing how a team similar to {{company}} added 6 engineers in 3 weeks with us, without growing local headcount. Happy to walk you through it in 15 minutes.\n\n{{sender_first_name}}",
  },
  {
    position: 5, dayOffset: 13, channel: "EMAIL", name: "Break-up email", replyInThread: true, subject: null,
    body: "Hi {{first_name}},\n\nI haven't heard back, so I'll assume the timing isn't right. If hiring for {{hiring_role|engineers}} picks up, just reply here and I'll send profiles the same day.\n\n{{sender_first_name}}",
  },
];

export async function getDefaultSequence() {
  let seq = await db.query.sequences.findFirst({ where: eq(sequences.isDefault, true) });
  if (!seq) {
    [seq] = await db.insert(sequences).values({ name: "Standard outreach (6 steps, 14 days)", isDefault: true }).returning();
    await db.insert(sequenceSteps).values(DEFAULT_STEPS.map((s) => ({ ...s, sequenceId: seq!.id })));
  }
  return seq;
}

const stepCache = new Map<string, { at: number; steps: SequenceStep[] }>();
export async function stepsFor(sequenceId: string | null): Promise<SequenceStep[]> {
  const id = sequenceId ?? (await getDefaultSequence()).id;
  const hit = stepCache.get(id);
  if (hit && Date.now() - hit.at < 30_000) return hit.steps;
  const steps = await db.select().from(sequenceSteps).where(eq(sequenceSteps.sequenceId, id)).orderBy(asc(sequenceSteps.position));
  stepCache.set(id, { at: Date.now(), steps });
  return steps;
}
export const clearStepCache = () => stepCache.clear();

async function stepsForProspect(p: Pick<Prospect, "icpListId">) {
  const list = await db.query.icpLists.findFirst({ where: eq(icpLists.id, p.icpListId), columns: { sequenceId: true } });
  return stepsFor(list?.sequenceId ?? null);
}

/* ------------------------------- Templates ------------------------------- */

const CLIENTS: Record<Region, string> = {
  MIDDLE_EAST: "DP World, TAQA and Dubai Technologies",
  USA: "King, Ericsson and Gelato",
  NORDICS: "King, Ericsson and NIBE",
  EUROPE: "Ericsson, Gelato and Plugsurfing",
  INDIA: "DP World, Ericsson and King",
  OTHER: "DP World, Ericsson and King",
};

export async function templateVarsFor(prospectId: string): Promise<TemplateVars> {
  const p = await db.query.prospects.findFirst({
    where: eq(prospects.id, prospectId),
    with: { company: true, icpList: true, owner: true },
  });
  if (!p) throw new ServiceError("Prospect not found");
  const sig = p.hiringSignal;
  const sender = p.owner?.name ?? "";
  return {
    first_name: p.firstName,
    last_name: p.lastName,
    company: p.company?.name ?? "your team",
    title: p.title,
    hiring_role: sig?.role,
    open_roles: sig?.openJobs,
    open_roles_text: sig?.openJobs && sig.openJobs > 1 ? ` (${sig.openJobs} open engineering roles right now)` : "",
    region: regionLabel(p.icpList.region).split(" (")[0],
    client_examples: CLIENTS[p.icpList.region],
    sender_name: sender,
    sender_first_name: sender.split(" ")[0],
    signature: p.owner?.signature || sender,
  };
}

export async function renderStep(prospectId: string, step: SequenceStep, firstSubject?: string | null) {
  const vars = await templateVarsFor(prospectId);
  const body = render(step.body, vars);
  let subject = step.subject ? render(step.subject, vars) : null;
  if (!subject && step.channel === "EMAIL") subject = firstSubject ? `Re: ${firstSubject.replace(/^re:\s*/i, "")}` : `Following up, ${vars.first_name}`;
  return { subject, body };
}

/* ------------------------------- ICP lists ------------------------------- */

export type IcpInput = {
  name: string;
  region: Region;
  serviceLine: ServiceLine;
  ownerId?: string;
  dailyLimit?: number;
  revealEmails?: boolean;
  autoRefill?: boolean;
  criteria: IcpCriteria;
};

export async function createIcpList(ctx: Ctx, input: IcpInput) {
  if (!input.name.trim()) throw new ServiceError("List name is required");
  const seq = await getDefaultSequence();
  const [row] = await db
    .insert(icpLists)
    .values({
      name: input.name.trim(),
      region: input.region,
      serviceLine: input.serviceLine,
      ownerId: input.ownerId ?? ctx.user.id,
      dailyLimit: Math.max(1, Math.min(input.dailyLimit ?? 25, 200)),
      revealEmails: input.revealEmails ?? true,
      autoRefill: input.autoRefill ?? true,
      sequenceId: seq.id,
      criteria: input.criteria,
    })
    .returning();
  await audit(ctx, "icp.create", "icp_list", row.id, { name: row.name, criteria: row.criteria });
  return row;
}

export async function updateIcpList(ctx: Ctx, id: string, patch: Partial<Pick<IcpInput, "name" | "dailyLimit" | "autoRefill" | "revealEmails" | "criteria">> & { active?: boolean }) {
  await db.update(icpLists).set(patch).where(eq(icpLists.id, id));
  await audit(ctx, "icp.update", "icp_list", id, patch);
}

export function apolloFilters(c: IcpCriteria) {
  return {
    titles: c.titles,
    locations: c.locations,
    employeeRanges: c.employeeRanges,
    keywords: [c.keywords, ...(c.industries ?? [])].filter(Boolean).join(" ") || undefined,
    hiringRoles: c.hiringRoles,
    jobLocations: c.jobLocations,
    minOpenJobs: c.minOpenJobs,
    postedWithinDays: c.postedWithinDays,
    // ICP lists only take people Apollo has a verified email for (see qualifies()).
    verifiedEmailOnly: true,
  };
}

/** Search Apollo with the ICP criteria and flag people already in the CRM. No credits used. */
export async function previewIcpSearch(criteria: IcpCriteria, page = 1) {
  const res = await searchPeople({ ...apolloFilters(criteria), page, perPage: 25 });
  const ids = res.prospects.map((p) => p.apolloId);
  const existing = ids.length
    ? await db.select({ id: prospects.apolloPersonId }).from(prospects).where(inArray(prospects.apolloPersonId, ids))
    : [];
  const set = new Set(existing.map((e) => e.id));
  return { ...res, prospects: res.prospects.map((p) => ({ ...p, alreadyInCrm: set.has(p.apolloId) })) };
}

function cleanDomain(d?: string | null) {
  return d ? d.toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, "") || null : null;
}

async function upsertCompany(p: ApolloProspect["company"], fallbackCountry: string | null) {
  const domain = cleanDomain(p.domain);
  if (!p.name && !domain) return null;
  const existing =
    (domain && (await db.query.companies.findFirst({ where: eq(companies.domain, domain) }))) ||
    (p.name && (await db.query.companies.findFirst({ where: ilike(companies.name, p.name) }))) ||
    null;
  if (existing) return existing.id;
  const [row] = await db
    .insert(companies)
    .values({
      name: p.name || domain!,
      domain,
      industry: p.industry,
      employeeCount: p.employeeCount,
      linkedinUrl: p.linkedinUrl,
      apolloOrgId: p.apolloOrgId,
      country: p.country ?? fallbackCountry,
    })
    .returning({ id: companies.id });
  return row.id;
}

export type ImportResult = {
  imported: number;
  /** Already in the CRM as a prospect or lead */
  skipped: number;
  /** Left out: no email, or the email isn't verified by Apollo */
  notVerified: number;
  /** Left out: no LinkedIn profile */
  noLinkedin: number;
  emailsRevealed: number;
  errors: string[];
};

export const emptyImportResult = (): ImportResult => ({ imported: 0, skipped: 0, notVerified: 0, noLinkedin: 0, emailsRevealed: 0, errors: [] });

/** A personal LinkedIn profile URL (linkedin.com/in/…), not a company page or search link. */
export function hasLinkedinProfile(url: string | null | undefined) {
  return Boolean(url && /^(https?:\/\/)?([a-z]{2,3}\.)?linkedin\.com\/in\/[^/?#\s]+/i.test(url.trim()));
}

/** ICP rule: only people with an Apollo-verified email and a LinkedIn profile go into a list. */
export function qualifies(p: Pick<ApolloProspect, "email" | "emailStatus" | "linkedinUrl">): "ok" | "notVerified" | "noLinkedin" {
  if (!p.email || (p.emailStatus ?? "").toLowerCase() !== "verified") return "notVerified";
  if (!hasLinkedinProfile(p.linkedinUrl)) return "noLinkedin";
  return "ok";
}

/** Adds Apollo people to an ICP list and starts them on step 1 today. */
export async function importToList(ctx: Ctx, listId: string, people: ApolloProspect[], opts: { limit?: number } = {}): Promise<ImportResult> {
  const list = await db.query.icpLists.findFirst({ where: eq(icpLists.id, listId) });
  if (!list) throw new ServiceError("ICP list not found");
  const steps = await stepsFor(list.sequenceId);
  const res = emptyImportResult();
  const signalCache = new Map<string, HiringSignal | null>();
  const limit = opts.limit ?? Infinity;

  for (const person of people) {
    if (res.imported >= limit) break;
    try {
      // De-duplicate against prospects and leads
      const dupProspect = await db.query.prospects.findFirst({
        where: or(eq(prospects.apolloPersonId, person.apolloId), person.email ? eq(prospects.email, person.email.toLowerCase()) : sql`false`),
        columns: { id: true },
      });
      const dupLead = person.email
        ? await db.query.leads.findFirst({ where: eq(leads.email, person.email.toLowerCase()), columns: { id: true } })
        : undefined;
      if (dupProspect || dupLead) {
        res.skipped++;
        continue;
      }

      // Reveal the email (Apollo credits): needed to check that it is verified.
      // Always on, because ICP lists only take people with a verified email.
      let p = person;
      if (!p.email && person.kind === "person") {
        try {
          const enriched = await enrichPerson(person.apolloId);
          if (enriched.email) res.emailsRevealed++;
          p = {
            ...person,
            ...enriched,
            linkedinUrl: enriched.linkedinUrl ?? person.linkedinUrl,
            kind: "person",
            apolloId: person.apolloId,
            company: { ...person.company, ...enriched.company },
          };
          if (p.email && (await db.query.leads.findFirst({ where: eq(leads.email, p.email.toLowerCase()), columns: { id: true } }))) {
            res.skipped++;
            continue;
          }
        } catch (e) {
          res.errors.push(`Email reveal failed for ${person.firstName}: ${(e as Error).message}`);
          continue;
        }
      }

      // Only people with a verified email and a LinkedIn profile
      const q = qualifies(p);
      if (q !== "ok") {
        res[q]++;
        continue;
      }
      if (await db.query.prospects.findFirst({ where: eq(prospects.email, p.email!.toLowerCase()), columns: { id: true } })) {
        res.skipped++;
        continue;
      }

      let signal: HiringSignal | null = null;
      const orgId = p.company.apolloOrgId;
      if (orgId && list.criteria.hiringRoles?.length) {
        if (!signalCache.has(orgId)) {
          try {
            signalCache.set(orgId, matchHiringSignal(await fetchJobPostings(orgId), list.criteria.hiringRoles));
          } catch {
            signalCache.set(orgId, null);
          }
        }
        signal = signalCache.get(orgId) ?? null;
      }
      if (!signal && list.criteria.hiringRoles?.length) signal = { role: list.criteria.hiringRoles[0] };

      const companyId = await upsertCompany(p.company, p.country);
      const now = new Date();
      await db.insert(prospects).values({
        icpListId: list.id,
        ownerId: list.ownerId,
        firstName: p.firstName,
        lastName: p.lastName && !p.lastName.includes("*") ? p.lastName : p.lastName,
        title: p.title,
        email: p.email?.toLowerCase() ?? null,
        phone: p.phone,
        linkedinUrl: p.linkedinUrl,
        city: p.city,
        country: p.country,
        companyId,
        apolloPersonId: person.apolloId,
        hiringSignal: signal,
        startedAt: now,
        nextDueAt: new Date(now.getTime() + (steps[0]?.dayOffset ?? 0) * DAY),
      });
      res.imported++;
    } catch (e) {
      res.errors.push(`${person.firstName} ${person.lastName ?? ""}: ${(e as Error).message}`);
    }
  }
  await audit(ctx, "icp.import", "icp_list", listId, res);
  return res;
}

/** Pulls the next batch of matches from Apollo into the list (daily refill). */
export async function refillList(ctx: Ctx, listId: string, count?: number): Promise<ImportResult> {
  const list = await db.query.icpLists.findFirst({ where: eq(icpLists.id, listId) });
  if (!list) throw new ServiceError("ICP list not found");
  const want = count ?? list.dailyLimit;
  const total = emptyImportResult();
  let page = list.nextApolloPage;
  // Up to 10 pages of 25: some people are left out (no verified email or no LinkedIn), so look a bit further.
  for (let i = 0; i < 10 && total.imported < want; i++) {
    let res;
    try {
      res = await searchPeople({ ...apolloFilters(list.criteria), page, perPage: 25 });
    } catch (e) {
      total.errors.push(e instanceof ApolloError ? e.message : String(e));
      break;
    }
    if (!res.prospects.length) {
      page = 1; // wrap around: new postings appear at the top over time
      break;
    }
    const r = await importToList(ctx, listId, res.prospects, { limit: want - total.imported });
    total.imported += r.imported;
    total.skipped += r.skipped;
    total.notVerified += r.notVerified;
    total.noLinkedin += r.noLinkedin;
    total.emailsRevealed += r.emailsRevealed;
    total.errors.push(...r.errors);
    page = page >= res.totalPages ? 1 : page + 1;
  }
  await db.update(icpLists).set({ nextApolloPage: page, lastRefillAt: new Date() }).where(eq(icpLists.id, listId));
  return total;
}

export async function icpListStats(listId?: string) {
  const rows = await db
    .select({
      listId: prospects.icpListId,
      total: sql<number>`count(*)::int`,
      contacted: sql<number>`count(*) filter (where exists (select 1 from ${touches} t where t.prospect_id = ${prospects.id} and t.kind in ('SENT','DONE')))::int`,
      replied: sql<number>`count(*) filter (where ${prospects.status} in ('REPLIED','CONVERTED','NOT_INTERESTED','SNOOZED','UNSUBSCRIBED'))::int`,
      converted: sql<number>`count(*) filter (where ${prospects.status} = 'CONVERTED')::int`,
      active: sql<number>`count(*) filter (where ${prospects.status} = 'ACTIVE')::int`,
      bounced: sql<number>`count(*) filter (where ${prospects.status} = 'BOUNCED')::int`,
    })
    .from(prospects)
    .where(listId ? eq(prospects.icpListId, listId) : undefined)
    .groupBy(prospects.icpListId);
  return rows;
}

/* --------------------------- Sequence progression -------------------------- */

/** Records the current step as done/sent/skipped and schedules the next one. */
export async function advanceProspect(
  ctx: Ctx,
  prospectId: string,
  kind: "SENT" | "DONE" | "SKIPPED",
  extra: { subject?: string | null; body?: string | null; providerMessageId?: string | null; note?: string } = {}
) {
  const p = await db.query.prospects.findFirst({ where: eq(prospects.id, prospectId) });
  if (!p) throw new ServiceError("Prospect not found");
  if (p.status !== "ACTIVE") throw new ServiceError(`Prospect is ${p.status.toLowerCase()}, not in sequence`);
  const steps = await stepsForProspect(p);
  const step = steps[p.currentStep];
  if (!step) throw new ServiceError("No step to complete");

  await db.insert(touches).values({
    prospectId,
    userId: ctx.user.id,
    actor: ctx.actor,
    stepPosition: step.position,
    channel: step.channel,
    kind,
    subject: extra.subject ?? null,
    body: extra.note ?? extra.body ?? null,
    providerMessageId: extra.providerMessageId ?? null,
  });

  const nextIdx = p.currentStep + 1;
  const next = steps[nextIdx];
  const now = Date.now();
  if (!next) {
    await db.update(prospects).set({ currentStep: nextIdx, status: "FINISHED", nextDueAt: null, replySummary: "Sequence finished with no reply" }).where(eq(prospects.id, prospectId));
  } else {
    const due = Math.max(p.startedAt.getTime() + next.dayOffset * DAY, next.dayOffset === step.dayOffset ? now : now + 60_000);
    await db.update(prospects).set({ currentStep: nextIdx, nextDueAt: new Date(due) }).where(eq(prospects.id, prospectId));
  }
  // A manually completed email step cancels the pending draft for it
  if (kind !== "SENT" || !extra.providerMessageId) {
    await db.update(outbox).set({ status: "CANCELLED" }).where(and(eq(outbox.prospectId, prospectId), eq(outbox.stepPosition, step.position), inArray(outbox.status, ["DRAFT", "APPROVED"])));
  }
  if (ctx.actor !== "SYSTEM") await audit(ctx, `prospect.step_${kind.toLowerCase()}`, "prospect", prospectId, { step: step.name });
}

export const markStepDone = (ctx: Ctx, prospectId: string, note?: string) => advanceProspect(ctx, prospectId, "DONE", { note });
export const skipStep = (ctx: Ctx, prospectId: string) => advanceProspect(ctx, prospectId, "SKIPPED");

/** Detected automatically from the mailbox, or flagged by a rep: stops the sequence until triaged. */
export async function flagReplied(ctx: Ctx, prospectId: string, snippet: string, providerMessageId?: string) {
  await db.update(prospects).set({ status: "REPLIED", nextDueAt: null, replySummary: snippet.slice(0, 500) }).where(eq(prospects.id, prospectId));
  await db.insert(touches).values({ prospectId, actor: ctx.actor, userId: ctx.user.id, kind: "REPLY", channel: "EMAIL", body: snippet, providerMessageId });
  await db.update(outbox).set({ status: "CANCELLED" }).where(and(eq(outbox.prospectId, prospectId), inArray(outbox.status, ["DRAFT", "APPROVED"])));
}

export async function markBounced(ctx: Ctx, prospectId: string, detail: string) {
  await db.update(prospects).set({ status: "BOUNCED", nextDueAt: null, replySummary: "Email bounced" }).where(eq(prospects.id, prospectId));
  await db.insert(touches).values({ prospectId, actor: ctx.actor, userId: ctx.user.id, kind: "BOUNCE", channel: "EMAIL", body: detail.slice(0, 500) });
  await db.update(outbox).set({ status: "CANCELLED" }).where(and(eq(outbox.prospectId, prospectId), inArray(outbox.status, ["DRAFT", "APPROVED"])));
}

export type ReplyInput = { outcome: ReplyOutcome; note?: string; channel?: "EMAIL" | "LINKEDIN" | "CALL"; dealValue?: number | null };

/** Rep (or Claude) decides what a reply means. Interested / meeting → converts into a lead. */
export async function recordReply(ctx: Ctx, prospectId: string, input: ReplyInput) {
  const p = await db.query.prospects.findFirst({ where: eq(prospects.id, prospectId), with: { icpList: true, company: true } });
  if (!p) throw new ServiceError("Prospect not found");
  if (p.status === "CONVERTED") throw new ServiceError("Already converted to a lead");
  const note = input.note?.trim() ?? "";
  if (p.status !== "REPLIED") {
    await db.insert(touches).values({ prospectId, actor: ctx.actor, userId: ctx.user.id, kind: "REPLY", channel: input.channel ?? "EMAIL", body: note || "Replied" });
  }
  await db.update(outbox).set({ status: "CANCELLED" }).where(and(eq(outbox.prospectId, prospectId), inArray(outbox.status, ["DRAFT", "APPROVED"])));

  let leadId: string | null = null;
  if (input.outcome === "INTERESTED" || input.outcome === "MEETING") {
    leadId = await convertToLead(ctx, p, input.outcome === "MEETING" ? "MEETING" : "ENGAGED", note, input.dealValue ?? null);
  } else {
    const status: ProspectStatus =
      input.outcome === "NOT_NOW" ? "SNOOZED" : input.outcome === "UNSUBSCRIBE" ? "UNSUBSCRIBED" : "NOT_INTERESTED";
    const label = { NOT_NOW: "Not now", NOT_INTERESTED: "Not interested", WRONG_PERSON: "Wrong person", UNSUBSCRIBE: "Unsubscribed" }[input.outcome];
    await db
      .update(prospects)
      .set({
        status,
        nextDueAt: null,
        snoozeUntil: status === "SNOOZED" ? new Date(Date.now() + 60 * DAY) : null,
        replySummary: `${label}${note ? `: ${note}` : ""}`,
      })
      .where(eq(prospects.id, prospectId));
  }
  await audit(ctx, "prospect.reply", "prospect", prospectId, { outcome: input.outcome, note, leadId });
  return { leadId };
}

async function convertToLead(
  ctx: Ctx,
  p: Prospect & { icpList: typeof icpLists.$inferSelect; company: typeof companies.$inferSelect | null },
  stage: Stage,
  note: string,
  dealValue: number | null
) {
  const [lead] = await db
    .insert(leads)
    .values({
      firstName: p.firstName,
      lastName: p.lastName,
      title: p.title,
      email: p.email,
      phone: p.phone,
      linkedinUrl: p.linkedinUrl,
      companyId: p.companyId,
      region: p.icpList.region,
      serviceLine: p.icpList.serviceLine,
      stage,
      source: "ICP_OUTREACH",
      dealValue,
      hiringFor: p.hiringSignal?.role ?? p.icpList.criteria.hiringRoles?.join(", ") ?? null,
      ownerId: p.ownerId ?? ctx.user.id,
      apolloPersonId: p.apolloPersonId,
      icpListId: p.icpListId,
      lastContactedAt: p.lastSentAt,
    })
    .returning({ id: leads.id });

  // Carry the outreach history onto the lead's timeline
  const history = await db.select().from(touches).where(eq(touches.prospectId, p.id)).orderBy(asc(touches.createdAt));
  const steps = await stepsForProspect(p);
  const rows = [
    { leadId: lead.id, userId: p.ownerId, type: "SYSTEM" as const, body: `Prospect from ICP list "${p.icpList.name}"${p.hiringSignal ? ` · hiring signal: ${p.hiringSignal.role}` : ""}`, createdAt: p.createdAt },
    ...history
      .filter((t) => t.kind !== "SKIPPED")
      .map((t) => ({
        leadId: lead.id,
        userId: t.userId,
        type: (t.kind === "REPLY" ? "EMAIL" : t.channel === "CALL" ? "CALL" : t.channel === "EMAIL" ? "EMAIL" : "NOTE") as "EMAIL" | "CALL" | "NOTE",
        body:
          t.kind === "REPLY"
            ? `Prospect replied: ${t.body ?? ""}`
            : `${steps.find((s) => s.position === t.stepPosition)?.name ?? "Outreach"} ${t.kind === "SENT" ? "sent" : "done"}${t.subject ? ` — "${t.subject}"` : ""}${t.actor === "CLAUDE" ? " (via Claude)" : ""}`,
        createdAt: t.createdAt,
      })),
    { leadId: lead.id, userId: ctx.user.id, type: "STAGE_CHANGE" as const, body: `Converted from prospect → ${stage === "MEETING" ? "Meeting" : "Engaged"}${note ? ` · ${note}` : ""}`, createdAt: new Date() },
  ];
  await db.insert(activities).values(rows);
  await db.insert(tasks).values({
    leadId: lead.id,
    assigneeId: p.ownerId ?? ctx.user.id,
    title: stage === "MEETING" ? "Prepare for discovery call" : "Book discovery call",
    dueAt: new Date(Date.now() + DAY),
  });
  await db.update(prospects).set({ status: "CONVERTED", leadId: lead.id, nextDueAt: null, replySummary: note || "Interested" }).where(eq(prospects.id, p.id));
  if (ctx.actor === "CLAUDE") await logLeadActivity(ctx, lead.id, "NOTE", "Converted by Claude on behalf of " + ctx.user.name);
  return lead.id;
}

/** "Not now" prospects come back into the sequence after their snooze. */
export async function reactivateSnoozed() {
  const due = await db.select({ id: prospects.id, currentStep: prospects.currentStep, icpListId: prospects.icpListId }).from(prospects).where(and(eq(prospects.status, "SNOOZED"), lte(prospects.snoozeUntil, new Date())));
  for (const p of due) {
    const steps = await stepsForProspect(p);
    const step = Math.min(p.currentStep, steps.length - 1);
    await db.update(prospects).set({ status: "ACTIVE", currentStep: step, nextDueAt: new Date(), snoozeUntil: null }).where(eq(prospects.id, p.id));
  }
  return due.length;
}

/* -------------------------------- Queries -------------------------------- */

export async function todayQueue(ownerId?: string) {
  const end = new Date();
  end.setHours(23, 59, 59, 999);
  const rows = await db.query.prospects.findMany({
    where: and(eq(prospects.status, "ACTIVE"), lte(prospects.nextDueAt, end), ownerId ? eq(prospects.ownerId, ownerId) : undefined),
    with: { company: true, icpList: { columns: { id: true, name: true, sequenceId: true } }, owner: { columns: { id: true, name: true } } },
    orderBy: asc(prospects.nextDueAt),
    limit: 300,
  });
  const ids = rows.map((r) => r.id);
  const drafts = ids.length
    ? await db.select().from(outbox).where(and(inArray(outbox.prospectId, ids), inArray(outbox.status, ["DRAFT", "APPROVED", "SENDING", "FAILED"])))
    : [];
  const items = [];
  for (const p of rows) {
    const steps = await stepsFor(p.icpList.sequenceId);
    const step = steps[p.currentStep];
    if (!step) continue;
    items.push({
      prospect: p,
      step,
      totalSteps: steps.length,
      draft: drafts.find((d) => d.prospectId === p.id && d.stepPosition === step.position) ?? null,
    });
  }
  return items;
}

export async function repliesToTriage(ownerId?: string) {
  return db.query.prospects.findMany({
    where: and(eq(prospects.status, "REPLIED"), ownerId ? eq(prospects.ownerId, ownerId) : undefined),
    with: { company: true, icpList: { columns: { name: true } } },
    orderBy: desc(prospects.updatedAt),
  });
}

export async function touchesToday(ownerId?: string) {
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  const [r] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(touches)
    .innerJoin(prospects, eq(touches.prospectId, prospects.id))
    .where(and(inArray(touches.kind, ["SENT", "DONE"]), sql`${touches.createdAt} >= ${start}`, ownerId ? eq(prospects.ownerId, ownerId) : undefined));
  return r?.n ?? 0;
}

export async function getProspect(id: string) {
  const p = await db.query.prospects.findFirst({
    where: eq(prospects.id, id),
    with: { company: true, icpList: true, owner: { columns: { id: true, name: true } }, touches: { orderBy: desc(touches.createdAt) } },
  });
  if (!p) return null;
  const steps = await stepsFor(p.icpList.sequenceId);
  return { ...p, steps };
}

export async function listProspects(opts: { listId?: string; status?: ProspectStatus; q?: string; ownerId?: string; limit?: number; offset?: number }) {
  const conds = [];
  if (opts.listId) conds.push(eq(prospects.icpListId, opts.listId));
  if (opts.status) conds.push(eq(prospects.status, opts.status));
  if (opts.ownerId) conds.push(eq(prospects.ownerId, opts.ownerId));
  if (opts.q) {
    const like = `%${opts.q}%`;
    conds.push(or(ilike(prospects.firstName, like), ilike(prospects.lastName, like), ilike(prospects.email, like), ilike(companies.name, like), ilike(prospects.title, like)));
  }
  const where = conds.length ? and(...conds) : undefined;
  const rows = await db
    .select({
      id: prospects.id,
      firstName: prospects.firstName,
      lastName: prospects.lastName,
      title: prospects.title,
      email: prospects.email,
      city: prospects.city,
      status: prospects.status,
      currentStep: prospects.currentStep,
      nextDueAt: prospects.nextDueAt,
      hiringSignal: prospects.hiringSignal,
      replySummary: prospects.replySummary,
      leadId: prospects.leadId,
      company: companies.name,
      listId: icpLists.id,
      listName: icpLists.name,
      owner: users.name,
    })
    .from(prospects)
    .leftJoin(companies, eq(prospects.companyId, companies.id))
    .innerJoin(icpLists, eq(prospects.icpListId, icpLists.id))
    .leftJoin(users, eq(prospects.ownerId, users.id))
    .where(where)
    .orderBy(desc(prospects.updatedAt))
    .limit(Math.min(opts.limit ?? 50, 200))
    .offset(opts.offset ?? 0);
  const [{ total }] = await db
    .select({ total: sql<number>`count(*)::int` })
    .from(prospects)
    .leftJoin(companies, eq(prospects.companyId, companies.id))
    .where(where);
  return { rows, total };
}

export async function outreachStats(ownerId?: string) {
  const weekAgo = new Date(Date.now() - 7 * DAY);
  const [t] = await db
    .select({
      emails: sql<number>`count(*) filter (where ${touches.channel} = 'EMAIL' and ${touches.kind} in ('SENT','DONE'))::int`,
      linkedin: sql<number>`count(*) filter (where ${touches.channel} = 'LINKEDIN' and ${touches.kind} = 'DONE')::int`,
      replies: sql<number>`count(*) filter (where ${touches.kind} = 'REPLY')::int`,
    })
    .from(touches)
    .innerJoin(prospects, eq(touches.prospectId, prospects.id))
    .where(and(sql`${touches.createdAt} >= ${weekAgo}`, ownerId ? eq(prospects.ownerId, ownerId) : undefined));
  const lists = await db.query.icpLists.findMany({ columns: { id: true, name: true } });
  const stats = await icpListStats();
  const byList = lists.map((l) => {
    const s = stats.find((x) => x.listId === l.id) ?? { total: 0, contacted: 0, replied: 0, converted: 0, active: 0, bounced: 0 };
    return { list: l.name, id: l.id, ...s, replyRate: s.contacted ? Math.round((s.replied / s.contacted) * 100) : 0 };
  });
  const totals = byList.reduce(
    (a, s) => ({ total: a.total + s.total, contacted: a.contacted + s.contacted, replied: a.replied + s.replied, converted: a.converted + s.converted }),
    { total: 0, contacted: 0, replied: 0, converted: 0 }
  );
  return { lastSevenDays: t, totals, replyRate: totals.contacted ? Math.round((totals.replied / totals.contacted) * 100) : 0, byList };
}

export async function updateStep(ctx: Ctx, stepId: string, patch: { name?: string; dayOffset?: number; subject?: string | null; body?: string }) {
  await db.update(sequenceSteps).set(patch).where(eq(sequenceSteps.id, stepId));
  clearStepCache();
  await audit(ctx, "sequence.update_step", "sequence_step", stepId, patch);
}


/* ------------------------------- Mailboxes ------------------------------- */

/**
 * Deletes a disconnected mailbox, as if it was never connected. Its unsent drafts and any
 * inbound-lead source watching it are deleted with it (FK cascade). Emails already sent stay
 * in each prospect's history (touches), which does not reference the mailbox.
 */
export async function removeMailbox(ctx: Ctx, id: string) {
  const mb = await db.query.mailboxes.findFirst({ where: eq(schema.mailboxes.id, id) });
  if (!mb || (mb.userId !== ctx.user.id && ctx.user.role !== "ADMIN")) throw new ServiceError("Not your mailbox");
  if (mb.status !== "DISCONNECTED") throw new ServiceError("Disconnect the mailbox before removing it");
  await db.delete(schema.mailboxes).where(eq(schema.mailboxes.id, id));
  await audit(ctx, "mailbox.remove", "mailbox", id, { email: mb.email, provider: mb.provider });
}
