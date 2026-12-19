import Link from "next/link";
import { format, startOfWeek, subWeeks } from "date-fns";
import { and, count, eq, isNull, lt } from "drizzle-orm";
import { requireUser } from "@/lib/auth";
import { dashboardStats, listUsers } from "@/lib/queries";
import { filtersFromParams } from "@/lib/params";
import { db, schema } from "@/db";
import { FilterBar } from "@/components/FilterBar";
import { PageHeader } from "@/components/ui";
import { ColumnChart, HBarChart } from "@/components/Charts";
import { outreachStats } from "@/lib/services/inside-sales";
import { OPEN_STAGES, REGIONS, SERVICE_LINES, SOURCES, STAGES, formatUSD, stageProbability } from "@/lib/constants";

export default async function DashboardPage({ searchParams }: { searchParams: Record<string, string | string[] | undefined> }) {
  const me = await requireUser();
  const f = filtersFromParams(searchParams, me.id, me.workspace);
  const [outreach, stats, users, [{ overdue }]] = await Promise.all([
    outreachStats(me.workspace, f.owner),
    dashboardStats({ workspace: me.workspace, region: f.region, service: f.service, owner: f.owner }),
    listUsers(),
    db
      .select({ overdue: count() })
      .from(schema.tasks)
      .innerJoin(schema.leads, eq(schema.tasks.leadId, schema.leads.id))
      .where(and(eq(schema.leads.workspace, me.workspace), isNull(schema.tasks.completedAt), lt(schema.tasks.dueAt, new Date()))),
  ]);

  const stageMap = new Map(stats.byStage.map((s) => [s.stage, s]));
  const openRows = stats.byStage.filter((s) => OPEN_STAGES.includes(s.stage));
  const openValue = openRows.reduce((a, s) => a + s.value, 0);
  const openCount = openRows.reduce((a, s) => a + s.n, 0);
  const weighted = openRows.reduce((a, s) => a + s.value * stageProbability(s.stage), 0);
  const won = stageMap.get("WON")?.n ?? 0;
  const lost = stageMap.get("LOST")?.n ?? 0;
  const winRate = won + lost ? Math.round((won / (won + lost)) * 100) : null;

  const funnel = STAGES.filter((s) => OPEN_STAGES.includes(s.value)).map((s) => ({
    label: s.label, value: stageMap.get(s.value)?.value ?? 0, n: stageMap.get(s.value)?.n ?? 0,
  }));
  const byRegion = REGIONS.map((r) => {
    const row = stats.byRegion.find((x) => x.key === r.value);
    return { label: r.label.split(" (")[0], value: row?.open ?? 0, n: row?.n ?? 0 };
  }).filter((r) => r.n > 0);
  const byService = SERVICE_LINES.map((s) => {
    const row = stats.byService.find((x) => x.key === s.value);
    return { label: s.label, value: row?.open ?? 0, n: row?.n ?? 0 };
  }).filter((r) => r.n > 0);
  const weekMap = new Map(stats.weekly.map((w) => [w.week, Number(w.n)]));
  const weekly = Array.from({ length: 12 }, (_, i) => {
    const wk = startOfWeek(subWeeks(new Date(), 11 - i), { weekStartsOn: 1 });
    return { label: format(wk, "d MMM"), value: weekMap.get(format(wk, "yyyy-MM-dd")) ?? 0 };
  });
  const sources = SOURCES.map((s) => {
    const row = stats.bySource.find((x) => x.key === s.value);
    return { label: s.label, n: row?.n ?? 0, won: row?.won ?? 0 };
  }).filter((s) => s.n > 0).sort((a, b) => b.n - a.n);

  return (
    <>
      <PageHeader title="Dashboard" subtitle={`Welcome back, ${me.name.split(" ")[0]}`} />
      <FilterBar users={users} show={{ region: true, service: true, owner: true }} />

      <h2 className="mb-2 text-sm font-semibold text-slate-700">Inside sales</h2>
      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Kpi label="Touches, last 7 days" value={String(outreach.lastSevenDays.emails + outreach.lastSevenDays.linkedin)} sub={`${outreach.lastSevenDays.emails} emails · ${outreach.lastSevenDays.linkedin} LinkedIn`} />
        <Kpi label="Reply rate" value={`${outreach.replyRate}%`} sub={`${outreach.totals.replied} of ${outreach.totals.contacted} contacted`} />
        <Kpi label="Prospects → leads" value={String(outreach.totals.converted)} sub={`${outreach.totals.contacted ? Math.round((outreach.totals.converted / outreach.totals.contacted) * 100) : 0}% of contacted`} />
        <Kpi label="Prospects in lists" value={String(outreach.totals.total)} sub={<Link href="/today" className="text-brand-600 hover:underline">Today&apos;s queue →</Link>} />
      </div>
      <div className="mb-8 grid gap-4 lg:grid-cols-2">
        <Panel title="Outreach funnel" note="All ICP lists">
          <HBarChart money={false} data={[
            { label: "Prospects", value: outreach.totals.total },
            { label: "Contacted", value: outreach.totals.contacted },
            { label: "Replied", value: outreach.totals.replied },
            { label: "Converted to lead", value: outreach.totals.converted },
          ]} />
        </Panel>
        <Panel title="By ICP list" note="Which segments and hiring signals produce replies">
          {outreach.byList.length ? (
            <table className="w-full text-sm">
              <thead><tr className="border-b border-[#E7E9F0]"><th className="th pl-0">ICP list</th><th className="th text-right">Contacted</th><th className="th text-right">Reply rate</th><th className="th pr-0 text-right">Leads</th></tr></thead>
              <tbody className="divide-y divide-[#EEF0F4]">
                {outreach.byList.map((l) => (
                  <tr key={l.id}><td className="py-2"><Link href={`/icp/${l.id}`} className="text-brand-600 hover:underline">{l.list}</Link></td><td className="py-2 text-right tabular-nums">{l.contacted}</td><td className="py-2 text-right tabular-nums">{l.replyRate}%</td><td className="py-2 text-right tabular-nums">{l.converted}</td></tr>
                ))}
              </tbody>
            </table>
          ) : <NoData />}
        </Panel>
      </div>

      <h2 className="mb-2 text-sm font-semibold text-slate-700">Pipeline</h2>

      <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-5">
        <Kpi label="Open pipeline" value={formatUSD(openValue)} sub={`${openCount} open deals`} />
        <Kpi label="Weighted pipeline" value={formatUSD(Math.round(weighted))} sub="by stage probability" />
        <Kpi label="Won this quarter" value={formatUSD(stats.wonThisQuarter.value)} sub={`${stats.wonThisQuarter.n} deals`} />
        <Kpi label="Win rate" value={winRate == null ? "—" : `${winRate}%`} sub={`${won} won · ${lost} lost`} />
        <Kpi label="Overdue follow-ups" value={String(overdue)} sub={<Link href="/follow-ups?scope=all" className="text-brand-600 hover:underline">Review →</Link>} alert={overdue > 0} />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Panel title="Open pipeline by stage" note="Deal value; hover for lead counts">
          <HBarChart data={funnel} />
        </Panel>
        <Panel title="New leads per week" note="Last 12 weeks">
          <ColumnChart data={weekly} />
        </Panel>
        <Panel title="Open pipeline by region">
          {byRegion.length ? <HBarChart data={byRegion} /> : <NoData />}
        </Panel>
        <Panel title="Open pipeline by service line">
          {byService.length ? <HBarChart data={byService} /> : <NoData />}
        </Panel>
        <Panel title="Lead sources" note="Which channels bring leads and convert">
          {sources.length ? (
            <table className="w-full text-sm">
              <thead><tr className="border-b border-[#E7E9F0]"><th className="th pl-0">Source</th><th className="th text-right">Leads</th><th className="th text-right">Won</th><th className="th pr-0 text-right">Conversion</th></tr></thead>
              <tbody className="divide-y divide-[#EEF0F4]">
                {sources.map((s) => (
                  <tr key={s.label}>
                    <td className="py-2">{s.label}</td>
                    <td className="py-2 text-right tabular-nums">{s.n}</td>
                    <td className="py-2 text-right tabular-nums">{s.won}</td>
                    <td className="py-2 text-right tabular-nums">{Math.round((s.won / s.n) * 100)}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : <NoData />}
        </Panel>
      </div>
    </>
  );
}

function Kpi({ label, value, sub, alert }: { label: string; value: string; sub?: React.ReactNode; alert?: boolean }) {
  return (
    <div className="card p-4">
      <div className="text-xs font-medium text-slate-500">{label}</div>
      <div className={`kpi-value mt-1 text-[30px] font-bold tabular-nums leading-tight ${alert ? "text-red-700" : ""}`}>{value}</div>
      {sub && <div className="mt-0.5 text-xs text-slate-500">{sub}</div>}
    </div>
  );
}

function Panel({ title, note, children }: { title: string; note?: string; children: React.ReactNode }) {
  return (
    <section className="card p-4">
      <div className="mb-3">
        <h2 className="text-sm font-semibold">{title}</h2>
        {note && <p className="text-xs text-slate-500">{note}</p>}
      </div>
      {children}
    </section>
  );
}

const NoData = () => <p className="py-8 text-center text-sm text-slate-400">No data yet</p>;
