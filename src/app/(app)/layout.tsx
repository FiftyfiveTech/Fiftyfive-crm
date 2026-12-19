import { requireUser } from "@/lib/auth";
import { myWorkCounts } from "@/lib/queries";
import { Sidebar } from "@/components/Sidebar";
import { ClaudeChat } from "@/components/ClaudeChat";

export const dynamic = "force-dynamic";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const user = await requireUser();
  const { overdue, today, marketing } = await myWorkCounts(user.id, user.workspace);
  return (
    <div className="flex min-h-screen">
      <Sidebar user={user} overdue={overdue} today={today} marketing={marketing} />
      <main className="min-w-0 flex-1 px-6 pb-28 pt-8 lg:px-11">{children}</main>
      <ClaudeChat firstName={user.name.split(" ")[0]} />
    </div>
  );
}
