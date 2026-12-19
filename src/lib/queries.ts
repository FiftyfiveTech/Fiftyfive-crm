import "server-only";
import { and, asc, count, desc, eq, ilike, isNull, lt, lte, or, sql, type SQL } from "drizzle-orm";
import { db, schema } from "@/db";
import type { Region, ServiceLine, Stage, LeadSource, Workspace } from "@/db/schema";

const { leads, companies, users, tasks, prospects } = schema;

/** Sidebar badges: the user's overdue follow-ups, and today's outreach work (steps due today + replies to handle). */
export async function myWorkCounts(userId: string, workspace: Workspace) {
  const end = new Date();
  end.setHours(23, 59, 59, 999);
  const [[{ overdue }], [{ due }], [{ replied }]] = await Promise.all([
    db.select({ overdue: count() }).from(tasks).innerJoin(leads, eq(tasks.leadId, leads.id)).where(and(eq(leads.workspace, workspace), isNull(tasks.completedAt), lt(tasks.dueAt, new Date()), eq(tasks.assigneeId, userId))),
    db.select({ due: count() }).from(prospects).where(and(eq(prospects.workspace, workspace), eq(prospects.status, "ACTIVE"), lte(prospects.nextDueAt, end), eq(prospects.ownerId, userId))),
    db.select({ replied: count() }).from(prospects).where(and(eq(prospects.workspace, workspace), eq(prospects.status, "REPLIED"), eq(prospects.ownerId, userId))),
  ]);
  const [{ marketing }] = await db.select({ marketing: count() }).from(prospects).where(and(eq(prospects.workspace, workspace), eq(prospects.status, "MARKETING")));
  return { overdue, today: due + replied, marketing };
}

export async function listUsers() {
  return db
    .select({ id: users.id, name: users.name, email: users.email, role: users.role, workspaces: users.workspaces, status: users.status })
    .from(users)
    .orderBy(asc(users.name));
}

export type LeadFilters = {
  workspace: Workspace;
  q?: string;
  stage?: Stage | "OPEN";
  region?: Region;
  service?: ServiceLine;
  source?: LeadSource;
  owner?: string; // user id, "me" handled by caller, "none" = unassigned
};

export function leadWhere(f: LeadFilters): SQL | undefined {
  const conds: SQL[] = [eq(leads.workspace, f.workspace)];
  if (f.q) {
    const like = `%${f.q}%`;
    conds.push(
      or(
        ilike(leads.firstName, like),
        ilike(leads.lastName, like),
        ilike(leads.email, like),
        ilike(leads.title, like),
        ilike(companies.name, like),
        ilike(leads.hiringFor, like)
      )!
    );
  }
  if (f.stage === "OPEN") conds.push(sql`${leads.stage} NOT IN ('WON','LOST')`);
  else if (f.stage) conds.push(eq(leads.stage, f.stage));
  if (f.region) conds.push(eq(leads.region, f.region));
  if (f.service) conds.push(eq(leads.serviceLine, f.service));
  if (f.source) conds.push(eq(leads.source, f.source));
  if (f.owner === "none") conds.push(isNull(leads.ownerId));
  else if (f.owner) conds.push(eq(leads.ownerId, f.owner));
  return conds.length ? and(...conds) : undefined;
}

const nextTaskSql = sql<Date | null>`(select min(${tasks.dueAt}) from ${tasks} where ${tasks.leadId} = "leads"."id" and ${tasks.completedAt} is null)`;

export async function listLeads(f: LeadFilters, page = 1, pageSize = 50) {
  const where = leadWhere(f);
  const rows = await db
    .select({
      id: leads.id,
      firstName: leads.firstName,
      lastName: leads.lastName,
      title: leads.title,
      email: leads.email,
      stage: leads.stage,
      region: leads.region,
      serviceLine: leads.serviceLine,
      source: leads.source,
      dealValue: leads.dealValue,
      updatedAt: leads.updatedAt,
      companyName: companies.name,
      ownerId: leads.ownerId,
      ownerName: users.name,
      nextTask: nextTaskSql,
    })
    .from(leads)
    .leftJoin(companies, eq(leads.companyId, companies.id))
    .leftJoin(users, eq(leads.ownerId, users.id))
    .where(where)
    .orderBy(desc(leads.updatedAt))
    .limit(pageSize)
    .offset((page - 1) * pageSize);
  const [{ total }] = await db
    .select({ total: sql<number>`count(*)::int` })
    .from(leads)
    .leftJoin(companies, eq(leads.companyId, companies.id))
    .where(where);
  return { rows, total };
}

export async function boardLeads(f: Omit<LeadFilters, "stage">) {
  return db
    .select({
      id: leads.id,
      firstName: leads.firstName,
      lastName: leads.lastName,
      title: leads.title,
      stage: leads.stage,
      region: leads.region,
      serviceLine: leads.serviceLine,
      dealValue: leads.dealValue,
      stageChangedAt: leads.stageChangedAt,
      companyName: companies.name,
      ownerName: users.name,
      nextTask: nextTaskSql,
    })
    .from(leads)
    .leftJoin(companies, eq(leads.companyId, companies.id))
    .leftJoin(users, eq(leads.ownerId, users.id))
    .where(leadWhere(f))
    .orderBy(desc(leads.dealValue), desc(leads.updatedAt))
    .limit(1000);
}

export async function getLead(id: string) {
  return db.query.leads.findFirst({
    where: eq(leads.id, id),
    with: {
      company: true,
      owner: { columns: { id: true, name: true } },
      activities: { orderBy: desc(schema.activities.createdAt), with: { user: { columns: { name: true } } } },
      tasks: { orderBy: asc(tasks.dueAt), with: { assignee: { columns: { name: true } } } },
    },
  });
}

export async function openTasks(workspace: Workspace, assigneeId?: string) {
  return db
    .select({
      id: tasks.id,
      title: tasks.title,
      dueAt: tasks.dueAt,
      leadId: leads.id,
      firstName: leads.firstName,
      lastName: leads.lastName,
      stage: leads.stage,
      companyName: companies.name,
      assigneeName: users.name,
    })
    .from(tasks)
    .innerJoin(leads, eq(tasks.leadId, leads.id))
    .leftJoin(companies, eq(leads.companyId, companies.id))
    .leftJoin(users, eq(tasks.assigneeId, users.id))
    .where(and(eq(leads.workspace, workspace), isNull(tasks.completedAt), assigneeId ? eq(tasks.assigneeId, assigneeId) : undefined))
    .orderBy(asc(tasks.dueAt))
    .limit(500);
}

/** Open leads with no open follow-up task — these are slipping through the cracks. */
export async function leadsWithoutNextStep(workspace: Workspace, ownerId?: string) {
  return db
    .select({
      id: leads.id,
      firstName: leads.firstName,
      lastName: leads.lastName,
      stage: leads.stage,
      companyName: companies.name,
      updatedAt: leads.updatedAt,
    })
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
    .orderBy(asc(leads.updatedAt))
    .limit(50);
}

export async function dashboardStats(f: { workspace: Workspace; region?: Region; service?: ServiceLine; owner?: string }) {
  const where = leadWhere(f);
  const byStage = await db
    .select({ stage: leads.stage, n: sql<number>`count(*)::int`, value: sql<number>`coalesce(sum(${leads.dealValue}),0)::int` })
    .from(leads)
    .where(where)
    .groupBy(leads.stage);
  const byRegion = await db
    .select({
      key: leads.region,
      n: sql<number>`count(*)::int`,
      open: sql<number>`coalesce(sum(${leads.dealValue}) filter (where ${leads.stage} not in ('WON','LOST')),0)::int`,
    })
    .from(leads)
    .where(where)
    .groupBy(leads.region);
  const byService = await db
    .select({
      key: leads.serviceLine,
      n: sql<number>`count(*)::int`,
      open: sql<number>`coalesce(sum(${leads.dealValue}) filter (where ${leads.stage} not in ('WON','LOST')),0)::int`,
    })
    .from(leads)
    .where(where)
    .groupBy(leads.serviceLine);
  const bySource = await db
    .select({
      key: leads.source,
      n: sql<number>`count(*)::int`,
      won: sql<number>`count(*) filter (where ${leads.stage} = 'WON')::int`,
    })
    .from(leads)
    .where(where)
    .groupBy(leads.source);
  const weekly = await db.execute<{ week: string; n: number }>(sql`
    select to_char(date_trunc('week', ${leads.createdAt}), 'YYYY-MM-DD') as week, count(*)::int as n
    from ${leads}
    where ${leads.createdAt} > now() - interval '12 weeks' ${where ? sql`and ${where}` : sql``}
    group by 1 order by 1`);
  const [won] = await db
    .select({
      n: sql<number>`count(*)::int`,
      value: sql<number>`coalesce(sum(${leads.dealValue}),0)::int`,
    })
    .from(leads)
    .where(and(where, eq(leads.stage, "WON"), sql`${leads.stageChangedAt} >= date_trunc('quarter', now())`));
  return { byStage, byRegion, byService, bySource, weekly: weekly.rows, wonThisQuarter: won };
}
