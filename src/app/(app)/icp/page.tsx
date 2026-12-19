import Link from "next/link";
import { asc, eq } from "drizzle-orm";
import { formatDistanceToNow } from "date-fns";
import { Plus, Sparkles } from "lucide-react";
import { db, schema } from "@/db";
import { requireUser } from "@/lib/auth";
import { icpListStats } from "@/lib/services/inside-sales";
import { Empty, PageHeader } from "@/components/ui";
import { regionLabel, serviceLabel, EMPLOYEE_RANGES } from "@/lib/constants";

export default async function IcpListsPage() {
  const me = await requireUser();
  const [lists, stats] = await Promise.all([
    db.query.icpLists.findMany({ where: eq(schema.icpLists.workspace, me.workspace), with: { owner: { columns: { name: true } } }, orderBy: asc(schema.icpLists.createdAt) }),
    icpListStats(undefined, me.workspace),
  ]);
  return (
    <>
      <PageHeader
        title="ICP lists"
        subtitle="Each list is a set of Apollo filters plus hiring signals. Its prospects enter the outreach sequence and the list refills every morning."
        actions={
          <div className="flex flex-wrap gap-2">
            <Link href="/icp/new?ai=1" className="btn-secondary border-[#f0d5c9] text-[#C96442]"><Sparkles size={16} /> Build with Claude</Link>
            <Link href="/icp/new" className="btn-primary"><Plus size={16} /> New ICP list</Link>
          </div>
        }
      />
      {lists.length === 0 ? (
        <Empty>No ICP lists yet. <Link href="/icp/new" className="text-brand-600 underline">Create your first one</Link>.</Empty>
      ) : (
        <div className="grid gap-4 md:grid-cols-2 2xl:grid-cols-3">
          {lists.map((l) => {
            const s = stats.find((x) => x.listId === l.id) ?? { total: 0, contacted: 0, replied: 0, converted: 0, active: 0, marketing: 0, bounced: 0 };
            const c = l.criteria;
            return (
              <Link key={l.id} href={`/icp/${l.id}`} className="card flex flex-col gap-3 p-4 transition hover:border-brand-500">
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <h2 className="font-semibold text-slate-900">{l.name}</h2>
                    {!l.active && <span className="badge bg-slate-100 text-slate-600">Paused</span>}
                  </div>
                  <p className="text-xs text-slate-500">
                    {l.owner?.name ?? "Unassigned"} · {serviceLabel(l.serviceLine)} · {regionLabel(l.region).split(" (")[0]} · {l.dailyLimit}/day
                    {l.lastRefillAt ? ` · refilled ${formatDistanceToNow(l.lastRefillAt, { addSuffix: true })}` : ""}
                  </p>
                </div>
                {c.hiringRoles.length > 0 && (
                  <div className="rounded-lg border border-emerald-200 bg-emerald-50/60 p-2.5 text-xs">
                    <div className="mb-1 font-semibold text-emerald-900">Hiring signal</div>
                    <div className="flex flex-wrap gap-1">{c.hiringRoles.map((r) => <span key={r} className="rounded bg-white px-1.5 py-0.5 text-emerald-800">{r}</span>)}</div>
                    <div className="mt-1 text-emerald-900/70">
                      {c.minOpenJobs ? `${c.minOpenJobs}+ open roles · ` : ""}{c.postedWithinDays ? `posted in last ${c.postedWithinDays} days` : "any posting date"}
                      {c.jobLocations.length ? ` · jobs in ${c.jobLocations.join(", ")}` : ""}
                    </div>
                  </div>
                )}
                <div className="flex flex-wrap gap-1">
                  {[...c.titles, ...c.locations, ...c.employeeRanges.map((r) => (EMPLOYEE_RANGES.find((x) => x.value === r)?.label ?? r) + " emp."), ...c.industries].map((t) => (
                    <span key={t} className="badge bg-slate-100 text-slate-600">{t}</span>
                  ))}
                </div>
                <div className="grid grid-cols-4 gap-1.5 text-center">
                  {[["Prospects", s.total], ["Contacted", s.contacted], ["Replied", s.replied], ["Leads", s.converted]].map(([k, v]) => (
                    <div key={k} className="rounded-lg bg-[#F6F7FB] py-1.5">
                      <div className={`text-lg font-semibold tabular-nums ${k === "Leads" ? "text-emerald-700" : ""}`}>{v}</div>
                      <div className="text-[11px] text-slate-500">{k}</div>
                    </div>
                  ))}
                </div>
                <p className="text-xs text-slate-500">{s.contacted ? Math.round((s.replied / s.contacted) * 100) : 0}% reply rate · {s.active} in sequence{s.bounced ? ` · ${s.bounced} bounced` : ""}</p>
              </Link>
            );
          })}
        </div>
      )}
    </>
  );
}
