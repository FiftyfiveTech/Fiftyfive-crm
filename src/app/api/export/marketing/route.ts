import { and, eq } from "drizzle-orm";
import { db, schema } from "@/db";
import { currentUser } from "@/lib/auth";

export const dynamic = "force-dynamic";

const cell = (v: unknown) => {
  const s = v == null ? "" : String(v);
  // Quote, and stop spreadsheet apps treating a cell as a formula
  return `"${(/^[=+\-@\t\r]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`;
};

/** CSV of the Marketing list in the current workspace (optionally one ICP list). */
export async function GET(req: Request) {
  const me = await currentUser();
  if (!me) return new Response("Please sign in", { status: 401 });
  const list = new URL(req.url).searchParams.get("list");
  const rows = await db
    .select({ p: schema.prospects, company: schema.companies.name, listName: schema.icpLists.name, owner: schema.users.name })
    .from(schema.prospects)
    .innerJoin(schema.icpLists, eq(schema.prospects.icpListId, schema.icpLists.id))
    .leftJoin(schema.companies, eq(schema.prospects.companyId, schema.companies.id))
    .leftJoin(schema.users, eq(schema.prospects.ownerId, schema.users.id))
    .where(and(eq(schema.prospects.workspace, me.workspace), eq(schema.prospects.status, "MARKETING"), list && /^[0-9a-f-]{36}$/.test(list) ? eq(schema.prospects.icpListId, list) : undefined))
    .limit(20_000);
  const header = ["First name", "Last name", "Title", "Company", "Email", "LinkedIn", "City", "Country", "Hiring signal", "ICP list", "Owner", "Added to Marketing list"];
  const lines = rows.map(({ p, company, listName, owner }) =>
    [p.firstName, p.lastName, p.title, company, p.email, p.linkedinUrl, p.city, p.country, p.hiringSignal?.role, listName, owner, p.updatedAt.toISOString().slice(0, 10)].map(cell).join(",")
  );
  await db.insert(schema.auditLog).values({ userId: me.id, actor: "USER", action: "marketing.export", details: { count: rows.length, workspace: me.workspace } });
  return new Response([header.map(cell).join(","), ...lines].join("\r\n"), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="marketing-list-${me.workspace.toLowerCase()}-${new Date().toISOString().slice(0, 10)}.csv"`,
      "Cache-Control": "no-store",
    },
  });
}
