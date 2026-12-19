import Link from "next/link";
import { asc, eq } from "drizzle-orm";
import { db, schema } from "@/db";
import { requireUser } from "@/lib/auth";
import { listProspects, stepsFor } from "@/lib/services/inside-sales";
import { PageHeader } from "@/components/ui";
import { ProspectTable } from "@/components/ProspectTable";
import { MARKETING_WAIT_DAYS, WORKSPACE_INFO } from "@/lib/constants";

/** Step 5: people who went through all 4 steps without replying. Kept for future campaigns; export or restart outreach. */
export default async function MarketingPage({ searchParams }: { searchParams: { list?: string; q?: string; page?: string } }) {
  const me = await requireUser();
  const page = Math.max(1, Number(searchParams.page) || 1);
  const [lists, { rows, total }, steps] = await Promise.all([
    db.query.icpLists.findMany({ where: eq(schema.icpLists.workspace, me.workspace), columns: { id: true, name: true }, orderBy: asc(schema.icpLists.name) }),
    listProspects({ workspace: me.workspace, status: "MARKETING", listId: searchParams.list || undefined, q: searchParams.q, limit: 100, offset: (page - 1) * 100 }),
    stepsFor(null, me.workspace),
  ]);
  const pages = Math.max(1, Math.ceil(total / 100));
  const exportHref = `/api/export/marketing${searchParams.list ? `?list=${searchParams.list}` : ""}`;
  const qs = (p: number) => `?${new URLSearchParams({ ...Object.fromEntries(Object.entries(searchParams).filter(([, v]) => v)), page: String(p) })}`;
  return (
    <>
      <PageHeader
        title="Marketing list"
        subtitle={`${WORKSPACE_INFO[me.workspace].full} · people who went through all 4 steps and didn't reply within ${MARKETING_WAIT_DAYS} days. Added automatically, kept for newsletters, events and future campaigns.`}
        actions={<a className="btn-secondary" href={exportHref}>Export CSV ({total})</a>}
      />
      <form className="mb-4 flex flex-wrap gap-2">
        <input className="input w-64" name="q" defaultValue={searchParams.q} placeholder="Search name, company, email…" aria-label="Search" />
        <select className="input w-auto" name="list" defaultValue={searchParams.list ?? ""} aria-label="ICP list">
          <option value="">ICP list: all</option>
          {lists.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
        </select>
        <button className="btn-secondary">Filter</button>
      </form>
      <ProspectTable rows={rows} totalSteps={steps.length} marketing />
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
