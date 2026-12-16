import Link from "next/link";
import { format, isPast } from "date-fns";
import { Plus } from "lucide-react";
import { requireUser } from "@/lib/auth";
import { listLeads, listUsers } from "@/lib/queries";
import { filtersFromParams } from "@/lib/params";
import { FilterBar } from "@/components/FilterBar";
import { Empty, PageHeader, StageBadge } from "@/components/ui";
import { formatUSD, fullName, regionLabel, serviceLabel } from "@/lib/constants";

type SP = Record<string, string | string[] | undefined>;

export default async function LeadsPage({ searchParams }: { searchParams: SP }) {
  const me = await requireUser();
  const filters = filtersFromParams(searchParams, me.id);
  const page = Math.max(1, Number(searchParams.page) || 1);
  const [{ rows, total }, users] = await Promise.all([listLeads(filters, page), listUsers()]);
  const pages = Math.max(1, Math.ceil(total / 50));
  const qs = (p: number) => {
    const s = new URLSearchParams(Object.entries(searchParams).flatMap(([k, v]) => (typeof v === "string" ? [[k, v]] : [])));
    s.set("page", String(p));
    return `?${s}`;
  };

  return (
    <>
      <PageHeader
        title="Leads"
        subtitle={`${total} lead${total === 1 ? "" : "s"}`}
        actions={
          <>
            <Link href="/import" className="btn-secondary">Import</Link>
            <Link href="/leads/new" className="btn-primary"><Plus size={16} /> New lead</Link>
          </>
        }
      />
      <FilterBar users={users} show={{ search: true, stage: true, region: true, service: true, source: true, owner: true }} />
      {rows.length === 0 ? (
        <Empty>No leads match. <Link href="/leads/new" className="text-brand-600 underline">Add one</Link> or <Link href="/import" className="text-brand-600 underline">import from Apollo</Link>.</Empty>
      ) : (
        <div className="card overflow-x-auto">
          <table className="w-full min-w-[900px]">
            <thead className="border-b border-[#E7E9F0] bg-[#F6F7FB]">
              <tr>
                <th className="th">Lead</th>
                <th className="th">Company</th>
                <th className="th">Stage</th>
                <th className="th">Region</th>
                <th className="th">Service</th>
                <th className="th text-right">Value</th>
                <th className="th">Owner</th>
                <th className="th">Next follow-up</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#EEF0F4]">
              {rows.map((l) => (
                <tr key={l.id} className="hover:bg-[#F6F7FB]">
                  <td className="td">
                    <Link href={`/leads/${l.id}`} className="font-medium text-slate-900 hover:text-brand-600">{fullName(l)}</Link>
                    <div className="text-xs text-slate-500">{l.title ?? l.email ?? ""}</div>
                  </td>
                  <td className="td">{l.companyName ?? "—"}</td>
                  <td className="td"><StageBadge stage={l.stage} /></td>
                  <td className="td text-slate-600">{regionLabel(l.region).split(" (")[0]}</td>
                  <td className="td text-slate-600">{serviceLabel(l.serviceLine)}</td>
                  <td className="td text-right tabular-nums">{formatUSD(l.dealValue)}</td>
                  <td className="td text-slate-600">{l.ownerName ?? <span className="text-slate-400">Unassigned</span>}</td>
                  <td className="td">
                    {l.nextTask ? (
                      <span className={isPast(new Date(l.nextTask)) ? "font-medium text-red-700" : "text-slate-600"}>
                        {format(new Date(l.nextTask), "d MMM")}{isPast(new Date(l.nextTask)) ? " · overdue" : ""}
                      </span>
                    ) : (
                      <span className="text-slate-400">None</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {pages > 1 && (
        <div className="mt-4 flex items-center justify-end gap-2 text-sm">
          {page > 1 && <Link className="btn-secondary" href={qs(page - 1)}>Previous</Link>}
          <span className="text-slate-500">Page {page} of {pages}</span>
          {page < pages && <Link className="btn-secondary" href={qs(page + 1)}>Next</Link>}
        </div>
      )}
    </>
  );
}
