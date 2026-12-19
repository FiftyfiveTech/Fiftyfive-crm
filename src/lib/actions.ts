"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { and, eq, ilike, inArray, isNotNull, sql } from "drizzle-orm";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { db, schema } from "@/db";
import { requireAdmin, requireUser } from "@/lib/auth";
import { inferRegion, stageLabel } from "@/lib/constants";
import {
  enrichPerson,
  searchContacts,
  searchPeople,
  ApolloError,
  type ApolloProspect,
  type ApolloSearchResult,
} from "@/lib/apollo";
import type { Stage } from "@/db/schema";

const { leads, companies, activities, tasks, users } = schema;

const blank = (v: unknown) => (typeof v === "string" && v.trim() === "" ? undefined : v);
const optStr = z.preprocess(blank, z.string().trim().optional());

const leadSchema = z.object({
  firstName: z.string().trim().min(1, "First name is required"),
  lastName: optStr,
  title: optStr,
  email: z.preprocess(blank, z.string().trim().toLowerCase().email().optional()),
  phone: optStr,
  linkedinUrl: optStr,
  companyName: optStr,
  companyDomain: optStr,
  companyCountry: optStr,
  region: z.enum(schema.regionEnum.enumValues),
  serviceLine: z.enum(schema.serviceLineEnum.enumValues),
  stage: z.enum(schema.stageEnum.enumValues).default("NEW"),
  source: z.enum(schema.sourceEnum.enumValues),
  dealValue: z.preprocess(blank, z.coerce.number().int().min(0).optional()),
  hiringFor: optStr,
  ownerId: z.preprocess(blank, z.string().uuid().optional()),
});

function cleanDomain(d?: string | null) {
  if (!d) return null;
  return d.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, "") || null;
}

/** Find a company by domain (preferred) or exact name, creating it if missing. */
async function upsertCompany(input: {
  name?: string | null;
  domain?: string | null;
  country?: string | null;
  city?: string | null;
  industry?: string | null;
  employeeCount?: number | null;
  linkedinUrl?: string | null;
  apolloOrgId?: string | null;
}): Promise<string | null> {
  const name = input.name?.trim();
  const domain = cleanDomain(input.domain);
  if (!name && !domain) return null;

  let existing = domain
    ? await db.query.companies.findFirst({ where: eq(companies.domain, domain) })
    : undefined;
  if (!existing && name) {
    existing = await db.query.companies.findFirst({ where: ilike(companies.name, name) });
  }
  if (existing) {
    // fill blanks only
    const patch: Partial<typeof companies.$inferInsert> = {};
    if (!existing.domain && domain) patch.domain = domain;
    if (!existing.country && input.country) patch.country = input.country;
    if (!existing.industry && input.industry) patch.industry = input.industry;
    if (!existing.employeeCount && input.employeeCount) patch.employeeCount = input.employeeCount;
    if (!existing.linkedinUrl && input.linkedinUrl) patch.linkedinUrl = input.linkedinUrl;
    if (!existing.apolloOrgId && input.apolloOrgId) patch.apolloOrgId = input.apolloOrgId;
    if (Object.keys(patch).length) await db.update(companies).set(patch).where(eq(companies.id, existing.id));
    return existing.id;
  }
  const [row] = await db
    .insert(companies)
    .values({
      name: name || domain!,
      domain,
      country: input.country ?? null,
      city: input.city ?? null,
      industry: input.industry ?? null,
      employeeCount: input.employeeCount ?? null,
      linkedinUrl: input.linkedinUrl ?? null,
      apolloOrgId: input.apolloOrgId ?? null,
    })
    .returning({ id: companies.id });
  return row.id;
}

async function logActivity(leadId: string, userId: string | null, type: schema.ActivityType, body: string) {
  await db.insert(activities).values({ leadId, userId, type, body });
}

function revalidateAll(leadId?: string) {
  revalidatePath("/dashboard");
  revalidatePath("/leads");
  revalidatePath("/pipeline");
  revalidatePath("/follow-ups");
  if (leadId) revalidatePath(`/leads/${leadId}`);
}

export type FormState = { error?: string; ok?: boolean } | undefined;

/* ---------------------------------- Leads --------------------------------- */

export async function createLead(_prev: FormState, formData: FormData): Promise<FormState> {
  const user = await requireUser();
  const parsed = leadSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Invalid input" };
  const d = parsed.data;

  if (d.email) {
    const dup = await db.query.leads.findFirst({ where: eq(leads.email, d.email) });
    if (dup) return { error: `A lead with ${d.email} already exists.` };
  }

  const companyId = await upsertCompany({ name: d.companyName, domain: d.companyDomain, country: d.companyCountry });
  const [row] = await db
    .insert(leads)
    .values({
      workspace: user.workspace,
      firstName: d.firstName,
      lastName: d.lastName ?? null,
      title: d.title ?? null,
      email: d.email ?? null,
      phone: d.phone ?? null,
      linkedinUrl: d.linkedinUrl ?? null,
      companyId,
      region: d.region,
      serviceLine: d.serviceLine,
      stage: d.stage,
      source: d.source,
      dealValue: d.dealValue ?? null,
      hiringFor: d.hiringFor ?? null,
      ownerId: d.ownerId ?? user.id,
    })
    .returning({ id: leads.id });
  await logActivity(row.id, user.id, "SYSTEM", "Lead created");
  revalidateAll();
  redirect(`/leads/${row.id}`);
}

export async function updateLead(leadId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const user = await requireUser();
  const parsed = leadSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Invalid input" };
  const d = parsed.data;
  const current = await db.query.leads.findFirst({ where: eq(leads.id, leadId) });
  if (!current || current.workspace !== user.workspace) return { error: "Lead not found" };

  const companyId = await upsertCompany({ name: d.companyName, domain: d.companyDomain, country: d.companyCountry });
  const stageChanged = current.stage !== d.stage;
  await db
    .update(leads)
    .set({
      firstName: d.firstName,
      lastName: d.lastName ?? null,
      title: d.title ?? null,
      email: d.email ?? null,
      phone: d.phone ?? null,
      linkedinUrl: d.linkedinUrl ?? null,
      companyId,
      region: d.region,
      serviceLine: d.serviceLine,
      stage: d.stage,
      source: d.source,
      dealValue: d.dealValue ?? null,
      hiringFor: d.hiringFor ?? null,
      ownerId: d.ownerId ?? null,
      ...(stageChanged ? { stageChangedAt: new Date() } : {}),
    })
    .where(eq(leads.id, leadId));
  if (stageChanged) {
    await logActivity(leadId, user.id, "STAGE_CHANGE", `${stageLabel(current.stage)} → ${stageLabel(d.stage)}`);
  }
  revalidateAll(leadId);
  return { ok: true };
}

export async function deleteLead(leadId: string) {
  const user = await requireUser();
  const lead = await db.query.leads.findFirst({ where: eq(leads.id, leadId) });
  if (!lead || lead.workspace !== user.workspace) return;
  if (user.role !== "ADMIN" && lead.ownerId !== user.id) throw new Error("Only the owner or an admin can delete a lead.");
  await db.delete(leads).where(eq(leads.id, leadId));
  revalidateAll();
  redirect("/leads");
}

export async function moveStage(leadId: string, stage: Stage, lostReason?: string) {
  const user = await requireUser();
  const lead = await db.query.leads.findFirst({ where: eq(leads.id, leadId) });
  if (!lead || lead.stage === stage) return;
  await db
    .update(leads)
    .set({
      stage,
      stageChangedAt: new Date(),
      lostReason: stage === "LOST" ? lostReason || lead.lostReason : lead.lostReason,
    })
    .where(eq(leads.id, leadId));
  await logActivity(
    leadId,
    user.id,
    "STAGE_CHANGE",
    `${stageLabel(lead.stage)} → ${stageLabel(stage)}${stage === "LOST" && lostReason ? ` (${lostReason})` : ""}`
  );
  revalidateAll(leadId);
}

export async function bulkAssign(leadIds: string[], ownerId: string) {
  const user = await requireUser();
  if (!leadIds.length) return;
  await db.update(leads).set({ ownerId }).where(and(inArray(leads.id, leadIds.slice(0, 500)), eq(leads.workspace, user.workspace)));
  revalidateAll();
}

/** Delete several leads with their activity and follow-ups. Owner or admin only; returns what was deleted and skipped. */
export async function bulkDeleteLeads(leadIds: string[]): Promise<{ ok: true; deleted: number; skipped: number } | { ok: false; error: string }> {
  const user = await requireUser();
  const ids = Array.from(new Set(leadIds.filter((x) => typeof x === "string"))).slice(0, 500);
  if (!ids.length) return { ok: false, error: "Select at least one lead." };
  const rows = await db.query.leads.findMany({ where: and(inArray(leads.id, ids), eq(leads.workspace, user.workspace)), columns: { id: true, ownerId: true, email: true } });
  const mine = rows.filter((l) => user.role === "ADMIN" || l.ownerId === user.id).map((l) => l.id);
  if (!mine.length) return { ok: false, error: "You can only delete your own leads (admins can delete any)." };
  await db.transaction(async (tx) => {
    await tx.update(schema.prospects).set({ leadId: null }).where(inArray(schema.prospects.leadId, mine));
    await tx.delete(leads).where(inArray(leads.id, mine));
    await tx.insert(schema.auditLog).values({ userId: user.id, actor: "USER", action: "lead.bulk_delete", entityType: "lead", details: { count: mine.length, ids: mine } });
  });
  revalidateAll();
  return { ok: true, deleted: mine.length, skipped: ids.length - mine.length };
}

/* ------------------------------- Activities ------------------------------- */

const activitySchema = z.object({
  type: z.enum(["NOTE", "CALL", "EMAIL", "MEETING"]),
  body: z.string().trim().min(1, "Write something first"),
  followUpTitle: optStr,
  followUpDue: optStr,
});

export async function addActivity(leadId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const user = await requireUser();
  const parsed = activitySchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message };
  const d = parsed.data;
  await logActivity(leadId, user.id, d.type, d.body);
  if (d.type !== "NOTE") {
    await db.update(leads).set({ lastContactedAt: new Date() }).where(eq(leads.id, leadId));
  }
  if (d.followUpDue) {
    await db.insert(tasks).values({
      leadId,
      assigneeId: user.id,
      title: d.followUpTitle || "Follow up",
      dueAt: new Date(d.followUpDue),
    });
  }
  revalidateAll(leadId);
  return { ok: true };
}

/* ---------------------------------- Tasks --------------------------------- */

const taskSchema = z.object({
  title: z.string().trim().min(1, "Task title is required"),
  dueAt: z.string().min(1, "Pick a due date"),
  assigneeId: z.preprocess(blank, z.string().uuid().optional()),
});

export async function addTask(leadId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const user = await requireUser();
  const parsed = taskSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message };
  await db.insert(tasks).values({
    leadId,
    title: parsed.data.title,
    dueAt: new Date(parsed.data.dueAt),
    assigneeId: parsed.data.assigneeId ?? user.id,
  });
  revalidateAll(leadId);
  return { ok: true };
}

export async function completeTask(taskId: string) {
  const user = await requireUser();
  const task = await db.query.tasks.findFirst({ where: eq(tasks.id, taskId) });
  if (!task || task.completedAt) return;
  await db.update(tasks).set({ completedAt: new Date() }).where(eq(tasks.id, taskId));
  await logActivity(task.leadId, user.id, "TASK_DONE", `Completed: ${task.title}`);
  revalidateAll(task.leadId);
}

export async function snoozeTask(taskId: string, days: number) {
  await requireUser();
  const task = await db.query.tasks.findFirst({ where: eq(tasks.id, taskId) });
  if (!task) return;
  const base = task.dueAt < new Date() ? new Date() : task.dueAt;
  await db
    .update(tasks)
    .set({ dueAt: new Date(base.getTime() + days * 86400000) })
    .where(eq(tasks.id, taskId));
  revalidateAll(task.leadId);
}

export async function deleteTask(taskId: string) {
  await requireUser();
  const task = await db.query.tasks.findFirst({ where: eq(tasks.id, taskId) });
  if (!task) return;
  await db.delete(tasks).where(eq(tasks.id, taskId));
  revalidateAll(task.leadId);
}

/* --------------------------------- Imports -------------------------------- */

export type ImportDefaults = {
  serviceLine: schema.ServiceLine;
  region?: schema.Region | "AUTO";
  ownerId?: string;
  source?: schema.LeadSource;
};
export type ImportResult = { created: number; skipped: number; errors: string[] };

export async function searchApollo(input: {
  mode: "contacts" | "people";
  keywords?: string;
  titles?: string;
  locations?: string;
  employeeRanges?: string[];
  page?: number;
}): Promise<{ ok: true; result: ApolloSearchResult; existingIds: string[] } | { ok: false; error: string }> {
  await requireUser();
  const split = (s?: string) => (s ? s.split(",").map((x) => x.trim()).filter(Boolean) : []);
  try {
    const result =
      input.mode === "contacts"
        ? await searchContacts({ keywords: input.keywords, page: input.page })
        : await searchPeople({
            keywords: input.keywords,
            titles: split(input.titles),
            locations: split(input.locations),
            employeeRanges: input.employeeRanges,
            page: input.page,
          });
    const ids = result.prospects.map((p) => p.apolloId);
    const col = input.mode === "contacts" ? leads.apolloContactId : leads.apolloPersonId;
    const existing = ids.length
      ? await db.select({ id: col }).from(leads).where(and(inArray(col, ids), isNotNull(col)))
      : [];
    return { ok: true, result, existingIds: existing.map((e) => e.id!).filter(Boolean) };
  } catch (e) {
    return { ok: false, error: e instanceof ApolloError ? e.message : "Apollo request failed" };
  }
}

export async function importApolloProspects(prospects: ApolloProspect[], defaults: ImportDefaults): Promise<ImportResult> {
  const user = await requireUser();
  const result: ImportResult = { created: 0, skipped: 0, errors: [] };
  for (const p of prospects) {
    try {
      const idCol = p.kind === "contact" ? leads.apolloContactId : leads.apolloPersonId;
      const conds = [eq(idCol, p.apolloId)];
      if (p.email) conds.push(eq(leads.email, p.email.toLowerCase()));
      const dup = await db
        .select({ id: leads.id })
        .from(leads)
        .where(sql.join(conds.map((c) => sql`(${c})`), sql` OR `))
        .limit(1);
      if (dup.length) {
        result.skipped++;
        continue;
      }
      const companyId = await upsertCompany({
        name: p.company.name,
        domain: p.company.domain,
        country: p.company.country ?? p.country,
        industry: p.company.industry,
        employeeCount: p.company.employeeCount,
        linkedinUrl: p.company.linkedinUrl,
        apolloOrgId: p.company.apolloOrgId,
      });
      const region =
        !defaults.region || defaults.region === "AUTO" ? inferRegion(p.company.country ?? p.country) : defaults.region;
      const [row] = await db
        .insert(leads)
        .values({
          workspace: user.workspace,
          firstName: p.firstName,
          lastName: p.lastName,
          title: p.title,
          email: p.email?.toLowerCase() ?? null,
          phone: p.phone,
          linkedinUrl: p.linkedinUrl,
          companyId,
          region,
          serviceLine: defaults.serviceLine,
          source: "APOLLO",
          ownerId: defaults.ownerId || user.id,
          apolloContactId: p.kind === "contact" ? p.apolloId : null,
          apolloPersonId: p.kind === "person" ? p.apolloId : null,
        })
        .returning({ id: leads.id });
      await logActivity(row.id, user.id, "SYSTEM", `Imported from Apollo (${p.kind})`);
      result.created++;
    } catch (e) {
      result.errors.push(`${p.firstName} ${p.lastName ?? ""}: ${(e as Error).message}`);
    }
  }
  revalidateAll();
  return result;
}

export type CsvRow = Record<string, string>;

/** Accepts flexible headers: first_name/First Name, company/Company Name, etc. */
export async function importCsv(rows: CsvRow[], defaults: ImportDefaults): Promise<ImportResult> {
  const user = await requireUser();
  const result: ImportResult = { created: 0, skipped: 0, errors: [] };
  const norm = (row: CsvRow) => {
    const m: Record<string, string> = {};
    for (const [k, v] of Object.entries(row)) m[k.toLowerCase().replace(/[^a-z]/g, "")] = (v ?? "").trim();
    const pick = (...keys: string[]) => keys.map((k) => m[k]).find((v) => v) || "";
    let first = pick("firstname", "first");
    let last = pick("lastname", "last", "surname");
    const full = pick("name", "fullname", "contactname");
    if (!first && full) {
      const parts = full.split(/\s+/);
      first = parts[0];
      last = last || parts.slice(1).join(" ");
    }
    return {
      firstName: first,
      lastName: last,
      title: pick("title", "jobtitle", "position"),
      email: pick("email", "emailaddress", "workemail").toLowerCase(),
      phone: pick("phone", "phonenumber", "mobile", "mobilephone", "workdirectphone", "corporatephone"),
      linkedinUrl: pick("linkedin", "linkedinurl", "personlinkedinurl"),
      company: pick("company", "companyname", "organization", "account", "accountname"),
      domain: pick("domain", "website", "companywebsite", "companydomain"),
      country: pick("country", "companycountry", "location"),
      hiringFor: pick("hiringfor", "roles", "hiring"),
      dealValue: pick("dealvalue", "value", "amount"),
    };
  };
  for (const [i, raw] of rows.entries()) {
    const r = norm(raw);
    if (!r.firstName && !r.email) {
      result.skipped++;
      continue;
    }
    try {
      if (r.email) {
        const dup = await db.query.leads.findFirst({ where: eq(leads.email, r.email) });
        if (dup) {
          result.skipped++;
          continue;
        }
      }
      const companyId = await upsertCompany({ name: r.company, domain: r.domain, country: r.country });
      const region = !defaults.region || defaults.region === "AUTO" ? inferRegion(r.country) : defaults.region;
      const value = parseInt(r.dealValue.replace(/[^0-9]/g, ""), 10);
      const [row] = await db
        .insert(leads)
        .values({
          workspace: user.workspace,
          firstName: r.firstName || r.email.split("@")[0],
          lastName: r.lastName || null,
          title: r.title || null,
          email: r.email || null,
          phone: r.phone || null,
          linkedinUrl: r.linkedinUrl || null,
          companyId,
          region,
          serviceLine: defaults.serviceLine,
          source: defaults.source ?? "CSV_IMPORT",
          hiringFor: r.hiringFor || null,
          dealValue: Number.isFinite(value) ? value : null,
          ownerId: defaults.ownerId || user.id,
        })
        .returning({ id: leads.id });
      await logActivity(row.id, user.id, "SYSTEM", "Imported from CSV");
      result.created++;
    } catch (e) {
      result.errors.push(`Row ${i + 2}: ${(e as Error).message}`);
    }
  }
  revalidateAll();
  return result;
}

export async function enrichLeadFromApollo(leadId: string): Promise<FormState> {
  const user = await requireUser();
  const lead = await db.query.leads.findFirst({ where: eq(leads.id, leadId) });
  if (!lead?.apolloPersonId && !lead?.apolloContactId) return { error: "This lead is not linked to Apollo." };
  try {
    const p = await enrichPerson((lead.apolloPersonId ?? lead.apolloContactId)!);
    await db
      .update(leads)
      .set({
        email: lead.email ?? p.email?.toLowerCase() ?? null,
        phone: lead.phone ?? p.phone,
        lastName: p.lastName && !p.lastName.includes("*") ? p.lastName : lead.lastName,
        linkedinUrl: lead.linkedinUrl ?? p.linkedinUrl,
        title: lead.title ?? p.title,
      })
      .where(eq(leads.id, leadId));
    await logActivity(leadId, user.id, "SYSTEM", p.email ? `Enriched via Apollo: ${p.email}` : "Apollo enrichment found no email");
    revalidateAll(leadId);
    return { ok: true };
  } catch (e) {
    return { error: e instanceof ApolloError ? e.message : "Enrichment failed" };
  }
}

/* ---------------------------------- Users --------------------------------- */

const userSchema = z.object({
  name: z.string().trim().min(1),
  email: z.string().trim().toLowerCase().email(),
  password: z.string().min(8, "Password must be at least 8 characters"),
  role: z.enum(["ADMIN", "REP"]),
});

export async function createUser(_prev: FormState, formData: FormData): Promise<FormState> {
  await requireAdmin();
  const parsed = userSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message };
  const exists = await db.query.users.findFirst({ where: eq(users.email, parsed.data.email) });
  if (exists) return { error: "That email already has an account." };
  await db.insert(users).values({
    name: parsed.data.name,
    email: parsed.data.email,
    role: parsed.data.role,
    passwordHash: await bcrypt.hash(parsed.data.password, 10),
  });
  revalidatePath("/settings");
  return { ok: true };
}

export async function changePassword(_prev: FormState, formData: FormData): Promise<FormState> {
  const user = await requireUser();
  const current = String(formData.get("current") ?? "");
  const next = String(formData.get("next") ?? "");
  if (next.length < 8) return { error: "New password must be at least 8 characters" };
  const row = await db.query.users.findFirst({ where: eq(users.id, user.id) });
  if (!row || !(await bcrypt.compare(current, row.passwordHash))) return { error: "Current password is wrong" };
  await db.update(users).set({ passwordHash: await bcrypt.hash(next, 10) }).where(eq(users.id, user.id));
  return { ok: true };
}
