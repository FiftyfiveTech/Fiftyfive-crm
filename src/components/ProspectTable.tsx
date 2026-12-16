import Link from "next/link";
import { format, isBefore, startOfToday, endOfToday } from "date-fns";
import type { HiringSignal, ProspectStatus } from "@/db/schema";
import { ProspectStatusBadge, SignalBadge, StepDots } from "./inside";

export type ProspectRow = {
  id: string; firstName: string; lastName: string | null; title: string | null; email: string | null; city: string | null;
  status: ProspectStatus; currentStep: number; nextDueAt: Date | null; hiringSignal: HiringSignal | null; replySummary: string | null;
  leadId: string | null; company: string | null; listId: string; listName: string; owner: string | null;
};

export function ProspectTable({ rows, totalSteps, showList = true }: { rows: ProspectRow[]; totalSteps: number; showList?: boolean }) {
  return (
    <div className="card overflow-x-auto">
      <table className="w-full min-w-[960px]">
        <thead className="border-b border-[#E7E9F0] bg-[#F6F7FB]">
          <tr>
            <th className="th">Prospect</th><th className="th">Company & hiring signal</th>{showList && <th className="th">ICP list</th>}
            <th className="th">Status</th><th className="th">Sequence</th><th className="th">Next touch</th><th className="th">Owner</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-[#EEF0F4]">
          {rows.length === 0 && <tr><td colSpan={7} className="td py-10 text-center text-slate-500">No prospects match.</td></tr>}
          {rows.map((p) => {
            const overdue = p.nextDueAt && isBefore(p.nextDueAt, startOfToday());
            return (
              <tr key={p.id} className="hover:bg-[#F6F7FB]">
                <td className="td"><Link href={`/prospects/${p.id}`} className="font-medium hover:text-brand-600">{[p.firstName, p.lastName].filter(Boolean).join(" ")}</Link><div className="text-xs text-slate-500">{p.title}</div></td>
                <td className="td">{p.company}<div className="text-xs text-slate-500">{p.city}</div><SignalBadge signal={p.hiringSignal} /></td>
                {showList && <td className="td"><Link href={`/icp/${p.listId}`} className="text-brand-600 hover:underline">{p.listName}</Link></td>}
                <td className="td">
                  <ProspectStatusBadge status={p.status} />
                  {p.leadId && <Link href={`/leads/${p.leadId}`} className="ml-2 text-xs text-brand-600 hover:underline">Open lead</Link>}
                  {p.replySummary && p.status !== "ACTIVE" && <div className="mt-0.5 max-w-xs truncate text-xs text-slate-500" title={p.replySummary}>{p.replySummary}</div>}
                </td>
                <td className="td"><StepDots total={totalSteps} current={p.currentStep} active={p.status === "ACTIVE"} /><div className="text-xs text-slate-500">{Math.min(p.currentStep, totalSteps)}/{totalSteps} done</div></td>
                <td className="td text-sm">
                  {p.status === "ACTIVE" && p.nextDueAt ? (
                    <span className={overdue ? "font-medium text-red-700" : "text-slate-600"}>{overdue ? "Overdue" : p.nextDueAt <= endOfToday() ? "Today" : format(p.nextDueAt, "EEE d MMM")}</span>
                  ) : <span className="text-slate-400">—</span>}
                </td>
                <td className="td text-sm text-slate-600">{p.owner}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
