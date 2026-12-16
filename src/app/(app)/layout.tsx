import { and, count, isNull, lt, lte, eq } from "drizzle-orm";
import { requireUser } from "@/lib/auth";
import { db, schema } from "@/db";
import { Sidebar } from "@/components/Sidebar";
import { ClaudeChat } from "@/components/ClaudeChat";

export const dynamic = "force-dynamic";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const user = await requireUser();
  const [{ n }] = await db
    .select({ n: count() })
    .from(schema.tasks)
    .where(and(isNull(schema.tasks.completedAt), lt(schema.tasks.dueAt, new Date()), eq(schema.tasks.assigneeId, user.id)));
  const end = new Date();
  end.setHours(23, 59, 59, 999);
  const [{ t }] = await db
    .select({ t: count() })
    .from(schema.prospects)
    .where(and(eq(schema.prospects.status, "ACTIVE"), lte(schema.prospects.nextDueAt, end), eq(schema.prospects.ownerId, user.id)));
  const [{ r }] = await db
    .select({ r: count() })
    .from(schema.prospects)
    .where(and(eq(schema.prospects.status, "REPLIED"), eq(schema.prospects.ownerId, user.id)));
  return (
    <div className="flex min-h-screen">
      <Sidebar user={user} overdue={n} today={t + r} />
      <main className="min-w-0 flex-1 px-6 pb-28 pt-8 lg:px-11">{children}</main>
      <ClaudeChat firstName={user.name.split(" ")[0]} />
    </div>
  );
}
