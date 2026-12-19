import { and, asc, desc, eq, ilike, inArray, lte, or, sql, type SQL } from "drizzle-orm";
import { db, schema } from "@/db";
import type { HiringSignal, IcpCriteria, Prospect, ProspectStatus, Region, SequenceStep, ServiceLine, Stage, Workspace } from "@/db/schema";
import {
  ApolloError,
  enrichPerson,
  fetchJobPostings,
  matchHiringSignal,
  searchPeople,
  type ApolloProspect,
} from "@/lib/apollo";
import { MARKETING_WAIT_DAYS, regionLabel, WORKSPACE_INFO, type ReplyOutcome } from "@/lib/constants";
import { render, type TemplateVars } from "@/lib/templates";
import { audit, ServiceError, type Ctx } from "./context";
import { logLeadActivity } from "./leads";

const { icpLists, prospects, touches, sequences, sequenceSteps, companies, leads, outbox, users, activities, tasks } = schema;
const DAY = 86_400_000;

/* ------------------------------- Sequences ------------------------------- */

type StepSeed = Omit<SequenceStep, "id" | "sequenceId">;
const step = (position: number, dayOffset: number, name: string, subject: string | null, body: string, linkedinName: string, linkedinBody: string): StepSeed => ({
  position, dayOffset, channel: "EMAIL", name, subject, body, replyInThread: position > 0, linkedinName, linkedinBody,
});

/**
 * Each step pairs an email with a LinkedIn action. A prospect moves to the next step only when both parts
 * are done and the step's day has come; no reply 5 days after the closing step → Marketing list.
 */
export const DEFAULT_STEPS: Record<Workspace, StepSeed[]> = {
  SOFTWARE: [
    step(0, 0, "Intro", "{{first_name}}, re: {{company}}'s {{hiring_role|engineering}} opening",
      "Hi {{first_name}},\n\nSaw {{company}} is hiring for {{hiring_role|engineers}}{{open_roles_text}}. FiftyFive builds dedicated engineering teams from India for companies like {{client_examples}}, usually productive within 2 weeks at a fraction of local hiring cost.\n\nWorth a 15-minute call this week?\n\n{{signature}}",
      "Connection request",
      "Hi {{first_name}}, I work with engineering leaders in {{region}} on scaling teams for {{hiring_role|engineering}} roles. Would be glad to connect."),
    step(1, 4, "Follow-up 1", null,
      "Hi {{first_name}},\n\nQuick follow-up. We can share 3 pre-vetted {{hiring_role|engineer}} profiles within 48 hours, no commitment. Want me to send them over?\n\n{{sender_first_name}}",
      "Follow-up message",
      "Thanks for connecting, {{first_name}}. If {{company}} is still hiring for {{hiring_role|engineering}}, happy to share how we helped similar teams ship faster. Open to a short chat?"),
    step(2, 9, "Follow-up 2", null,
      "Hi {{first_name}},\n\nSharing how a team similar to {{company}} added 6 engineers in 3 weeks with us, without growing local headcount. Happy to walk you through it in 15 minutes.\n\n{{sender_first_name}}",
      "Follow-up message 2",
      "Hi {{first_name}}, a quick example: a team like {{company}}'s added 6 engineers in 3 weeks with us. Happy to send the details if useful."),
    step(3, 14, "Closing", null,
      "Hi {{first_name}},\n\nI haven't heard back, so I'll assume the timing isn't right. If hiring for {{hiring_role|engineers}} picks up, just reply here and I'll send profiles the same day.\n\n{{sender_first_name}}",
      "Closing message",
      "Hi {{first_name}}, I'll leave it here for now. If {{hiring_role|engineering}} hiring picks up at {{company}}, message me and I'll share profiles the same day."),
  ],
  GAMING: [
    step(0, 0, "Intro", "{{first_name}}, extra hands for {{company}}'s next game?",
      "Hi {{first_name}},\n\nSaw {{company}} is hiring a {{hiring_role|game developer}}. FiftyFive Game Studio builds casual, mobile, PC and WebGL games for other studios: dedicated Unity/Unreal developers on contract, or a fixed-price MVP in 1–3 months. Developers, game artists, animators and music are all in-house, and we see games through to launch.\n\nOur founder Amit worked at King on Candy Crush before starting the studio.\n\nOpen to a 15-minute call to see if we could help on your next title?\n\n{{sender_name}}\nFiftyFive Game Studio · fiftyfivegamestudio.com",
      "Connection request",
      "Hi {{first_name}}, I'm with FiftyFive Game Studio. We co-develop casual and mobile games for studios like {{company}}. Would be great to connect."),
    step(1, 4, "Follow-up 1", null,
      "Hi {{first_name}},\n\nQuick follow-up. If the {{hiring_role|developer}} role is about shipping faster, we can share a few games we've built for other studios and 2–3 developer profiles this week. No commitment.\n\nWant me to send them?\n\n{{sender_first_name}}",
      "Follow-up message",
      "Thanks for connecting, {{first_name}}! If {{company}} needs extra {{hiring_role|developer}} capacity or art support on a title, happy to share games we've shipped for other studios."),
    step(2, 9, "Follow-up 2", null,
      "Hi {{first_name}},\n\nOne more idea: if you have a prototype or a new casual title in mind, we can build it as a fixed-price MVP in 1–3 months, art and animation included, so your core team stays on the main game.\n\nWorth a short chat?\n\n{{sender_first_name}}",
      "Follow-up message 2",
      "Hi {{first_name}}, if a new prototype or casual title is on the roadmap, we build fixed-price game MVPs in 1–3 months, art included. Happy to share examples."),
    step(3, 14, "Closing", null,
      "Hi {{first_name}},\n\nI'll leave it here for now. If {{company}} needs extra developers, artists or a quick MVP later, just reply and we'll put a team together fast.\n\n{{sender_first_name}}",
      "Closing message",
      "Hi {{first_name}}, I'll leave it here. If you ever need extra hands on a game at {{company}}, I'm a message away."),
  ],
};

export async function getDefaultSequence(workspace: Workspace = "SOFTWARE") {
  let seq = await db.query.sequences.findFirst({ where: and(eq(sequences.isDefault, true), eq(sequences.workspace, workspace)) });
  if (!seq) {
    [seq] = await db
      .insert(sequences)
      .values({ workspace, name: `${WORKSPACE_INFO[workspace].name}: 4 steps, email + LinkedIn`, isDefault: true })
      .returning();
    await db.insert(sequenceSteps).values(DEFAULT_STEPS[workspace].map((s) => ({ ...s, sequenceId: seq!.id })));
  }
  return seq;
}

const stepCache = new Map<string, { at: number; steps: SequenceStep[] }>();
export async function stepsFor(sequenceId: string | null, workspace: Workspace = "SOFTWARE"): Promise<SequenceStep[]> {
  const id = sequenceId ?? (await getDefaultSequence(workspace)).id;
  const hit = stepCache.get(id);
  if (hit && Date.now() - hit.at < 30_000) return hit.steps;
  const steps = await db.select().from(sequenceSteps).where(eq(sequenceSteps.sequenceId, id)).orderBy(asc(sequenceSteps.position));
  stepCache.set(id, { at: Date.now(), steps });
  return steps;
}
export const clearStepCache = () => stepCache.clear();

export async function stepsForProspect(p: Pick<Prospect, "icpListId">) {
  const list = await db.query.icpLists.findFirst({ where: eq(icpLists.id, p.icpListId), columns: { sequenceId: true, workspace: true } });
  return stepsFor(list?.sequenceId ?? null, list?.workspace ?? "SOFTWARE");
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

/** The LinkedIn message for a step (connection note or follow-up), ready to copy. */
export async function renderLinkedin(prospectId: string, step: SequenceStep) {
  if (!step.linkedinBody) return null;
  return render(step.linkedinBody, await templateVarsFor(prospectId));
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
  const seq = await getDefaultSequence(ctx.workspace);
  const [row] = await db
    .insert(icpLists)
    .values({
      workspace: ctx.workspace,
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
        workspace: list.workspace,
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

export async function icpListStats(listId?: string, workspace?: Workspace) {
  const rows = await db
    .select({
      listId: prospects.icpListId,
      total: sql<number>`count(*)::int`,
      contacted: sql<number>`count(*) filter (where exists (select 1 from ${touches} t where t.prospect_id = "prospects"."id" and t.kind in ('SENT','DONE')))::int`,
      replied: sql<number>`count(*) filter (where ${prospects.status} in ('REPLIED','CONVERTED','NOT_INTERESTED','SNOOZED','UNSUBSCRIBED'))::int`,
      converted: sql<number>`count(*) filter (where ${prospects.status} = 'CONVERTED')::int`,
      active: sql<number>`count(*) filter (where ${prospects.status} = 'ACTIVE')::int`,
      marketing: sql<number>`count(*) filter (where ${prospects.status} = 'MARKETING')::int`,
      bounced: sql<number>`count(*) filter (where ${prospects.status} = 'BOUNCED')::int`,
    })
    .from(prospects)
    .where(and(listId ? eq(prospects.icpListId, listId) : undefined, workspace ? eq(prospects.workspace, workspace) : undefined))
    .groupBy(prospects.icpListId);
  return rows;
}

/* --------------------------- Sequence progression -------------------------- */

export type StepPart = "EMAIL" | "LINKEDIN";

/** Due time for a step: its day in the sequence, but never before the previous step was finished. */
export function dueFor(startedAt: Date, step: Pick<SequenceStep, "dayOffset">, stepDoneAt: Date | null, now = Date.now()) {
  return new Date(Math.max(startedAt.getTime() + step.dayOffset * DAY, stepDoneAt ? stepDoneAt.getTime() : 0, now - 1));
}

/**
 * Marks one part of the prospect's current step as done: the email (sent or logged by hand) or the LinkedIn
 * action. When both parts are done (or the step has no LinkedIn part) the prospect moves to the next step,
 * which becomes due on its day. After the last step the prospect waits MARKETING_WAIT_DAYS for a reply.
 * Returns what happened, for messages in the UI.
 */
export async function completePart(
  ctx: Ctx,
  prospectId: string,
  part: StepPart,
  kind: "SENT" | "DONE",
  extra: { subject?: string | null; body?: string | null; providerMessageId?: string | null; note?: string; /** The step this is for (0-based); refused if the prospect has moved on */ step?: number } = {}
): Promise<{ stepDone: boolean; nextStep: number | null; nextDueAt: Date | null; finished: boolean }> {
  // Lock the prospect row: the email (worker / Send now) and the LinkedIn part (rep) can finish at the same
  // moment, and both must see each other's part so the step moves on exactly once.
  const { result, stepName } = await db.transaction(async (tx) => {
    await tx.execute(sql`select 1 from ${prospects} where ${prospects.id} = ${prospectId} for update`);
    const p = await tx.query.prospects.findFirst({ where: eq(prospects.id, prospectId) });
    if (!p) throw new ServiceError("Prospect not found");
    if (p.status !== "ACTIVE") throw new ServiceError(`Prospect is ${p.status.toLowerCase().replace("_", " ")}, not in sequence`);
    const steps = await stepsForProspect(p);
    const step = steps[p.currentStep];
    if (!step) throw new ServiceError("No step to complete");
    if (extra.step !== undefined && extra.step !== p.currentStep) throw new ServiceError(`Step ${extra.step + 1} is already done`);
    if (part === "LINKEDIN" && !step.linkedinBody) throw new ServiceError("This step has no LinkedIn part");
    if ((part === "EMAIL" && p.emailDoneAt) || (part === "LINKEDIN" && p.linkedinDoneAt)) {
      throw new ServiceError(`The ${part === "EMAIL" ? "email" : "LinkedIn"} part of this step is already done`);
    }

    const now = new Date();
    await tx.insert(touches).values({
      prospectId,
      userId: ctx.user.id,
      actor: ctx.actor,
      stepPosition: step.position,
      channel: part,
      kind,
      subject: extra.subject ?? null,
      body: extra.note ?? extra.body ?? null,
      providerMessageId: extra.providerMessageId ?? null,
    });

    const emailDone = part === "EMAIL" ? now : p.emailDoneAt;
    const linkedinDone = part === "LINKEDIN" ? now : p.linkedinDoneAt;
    const stepDone = Boolean(emailDone && (linkedinDone || !step.linkedinBody));
    let result: { stepDone: boolean; nextStep: number | null; nextDueAt: Date | null; finished: boolean };

    if (!stepDone) {
      await tx.update(prospects).set(part === "EMAIL" ? { emailDoneAt: now } : { linkedinDoneAt: now }).where(eq(prospects.id, prospectId));
      result = { stepDone: false, nextStep: p.currentStep, nextDueAt: p.nextDueAt, finished: false };
    } else {
      const nextIdx = p.currentStep + 1;
      const next = steps[nextIdx];
      if (!next) {
        // All steps done: wait for a reply, then the Marketing list.
        await tx
          .update(prospects)
          .set({ currentStep: nextIdx, emailDoneAt: null, linkedinDoneAt: null, stepDoneAt: now, finishedAt: now, status: "FINISHED", nextDueAt: null, replySummary: "All steps done, waiting for a reply" })
          .where(eq(prospects.id, prospectId));
        result = { stepDone: true, nextStep: null, nextDueAt: null, finished: true };
      } else {
        const due = dueFor(p.startedAt, next, now, now.getTime() + 60_000);
        await tx
          .update(prospects)
          .set({ currentStep: nextIdx, emailDoneAt: null, linkedinDoneAt: null, stepDoneAt: now, nextDueAt: due })
          .where(eq(prospects.id, prospectId));
        result = { stepDone: true, nextStep: nextIdx, nextDueAt: due, finished: false };
      }
    }
    // An email logged by hand cancels the pending draft for it
    if (part === "EMAIL" && !extra.providerMessageId) {
      await tx.update(outbox).set({ status: "CANCELLED", scheduledFor: null }).where(and(eq(outbox.prospectId, prospectId), eq(outbox.stepPosition, step.position), inArray(outbox.status, ["DRAFT", "APPROVED"])));
    }
    return { result, stepName: step.name };
  });
  if (ctx.actor !== "SYSTEM") await audit(ctx, `prospect.${part === "EMAIL" ? "email" : "linkedin"}_${kind.toLowerCase()}`, "prospect", prospectId, { step: stepName, stepDone: result.stepDone });
  return result;
}

/** Marks a step part done by hand (LinkedIn after connecting, or an email sent outside the CRM). */
export const markPartDone = (ctx: Ctx, prospectId: string, part: StepPart, note?: string, step?: number) => completePart(ctx, prospectId, part, "DONE", { note, step });

/** Worker: prospects who finished all steps with no reply move to the Marketing list after MARKETING_WAIT_DAYS. */
export async function moveFinishedToMarketing(now = new Date()) {
  const cutoff = new Date(now.getTime() - MARKETING_WAIT_DAYS * DAY);
  const rows = await db
    .update(prospects)
    .set({ status: "MARKETING", replySummary: "No reply after the closing step" })
    .where(and(eq(prospects.status, "FINISHED"), lte(prospects.finishedAt, cutoff)))
    .returning({ id: prospects.id });
  if (rows.length) {
    await db.insert(touches).values(rows.map((r) => ({ prospectId: r.id, actor: "SYSTEM" as const, kind: "SYSTEM" as const, body: "Moved to the Marketing list (no reply)" })));
  }
  return rows.length;
}

/** Puts a prospect from the Marketing list back into step 1 today, as a fresh email thread. */
export async function restartOutreach(ctx: Ctx, prospectId: string) {
  const p = await db.query.prospects.findFirst({ where: eq(prospects.id, prospectId) });
  if (!p) throw new ServiceError("Prospect not found");
  if (p.workspace !== ctx.workspace) throw new ServiceError("Prospect not found");
  if (ctx.user.role !== "ADMIN" && p.ownerId && p.ownerId !== ctx.user.id) throw new ServiceError("Only the owner or an admin can restart outreach");
  if (p.status !== "MARKETING") throw new ServiceError("Only people in the Marketing list can be restarted");
  await db.delete(outbox).where(eq(outbox.prospectId, prospectId));
  const now = new Date();
  await db
    .update(prospects)
    .set({ status: "ACTIVE", currentStep: 0, emailDoneAt: null, linkedinDoneAt: null, stepDoneAt: null, finishedAt: null, startedAt: now, nextDueAt: now, threadId: null, lastMessageId: null, replySummary: null })
    .where(eq(prospects.id, prospectId));
  await db.insert(touches).values({ prospectId, userId: ctx.user.id, actor: ctx.actor, kind: "SYSTEM", body: "Outreach restarted from the Marketing list" });
  await audit(ctx, "prospect.restart", "prospect", prospectId);
}

/** Deletes prospects (with their history and drafts). Owners can delete their own; admins any. */
export async function deleteProspects(ctx: Ctx, ids: string[]) {
  if (!ids.length) return 0;
  const rows = await db.query.prospects.findMany({ where: and(inArray(prospects.id, ids.slice(0, 1000)), eq(prospects.workspace, ctx.workspace)), columns: { id: true, ownerId: true, firstName: true, lastName: true, email: true } });
  const allowed = rows.filter((r) => ctx.user.role === "ADMIN" || r.ownerId === ctx.user.id);
  if (allowed.length < rows.length) throw new ServiceError("You can only delete your own prospects. Ask an admin for the others.");
  if (!allowed.length) return 0;
  await db.delete(prospects).where(inArray(prospects.id, allowed.map((r) => r.id)));
  await audit(ctx, "prospect.delete", "prospect", allowed.length === 1 ? allowed[0].id : undefined, { count: allowed.length, people: allowed.map((r) => [r.firstName, r.lastName].filter(Boolean).join(" ") + (r.email ? ` <${r.email}>` : "")).slice(0, 50) });
  return allowed.length;
}

/* ------------------------------ Manual upload ------------------------------ */

export type UploadRow = { firstName?: string; lastName?: string; title?: string; company?: string; email?: string; linkedinUrl?: string; city?: string; country?: string; phone?: string };
export type UploadCheck = UploadRow & { ok: boolean; reason?: string };

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

/** Checks CSV rows for an ICP list: each needs a name, company, valid email and LinkedIn profile, and must be new to the CRM. */
export async function checkProspectUpload(rows: UploadRow[]): Promise<UploadCheck[]> {
  const emails = rows.map((r) => (r.email ?? "").trim().toLowerCase()).filter(Boolean);
  const known = new Set<string>();
  if (emails.length) {
    (await db.select({ e: prospects.email }).from(prospects).where(inArray(prospects.email, emails))).forEach((r) => r.e && known.add(r.e));
    (await db.select({ e: leads.email }).from(leads).where(inArray(leads.email, emails))).forEach((r) => r.e && known.add(r.e.toLowerCase()));
  }
  const seen = new Set<string>();
  return rows.map((r) => {
    const email = (r.email ?? "").trim().toLowerCase();
    const reason = !r.firstName?.trim() || !r.company?.trim()
      ? "Missing name or company"
      : !EMAIL_RE.test(email)
        ? "No valid email"
        : !hasLinkedinProfile(r.linkedinUrl)
          ? "No LinkedIn profile"
          : known.has(email) || seen.has(email)
            ? "Already in the CRM"
            : undefined;
    if (!reason) seen.add(email);
    return { ...r, email, ok: !reason, reason };
  });
}

/** Adds uploaded people to an ICP list; they start at step 1 today. */
export async function uploadProspects(ctx: Ctx, listId: string, rows: UploadRow[]) {
  const list = await db.query.icpLists.findFirst({ where: eq(icpLists.id, listId) });
  if (!list) throw new ServiceError("ICP list not found");
  if (list.workspace !== ctx.workspace) throw new ServiceError("That list is in the other workspace");
  const checked = await checkProspectUpload(rows.slice(0, 2000));
  const ok = checked.filter((r) => r.ok);
  const now = new Date();
  for (const r of ok) {
    const companyId = await upsertCompany({ name: r.company!.trim(), domain: r.email!.split("@")[1] ?? null, industry: null, employeeCount: null, linkedinUrl: null, apolloOrgId: null, country: r.country ?? null }, r.country ?? null);
    const li = r.linkedinUrl!.trim();
    const [row] = await db
      .insert(prospects)
      .values({
        icpListId: list.id,
        workspace: list.workspace,
        ownerId: list.ownerId ?? ctx.user.id,
        firstName: r.firstName!.trim(),
        lastName: r.lastName?.trim() || null,
        title: r.title?.trim() || null,
        email: r.email!,
        phone: r.phone?.trim() || null,
        linkedinUrl: /^https?:\/\//i.test(li) ? li : `https://${li.replace(/^\/+/, "")}`,
        city: r.city?.trim() || null,
        country: r.country?.trim() || null,
        companyId,
        startedAt: now,
        nextDueAt: now,
      })
      .returning({ id: prospects.id });
    await db.insert(touches).values({ prospectId: row.id, userId: ctx.user.id, actor: ctx.actor, kind: "SYSTEM", body: "Added by CSV upload" });
  }
  await audit(ctx, "prospect.upload", "icp_list", listId, { added: ok.length, leftOut: checked.length - ok.length });
  return { added: ok.length, leftOut: checked.filter((r) => !r.ok).map((r) => ({ name: [r.firstName, r.lastName].filter(Boolean).join(" "), company: r.company, reason: r.reason })) };
}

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
      workspace: p.workspace,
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
        type: (t.kind === "REPLY" ? "EMAIL" : t.kind === "SYSTEM" ? "SYSTEM" : t.channel === "CALL" ? "CALL" : t.channel === "EMAIL" ? "EMAIL" : "NOTE") as "EMAIL" | "CALL" | "NOTE" | "SYSTEM",
        body:
          t.kind === "REPLY"
            ? `Prospect replied: ${t.body ?? ""}`
            : t.kind === "SYSTEM"
              ? t.body ?? "Outreach"
              : `${steps.find((s) => s.position === t.stepPosition)?.name ?? "Outreach"} ${t.channel === "LINKEDIN" ? "LinkedIn" : "email"} ${t.kind === "SENT" ? "sent" : "done"}${t.subject ? ` — "${t.subject}"` : ""}${t.actor === "CLAUDE" ? " (via Claude)" : ""}`,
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
    await db.update(prospects).set({ status: "ACTIVE", currentStep: Math.max(0, step), emailDoneAt: null, linkedinDoneAt: null, finishedAt: null, nextDueAt: new Date(), snoozeUntil: null }).where(eq(prospects.id, p.id));
  }
  return due.length;
}

/* -------------------------------- Queries -------------------------------- */

/** Prospects whose current step is due today (or overdue), in this workspace. Only actions to take today. */
export async function todayQueue(workspace: Workspace, ownerId?: string) {
  const end = new Date();
  end.setHours(23, 59, 59, 999);
  const rows = await db.query.prospects.findMany({
    where: and(eq(prospects.workspace, workspace), eq(prospects.status, "ACTIVE"), lte(prospects.nextDueAt, end), ownerId ? eq(prospects.ownerId, ownerId) : undefined),
    with: { company: true, icpList: { columns: { id: true, name: true, sequenceId: true, workspace: true } }, owner: { columns: { id: true, name: true } } },
    orderBy: asc(prospects.nextDueAt),
    limit: 400,
  });
  const ids = rows.map((r) => r.id);
  const drafts = ids.length
    ? await db.select().from(outbox).where(and(inArray(outbox.prospectId, ids), inArray(outbox.status, ["DRAFT", "APPROVED", "SENDING", "FAILED"])))
    : [];
  const items = [];
  for (const p of rows) {
    const steps = await stepsFor(p.icpList.sequenceId, p.icpList.workspace);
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

/** Counts per step for the queue tabs: due today, and how many are in each step overall. */
export async function stepCounts(workspace: Workspace, ownerId?: string) {
  const end = new Date();
  end.setHours(23, 59, 59, 999);
  const startOfDay = new Date();
  startOfDay.setHours(0, 0, 0, 0);
  const own = ownerId ? sql`and ${prospects.ownerId} = ${ownerId}` : sql``;
  const res = await db.execute<{ step: number; due: number; total: number }>(sql`
    select ${prospects.currentStep} as step,
      count(*) filter (where ${prospects.nextDueAt} <= ${end})::int as due,
      count(*)::int as total
    from ${prospects}
    where ${prospects.workspace} = ${workspace} and ${prospects.status} = 'ACTIVE' ${own}
    group by 1`);
  const [m] = (
    await db.execute<{ marketing: number; added_today: number; waiting: number }>(sql`
    select count(*) filter (where ${prospects.status} = 'MARKETING')::int as marketing,
      count(*) filter (where ${prospects.status} = 'MARKETING' and ${prospects.updatedAt} >= ${startOfDay})::int as added_today,
      count(*) filter (where ${prospects.status} = 'FINISHED')::int as waiting
    from ${prospects} where ${prospects.workspace} = ${workspace} ${own}`)
  ).rows;
  return { steps: res.rows, marketing: m?.marketing ?? 0, addedToday: m?.added_today ?? 0, waiting: m?.waiting ?? 0 };
}

export async function repliesToTriage(workspace: Workspace, ownerId?: string) {
  return db.query.prospects.findMany({
    where: and(eq(prospects.workspace, workspace), eq(prospects.status, "REPLIED"), ownerId ? eq(prospects.ownerId, ownerId) : undefined),
    with: { company: true, icpList: { columns: { name: true } } },
    orderBy: desc(prospects.updatedAt),
  });
}

export async function touchesToday(workspace: Workspace, ownerId?: string) {
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  const [r] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(touches)
    .innerJoin(prospects, eq(touches.prospectId, prospects.id))
    .where(and(eq(prospects.workspace, workspace), inArray(touches.kind, ["SENT", "DONE"]), sql`${touches.createdAt} >= ${start}`, ownerId ? eq(prospects.ownerId, ownerId) : undefined));
  return r?.n ?? 0;
}

export async function getProspect(id: string) {
  const p = await db.query.prospects.findFirst({
    where: eq(prospects.id, id),
    with: { company: true, icpList: true, owner: { columns: { id: true, name: true } }, touches: { orderBy: desc(touches.createdAt) } },
  });
  if (!p) return null;
  const steps = await stepsFor(p.icpList.sequenceId, p.icpList.workspace);
  return { ...p, steps };
}

export async function listProspects(opts: { workspace: Workspace; listId?: string; status?: ProspectStatus; q?: string; ownerId?: string; limit?: number; offset?: number }) {
  const conds: (SQL | undefined)[] = [eq(prospects.workspace, opts.workspace)];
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
      emailDoneAt: prospects.emailDoneAt,
      linkedinDoneAt: prospects.linkedinDoneAt,
      linkedinUrl: prospects.linkedinUrl,
      updatedAt: prospects.updatedAt,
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

export async function outreachStats(workspace: Workspace, ownerId?: string) {
  const weekAgo = new Date(Date.now() - 7 * DAY);
  const [t] = await db
    .select({
      emails: sql<number>`count(*) filter (where ${touches.channel} = 'EMAIL' and ${touches.kind} in ('SENT','DONE'))::int`,
      linkedin: sql<number>`count(*) filter (where ${touches.channel} = 'LINKEDIN' and ${touches.kind} = 'DONE')::int`,
      replies: sql<number>`count(*) filter (where ${touches.kind} = 'REPLY')::int`,
    })
    .from(touches)
    .innerJoin(prospects, eq(touches.prospectId, prospects.id))
    .where(and(eq(prospects.workspace, workspace), sql`${touches.createdAt} >= ${weekAgo}`, ownerId ? eq(prospects.ownerId, ownerId) : undefined));
  const lists = await db.query.icpLists.findMany({ where: eq(icpLists.workspace, workspace), columns: { id: true, name: true } });
  const stats = await icpListStats(undefined, workspace);
  const byList = lists.map((l) => {
    const s = stats.find((x) => x.listId === l.id) ?? { total: 0, contacted: 0, replied: 0, converted: 0, active: 0, marketing: 0, bounced: 0 };
    return { list: l.name, id: l.id, ...s, replyRate: s.contacted ? Math.round((s.replied / s.contacted) * 100) : 0 };
  });
  const totals = byList.reduce(
    (a, s) => ({ total: a.total + s.total, contacted: a.contacted + s.contacted, replied: a.replied + s.replied, converted: a.converted + s.converted }),
    { total: 0, contacted: 0, replied: 0, converted: 0 }
  );
  return { lastSevenDays: t, totals, replyRate: totals.contacted ? Math.round((totals.replied / totals.contacted) * 100) : 0, byList };
}

export async function updateStep(ctx: Ctx, stepId: string, patch: { name?: string; dayOffset?: number; subject?: string | null; body?: string; linkedinBody?: string | null }) {
  const st = await db.query.sequenceSteps.findFirst({ where: eq(sequenceSteps.id, stepId), with: { sequence: { columns: { workspace: true } } } });
  if (!st || st.sequence.workspace !== ctx.workspace) throw new ServiceError("Step not found in this workspace.");
  if (patch.name !== undefined && !patch.name.trim()) throw new ServiceError("Give the step a name.");
  if (patch.dayOffset !== undefined && (!Number.isInteger(patch.dayOffset) || patch.dayOffset < 0 || patch.dayOffset > 90)) throw new ServiceError("Day must be between 0 and 90.");
  if (patch.body !== undefined && (!patch.body.trim() || patch.body.length > 5000)) throw new ServiceError("The email can't be empty (max 5,000 characters).");
  if (patch.linkedinBody && patch.linkedinBody.length > (st.position === 0 ? 300 : 1900)) throw new ServiceError(st.position === 0 ? "LinkedIn connection notes are limited to 300 characters." : "LinkedIn message is too long.");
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
