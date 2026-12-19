import Link from "next/link";
import { notFound } from "next/navigation";
import { eq } from "drizzle-orm";
import { formatDistanceToNow } from "date-fns";
import { db, schema } from "@/db";
import { requireUser } from "@/lib/auth";
import { icpListStats, listProspects, stepsFor } from "@/lib/services/inside-sales";
import { PageHeader } from "@/components/ui";
import { ProspectTable } from "@/components/ProspectTable";
import { IcpControls } from "@/components/IcpControls";
import { UploadProspects } from "@/components/UploadProspects";
import { regionLabel, serviceLabel, EMPLOYEE_RANGES } from "@/lib/constants";

export default async function IcpDetail({ params, searchParams }: { params: { id: string }; searchParams: { imported?: string; skipped?: string; unverified?: string; nolinkedin?: string } }) {
  const me = await requireUser();
  const list = await db.query.icpLists.findFirst({ where: eq(schema.icpLists.id, params.id), with: { owner: { columns: { name: true } } } });
  if (!list || list.workspace !== me.workspace) notFound();
  const [{ rows, total }, [stats], steps] = await Promise.all([listProspects({ workspace: me.workspace, listId: list.id, limit: 200 }), icpListStats(list.id), stepsFor(list.sequenceId, list.workspace)]);
  const s = stats ?? { total: 0, contacted: 0, replied: 0, converted: 0, active: 0, marketing: 0, bounced: 0 };
  const c = list.criteria;
  const atStep = [
    ...steps.map((st, i) => ({ name: `Step ${i + 1}: ${st.name}`, n: rows.filter((r) => r.status === "ACTIVE" && r.currentStep === i).length })),
    { name: "Waiting for reply", n: rows.filter((r) => r.status === "FINISHED").length },
    { name: "Step 5: Marketing list", n: rows.filter((r) => r.status === "MARKETING").length },
  ];
  const max = Math.max(1, ...atStep.map((x) => x.n));

  return (
    <>
      <div className="mb-1 text-sm"><Link href="/icp" className="text-slate-500 hover:text-slate-800">← ICP lists</Link></div>
      <PageHeader
        title={list.name}
        subtitle={`${serviceLabel(list.serviceLine)} · ${regionLabel(list.region)} · ${list.owner?.name ?? "Unassigned"} · ${list.dailyLimit}/day${list.lastRefillAt ? ` · refilled ${formatDistanceToNow(list.lastRefillAt, { addSuffix: true })}` : ""}`}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <UploadProspects lists={[{ id: list.id, name: list.name }]} defaultListId={list.id} />
            <IcpControls listId={list.id} active={list.active} autoRefill={list.autoRefill} dailyLimit={list.dailyLimit} />
          </div>
        }
      />
      {searchParams.imported && (
        <div className="mb-4 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900">
          Added {searchParams.imported} prospects to today&apos;s queue
          {Number(searchParams.skipped) ? `; skipped ${searchParams.skipped} already in the CRM` : ""}
          {Number(searchParams.unverified) ? `; left out ${searchParams.unverified} without a verified email` : ""}
          {Number(searchParams.nolinkedin) ? `; left out ${searchParams.nolinkedin} without a LinkedIn profile` : ""}.
        </div>
      )}
      <div className="mb-6 grid gap-4 lg:grid-cols-3">
        <div className="card p-4">
          <h2 className="mb-2 text-sm font-semibold">Funnel</h2>
          <div className="grid grid-cols-2 gap-2 text-center">
            {[["Prospects", s.total], ["Contacted", s.contacted], ["Replied", s.replied], ["Leads", s.converted]].map(([k, v]) => (
              <div key={k} className="rounded-lg bg-[#F6F7FB] py-2"><div className="text-xl font-semibold tabular-nums">{v}</div><div className="text-xs text-slate-500">{k}</div></div>
            ))}
          </div>
          <p className="mt-2 text-xs text-slate-500">{s.contacted ? Math.round((s.replied / s.contacted) * 100) : 0}% reply rate · {s.bounced} bounced</p>
        </div>
        <div className="card p-4 text-sm">
          <h2 className="mb-2 text-sm font-semibold">Criteria</h2>
          <dl className="grid grid-cols-[auto,1fr] gap-x-3 gap-y-1.5">
            <dt className="text-slate-500">Hiring for</dt><dd className="text-emerald-800">{c.hiringRoles.join(", ") || "—"}</dd>
            <dt className="text-slate-500">Jobs in</dt><dd>{c.jobLocations.join(", ") || "Anywhere"}</dd>
            <dt className="text-slate-500">Signal</dt><dd>{c.minOpenJobs ? `${c.minOpenJobs}+ open roles` : "Any number of roles"}{c.postedWithinDays ? `, posted in last ${c.postedWithinDays} days` : ""}</dd>
            <dt className="text-slate-500">Contact</dt><dd>{c.titles.join(", ")}</dd>
            <dt className="text-slate-500">Company</dt><dd>{[...c.locations, ...c.employeeRanges.map((r) => (EMPLOYEE_RANGES.find((x) => x.value === r)?.label ?? r) + " emp."), ...c.industries].join(" · ")}</dd>
          </dl>
        </div>
        <div className="card p-4">
          <h2 className="mb-2 text-sm font-semibold">Where prospects are</h2>
          {atStep.map((x) => (
            <div key={x.name} className="my-1.5 grid grid-cols-[9rem,1fr,2rem] items-center gap-2 text-xs">
              <span className="truncate">{x.name}</span>
              <div className="h-4 overflow-hidden rounded bg-slate-100"><div className="h-full rounded-r bg-brand-500" style={{ width: `${(x.n / max) * 100}%` }} /></div>
              <span className="text-right tabular-nums">{x.n}</span>
            </div>
          ))}
        </div>
      </div>
      <h2 className="mb-2 text-sm font-semibold">Prospects ({total})</h2>
      <ProspectTable rows={rows} totalSteps={steps.length} showList={false} />
    </>
  );
}
