import Link from "next/link";
import { format, isPast, isToday, isTomorrow, differenceInCalendarDays, formatDistanceToNow } from "date-fns";
import { requireUser } from "@/lib/auth";
import { leadsWithoutNextStep, openTasks } from "@/lib/queries";
import { Empty, PageHeader, StageBadge } from "@/components/ui";
import { FollowUpRowActions } from "@/components/FollowUpRowActions";
import { fullName } from "@/lib/constants";

export default async function FollowUpsPage({ searchParams }: { searchParams: { scope?: string } }) {
  const me = await requireUser();
  const everyone = searchParams.scope === "all";
  const [tasks, stale] = await Promise.all([openTasks(me.workspace, everyone ? undefined : me.id), leadsWithoutNextStep(me.workspace, everyone ? undefined : me.id)]);

  const groups = [
    { key: "overdue", label: "Overdue", items: tasks.filter((t) => isPast(t.dueAt) && !isToday(t.dueAt)), tone: "text-red-700" },
    { key: "today", label: "Today", items: tasks.filter((t) => isToday(t.dueAt)), tone: "text-slate-900" },
    { key: "tomorrow", label: "Tomorrow", items: tasks.filter((t) => isTomorrow(t.dueAt)), tone: "text-slate-900" },
    { key: "week", label: "Next 7 days", items: tasks.filter((t) => { const d = differenceInCalendarDays(t.dueAt, new Date()); return d > 1 && d <= 7; }), tone: "text-slate-900" },
    { key: "later", label: "Later", items: tasks.filter((t) => differenceInCalendarDays(t.dueAt, new Date()) > 7), tone: "text-slate-900" },
  ];

  return (
    <>
      <PageHeader
        title="Follow-ups"
        subtitle={everyone ? "Everyone's open follow-ups" : "Your open follow-ups"}
        actions={
          <div className="flex rounded-lg border border-slate-300 bg-white p-0.5 text-sm">
            <Link href="/follow-ups" className={`rounded-md px-3 py-1 ${!everyone ? "bg-slate-100 font-medium" : "text-slate-600"}`}>Mine</Link>
            <Link href="/follow-ups?scope=all" className={`rounded-md px-3 py-1 ${everyone ? "bg-slate-100 font-medium" : "text-slate-600"}`}>Everyone</Link>
          </div>
        }
      />
      <div className="grid gap-6 xl:grid-cols-3">
        <div className="space-y-6 xl:col-span-2">
          {tasks.length === 0 && <Empty>No open follow-ups. Schedule one from any lead.</Empty>}
          {groups.filter((g) => g.items.length).map((g) => (
            <section key={g.key}>
              <h2 className={`mb-2 text-sm font-semibold ${g.tone}`}>{g.label} <span className="font-normal text-slate-500">({g.items.length})</span></h2>
              <div className="card divide-y divide-[#EEF0F4]">
                {g.items.map((t) => (
                  <div key={t.id} className="flex items-center gap-3 px-4 py-3">
                    <div className="min-w-0 flex-1">
                      <div className="text-sm font-medium">{t.title}</div>
                      <div className="text-xs text-slate-500">
                        <Link href={`/leads/${t.leadId}`} className="text-brand-600 hover:underline">{fullName(t)}</Link>
                        {t.companyName ? ` · ${t.companyName}` : ""}{everyone && t.assigneeName ? ` · ${t.assigneeName}` : ""}
                      </div>
                    </div>
                    <StageBadge stage={t.stage} />
                    <div className="w-28 text-right text-xs tabular-nums text-slate-600">{format(t.dueAt, "EEE d MMM, HH:mm")}</div>
                    <FollowUpRowActions taskId={t.id} />
                  </div>
                ))}
              </div>
            </section>
          ))}
        </div>
        <aside>
          <h2 className="mb-2 text-sm font-semibold text-amber-800">Open deals with no next step <span className="font-normal text-slate-500">({stale.length})</span></h2>
          <div className="card divide-y divide-[#EEF0F4]">
            {stale.length === 0 && <p className="p-4 text-sm text-slate-500">Every active deal has a follow-up. 👍</p>}
            {stale.map((l) => (
              <Link key={l.id} href={`/leads/${l.id}`} className="block px-4 py-3 hover:bg-[#F6F7FB]">
                <div className="text-sm font-medium">{l.companyName ?? fullName(l)}</div>
                <div className="flex items-center justify-between text-xs text-slate-500">
                  <span>{fullName(l)}</span><span>updated {formatDistanceToNow(l.updatedAt, { addSuffix: true })}</span>
                </div>
              </Link>
            ))}
          </div>
        </aside>
      </div>
    </>
  );
}
