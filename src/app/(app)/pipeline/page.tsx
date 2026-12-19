import { requireUser } from "@/lib/auth";
import { boardLeads, listUsers } from "@/lib/queries";
import { filtersFromParams } from "@/lib/params";
import { FilterBar } from "@/components/FilterBar";
import { PageHeader } from "@/components/ui";
import { PipelineBoard } from "@/components/PipelineBoard";
import { OPEN_STAGES, formatUSD, stageProbability } from "@/lib/constants";

export default async function PipelinePage({ searchParams }: { searchParams: Record<string, string | string[] | undefined> }) {
  const me = await requireUser();
  const { stage: _ignored, ...filters } = filtersFromParams(searchParams, me.id, me.workspace);
  const [leads, users] = await Promise.all([boardLeads(filters), listUsers()]);
  const open = leads.filter((l) => OPEN_STAGES.includes(l.stage));
  const openValue = open.reduce((a, l) => a + (l.dealValue ?? 0), 0);
  const weighted = open.reduce((a, l) => a + (l.dealValue ?? 0) * stageProbability(l.stage), 0);
  return (
    <>
      <PageHeader
        title="Pipeline"
        subtitle={`${open.length} open deals · ${formatUSD(openValue)} open · ${formatUSD(Math.round(weighted))} weighted`}
      />
      <FilterBar users={users} show={{ search: true, region: true, service: true, owner: true }} />
      <p className="mb-3 text-xs text-slate-500">Drag a card to another column to change its stage. Every move is logged on the lead.</p>
      <PipelineBoard leads={leads} />
    </>
  );
}
