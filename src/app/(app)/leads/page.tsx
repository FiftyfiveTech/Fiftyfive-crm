import Link from "next/link";
import { Plus } from "lucide-react";
import { requireUser } from "@/lib/auth";
import { listLeads, listUsers } from "@/lib/queries";
import { filtersFromParams } from "@/lib/params";
import { FilterBar } from "@/components/FilterBar";
import { Empty, PageHeader } from "@/components/ui";
import { LeadTable } from "@/components/LeadTable";
import { formatUSD, fullName, regionLabel, serviceLabel } from "@/lib/constants";

type SP = Record<string, string | string[] | undefined>;

export default async function LeadsPage({ searchParams }: { searchParams: SP }) {
  const me = await requireUser();
  const filters = filtersFromParams(searchParams, me.id, me.workspace);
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
        <LeadTable
          meId={me.id}
          isAdmin={me.role === "ADMIN"}
          rows={rows.map((l) => ({
            id: l.id, name: fullName(l), sub: l.title ?? l.email ?? "", company: l.companyName ?? null, stage: l.stage,
            region: regionLabel(l.region).split(" (")[0], service: serviceLabel(l.serviceLine), value: formatUSD(l.dealValue),
            ownerId: l.ownerId ?? null, ownerName: l.ownerName ?? null, nextTask: l.nextTask ? new Date(l.nextTask).toISOString() : null,
          }))}
        />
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
