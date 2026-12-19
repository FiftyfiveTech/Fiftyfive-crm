import { and, desc, eq, ilike, isNull, or, sql, type SQL } from "drizzle-orm";
import { db, schema } from "@/db";
import type { ActivityType, Stage, Workspace } from "@/db/schema";
import { stageLabel, OPEN_STAGES, stageProbability } from "@/lib/constants";
import { audit, ServiceError, type Ctx } from "./context";

const { leads, activities, tasks, companies, users } = schema;

export async function logLeadActivity(ctx: Ctx, leadId: string, type: ActivityType, body: string) {
  await db.insert(activities).values({ leadId, userId: ctx.user.id, type, body: ctx.actor === "CLAUDE" ? `${body} (via Claude)` : body });
  if (type === "CALL" || type === "EMAIL" || type === "MEETING") {
    await db.update(leads).set({ lastContactedAt: new Date() }).where(eq(leads.id, leadId));
  }
}

export async function moveLeadStage(ctx: Ctx, leadId: string, stage: Stage, lostReason?: string) {
  const lead = await db.query.leads.findFirst({ where: eq(leads.id, leadId) });
  if (!lead) throw new ServiceError("Lead not found");
  if (lead.stage === stage) return lead;
  await db
    .update(leads)
    .set({ stage, stageChangedAt: new Date(), lostReason: stage === "LOST" ? lostReason || lead.lostReason : lead.lostReason })
    .where(eq(leads.id, leadId));
  await logLeadActivity(
    ctx,
    leadId,
    "STAGE_CHANGE",
    `${stageLabel(lead.stage)} → ${stageLabel(stage)}${stage === "LOST" && lostReason ? ` (${lostReason})` : ""}`
  );
  await audit(ctx, "lead.move_stage", "lead", leadId, { from: lead.stage, to: stage });
  return { ...lead, stage };
}

export async function addLeadTask(ctx: Ctx, leadId: string, title: string, dueAt: Date, assigneeId?: string) {
  const [t] = await db.insert(tasks).values({ leadId, title, dueAt, assigneeId: assigneeId ?? ctx.user.id }).returning();
  await audit(ctx, "lead.add_task", "lead", leadId, { title, dueAt });
  return t;
}

export async function completeLeadTask(ctx: Ctx, taskId: string) {
  const task = await db.query.tasks.findFirst({ where: eq(tasks.id, taskId) });
  if (!task) throw new ServiceError("Task not found");
  if (task.completedAt) return task;
  await db.update(tasks).set({ completedAt: new Date() }).where(eq(tasks.id, taskId));
  await logLeadActivity(ctx, task.leadId, "TASK_DONE", `Completed: ${task.title}`);
  return task;
}

export async function searchLeads(opts: { workspace: Workspace; q?: string; stage?: Stage | "OPEN"; ownerId?: string; limit?: number }) {
  const conds: (SQL | undefined)[] = [eq(leads.workspace, opts.workspace)];
  if (opts.q) {
    const like = `%${opts.q}%`;
    conds.push(or(ilike(leads.firstName, like), ilike(leads.lastName, like), ilike(leads.email, like), ilike(companies.name, like)));
  }
  if (opts.stage === "OPEN") conds.push(sql`${leads.stage} NOT IN ('WON','LOST')`);
  else if (opts.stage) conds.push(eq(leads.stage, opts.stage));
  if (opts.ownerId) conds.push(eq(leads.ownerId, opts.ownerId));
  return db
    .select({
      id: leads.id,
      name: sql<string>`concat_ws(' ', ${leads.firstName}, ${leads.lastName})`,
      title: leads.title,
      email: leads.email,
      company: companies.name,
      stage: leads.stage,
      region: leads.region,
      serviceLine: leads.serviceLine,
      dealValue: leads.dealValue,
      owner: users.name,
      nextFollowUp: sql<Date | null>`(select min(${tasks.dueAt}) from ${tasks} where ${tasks.leadId} = "leads"."id" and ${tasks.completedAt} is null)`,
    })
    .from(leads)
    .leftJoin(companies, eq(leads.companyId, companies.id))
    .leftJoin(users, eq(leads.ownerId, users.id))
    .where(conds.length ? and(...conds) : undefined)
    .orderBy(desc(leads.updatedAt))
    .limit(Math.min(opts.limit ?? 25, 100));
}

export async function pipelineSummary(workspace: Workspace, ownerId?: string) {
  const rows = await db
    .select({ stage: leads.stage, n: sql<number>`count(*)::int`, value: sql<number>`coalesce(sum(${leads.dealValue}),0)::int` })
    .from(leads)
    .where(and(eq(leads.workspace, workspace), ownerId ? eq(leads.ownerId, ownerId) : undefined))
    .groupBy(leads.stage);
  const open = rows.filter((r) => OPEN_STAGES.includes(r.stage));
  const stuck = await db
    .select({ id: leads.id, name: sql<string>`concat_ws(' ', ${leads.firstName}, ${leads.lastName})`, company: companies.name, stage: leads.stage })
    .from(leads)
    .leftJoin(companies, eq(leads.companyId, companies.id))
    .where(
      and(
        eq(leads.workspace, workspace),
        sql`${leads.stage} NOT IN ('WON','LOST','NEW')`,
        sql`not exists (select 1 from ${tasks} where ${tasks.leadId} = "leads"."id" and ${tasks.completedAt} is null)`,
        ownerId ? eq(leads.ownerId, ownerId) : undefined
      )
    )
    .limit(25);
  const overdue = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(tasks)
    .innerJoin(leads, eq(tasks.leadId, leads.id))
    .where(and(eq(leads.workspace, workspace), isNull(tasks.completedAt), sql`${tasks.dueAt} < now()`, ownerId ? eq(tasks.assigneeId, ownerId) : undefined));
  return {
    byStage: rows.map((r) => ({ stage: stageLabel(r.stage), deals: r.n, value: r.value })),
    openPipeline: open.reduce((a, r) => a + r.value, 0),
    weightedPipeline: Math.round(open.reduce((a, r) => a + r.value * stageProbability(r.stage), 0)),
    openDeals: open.reduce((a, r) => a + r.n, 0),
    dealsWithNoNextStep: stuck,
    overdueFollowUps: overdue[0]?.n ?? 0,
  };
}
