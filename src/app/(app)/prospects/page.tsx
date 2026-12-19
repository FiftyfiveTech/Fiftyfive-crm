import Link from "next/link";
import { and, asc, eq } from "drizzle-orm";
import { db, schema } from "@/db";
import { requireUser } from "@/lib/auth";
import { listProspects, stepsFor } from "@/lib/services/inside-sales";
import { PageHeader } from "@/components/ui";
import { ProspectTable } from "@/components/ProspectTable";
import { ProspectFilters } from "@/components/ProspectFilters";
import { UploadProspects } from "@/components/UploadProspects";
import type { ProspectStatus } from "@/db/schema";

export default async function ProspectsPage({ searchParams }: { searchParams: { list?: string; status?: string; q?: string; owner?: string; page?: string } }) {
  const me = await requireUser();
  const page = Math.max(1, Number(searchParams.page) || 1);
  const status = schema.prospectStatusEnum.enumValues.includes(searchParams.status as ProspectStatus) ? (searchParams.status as ProspectStatus) : undefined;
  const [lists, { rows, total }, steps] = await Promise.all([
    db.query.icpLists.findMany({ where: and(eq(schema.icpLists.workspace, me.workspace)), columns: { id: true, name: true }, orderBy: asc(schema.icpLists.name) }),
    listProspects({ workspace: me.workspace, listId: searchParams.list || undefined, status, q: searchParams.q, ownerId: searchParams.owner === "me" ? me.id : undefined, limit: 50, offset: (page - 1) * 50 }),
    stepsFor(null, me.workspace),
  ]);
  const pages = Math.max(1, Math.ceil(total / 50));
  const qs = (p: number) => `?${new URLSearchParams({ ...Object.fromEntries(Object.entries(searchParams).filter(([, v]) => v)), page: String(p) })}`;
  return (
    <>
      <PageHeader
        title="Prospects"
        subtitle={`${total} prospects across ${lists.length} ICP lists`}
        actions={lists.length ? <UploadProspects lists={lists} defaultListId={searchParams.list} /> : undefined}
      />
      <ProspectFilters lists={lists} />
      <ProspectTable rows={rows} totalSteps={steps.length} />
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
