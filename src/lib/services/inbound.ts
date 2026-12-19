import { and, asc, eq, sql } from "drizzle-orm";
import { db, schema } from "@/db";
import type { InboundSource } from "@/db/schema";
import { findMessages } from "@/lib/mail/providers";
import { inferRegion } from "@/lib/constants";
import { parseInbound } from "./inbound-parse";
import { audit, type Ctx } from "./context";

const { inboundSources, inboundMessages, leads, companies, activities, tasks, users, mailboxes } = schema;

async function pickOwner(src: InboundSource): Promise<string | null> {
  if (src.ownerId) return src.ownerId;
  // Round-robin: the rep with the fewest inbound leads in the last 30 days
  const rows = await db
    .select({ id: users.id, n: sql<number>`(select count(*) from ${leads} l where l.owner_id = "users"."id" and l.source = 'INBOUND' and l.created_at > now() - interval '30 days')::int` })
    .from(users)
    .orderBy(asc(sql`2`), asc(users.createdAt));
  return rows[0]?.id ?? null;
}

async function upsertCompany(name?: string, email?: string, country?: string) {
  const domain = email?.split("@")[1]?.toLowerCase();
  const generic = domain && /^(gmail|yahoo|hotmail|outlook|live|icloud|proton(mail)?)\./.test(domain);
  const d = generic ? null : domain ?? null;
  if (!name && !d) return null;
  const existing =
    (d && (await db.query.companies.findFirst({ where: eq(companies.domain, d) }))) ||
    (name && (await db.query.companies.findFirst({ where: sql`lower(${companies.name}) = ${name.toLowerCase()}` }))) ||
    null;
  if (existing) return existing.id;
  const [c] = await db.insert(companies).values({ name: name || d!, domain: d, country }).returning({ id: companies.id });
  return c.id;
}

/** Checks every active inbound source for new notification emails and turns them into leads. */
export async function syncInboundSources() {
  const sources = await db.select().from(inboundSources).where(eq(inboundSources.active, true));
  let created = 0;
  const errors: string[] = [];
  for (const src of sources) {
    const mb = await db.query.mailboxes.findFirst({ where: and(eq(mailboxes.id, src.mailboxId), eq(mailboxes.status, "CONNECTED")) });
    if (!mb) continue;
    const since = src.lastCheckedAt ? new Date(src.lastCheckedAt.getTime() - 15 * 60_000) : new Date(Date.now() - 7 * 86_400_000);
    try {
      const msgs = await findMessages(mb, { from: src.matchFrom, subject: src.matchSubject, since, max: 50 });
      for (const m of msgs.sort((a, b) => a.date.getTime() - b.date.getTime())) {
        const seen = await db.query.inboundMessages.findFirst({ where: and(eq(inboundMessages.sourceId, src.id), eq(inboundMessages.providerMessageId, m.id)) });
        if (seen) continue;
        const fromAddress = m.from.match(/<([^>]+)>/)?.[1] ?? m.from;
        const p = parseInbound(m.text, { subject: m.subject, replyTo: m.replyTo, fromAddress });
        if (!p.email && !p.phone) {
          await db.insert(inboundMessages).values({ sourceId: src.id, providerMessageId: m.id, subject: m.subject, receivedAt: m.date, status: "UNPARSED", parsed: { ...p, raw: m.text.slice(0, 2000) } });
          continue;
        }
        const dup = p.email ? await db.query.leads.findFirst({ where: eq(leads.email, p.email) }) : undefined;
        if (dup) {
          await db.insert(activities).values({ leadId: dup.id, type: "EMAIL", body: `New ${src.name} enquiry: ${m.subject}${p.role ? ` · role: ${p.role}` : ""}${p.message ? `\n${p.message}` : ""}` });
          await db.insert(inboundMessages).values({ sourceId: src.id, providerMessageId: m.id, subject: m.subject, receivedAt: m.date, status: "DUPLICATE", leadId: dup.id, parsed: p });
          continue;
        }
        const ownerId = await pickOwner(src);
        const companyId = await upsertCompany(p.company, p.email, p.country);
        const [lead] = await db
          .insert(leads)
          .values({
            firstName: p.firstName || "Unknown",
            lastName: p.lastName ?? null,
            title: p.title ?? null,
            email: p.email ?? null,
            phone: p.phone ?? null,
            companyId,
            region: src.region ?? inferRegion(p.country),
            serviceLine: src.serviceLine,
            stage: "ENGAGED",
            source: "INBOUND",
            hiringFor: p.role ?? null,
            ownerId,
          })
          .returning({ id: leads.id });
        const details = [
          `Inbound from ${src.name}: "${m.subject}"`,
          p.role && `Looking for: ${p.role}`,
          p.interviewAt && `Interview requested: ${p.interviewAt}`,
          p.phone && `Phone: ${p.phone}`,
          p.message && `Message: ${p.message}`,
        ].filter(Boolean).join("\n");
        await db.insert(activities).values({ leadId: lead.id, userId: ownerId, type: "EMAIL", body: details, createdAt: m.date });
        await db.insert(tasks).values({
          leadId: lead.id,
          assigneeId: ownerId,
          title: p.interviewAt ? `Confirm interview slot (${p.interviewAt})` : "Reply to inbound enquiry",
          dueAt: new Date(Math.max(Date.now(), m.date.getTime()) + src.responseMinutes * 60_000),
        });
        await db.insert(inboundMessages).values({ sourceId: src.id, providerMessageId: m.id, subject: m.subject, receivedAt: m.date, status: "CREATED", leadId: lead.id, parsed: p });
        created++;
      }
      await db.update(inboundSources).set({ lastCheckedAt: new Date() }).where(eq(inboundSources.id, src.id));
    } catch (e) {
      errors.push(`${src.name}: ${(e as Error).message}`);
    }
  }
  return { created, errors };
}

export async function createInboundSource(ctx: Ctx, v: { name: string; mailboxId: string; matchFrom?: string; matchSubject?: string; ownerId?: string | null; responseMinutes?: number }) {
  const [row] = await db
    .insert(inboundSources)
    .values({
      name: v.name,
      mailboxId: v.mailboxId,
      matchFrom: v.matchFrom?.trim() || null,
      matchSubject: v.matchSubject?.trim() || null,
      ownerId: v.ownerId || null,
      responseMinutes: v.responseMinutes ?? 60,
      serviceLine: "TALENT_55",
    })
    .returning();
  await audit(ctx, "inbound.create_source", "inbound_source", row.id, v);
  return row;
}
