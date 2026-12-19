"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import { format, isBefore, startOfToday, endOfToday } from "date-fns";
import type { HiringSignal, ProspectStatus } from "@/db/schema";
import { deleteProspects, restartProspect } from "@/lib/inside-actions";
import { ProspectStatusBadge, SignalBadge, StepDots } from "./inside";

export type ProspectRow = {
  id: string; firstName: string; lastName: string | null; title: string | null; email: string | null; city: string | null;
  status: ProspectStatus; currentStep: number; nextDueAt: Date | null; hiringSignal: HiringSignal | null; replySummary: string | null;
  emailDoneAt?: Date | null; linkedinDoneAt?: Date | null; linkedinUrl?: string | null; updatedAt?: Date;
  leadId: string | null; company: string | null; listId: string; listName: string; owner: string | null;
};

/** Prospects with checkboxes: select some (or all) and delete them, after a confirmation. */
export function ProspectTable({ rows, totalSteps, showList = true, marketing = false }: { rows: ProspectRow[]; totalSteps: number; showList?: boolean; marketing?: boolean }) {
  const router = useRouter();
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [confirm, setConfirm] = useState<string[] | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();
  const all = rows.length > 0 && rows.every((r) => sel.has(r.id));
  const toggle = (id: string, on: boolean) => setSel((s) => { const n = new Set(s); on ? n.add(id) : n.delete(id); return n; });
  const nameOf = (id: string) => { const r = rows.find((x) => x.id === id); return r ? [r.firstName, r.lastName].filter(Boolean).join(" ") : ""; };

  return (
    <>
      {msg && <p className={clsx("mb-3 rounded-lg border px-3 py-2 text-sm", msg.ok ? "border-emerald-200 bg-emerald-50 text-emerald-900" : "border-red-200 bg-red-50 text-red-800")} role="status">{msg.text}</p>}
      {sel.size > 0 && (
        <div className="mb-3 flex items-center gap-2.5 rounded-xl border border-[#E7E9F0] bg-white px-3.5 py-2.5">
          <b className="mr-auto text-sm">{sel.size} selected</b>
          <button className="btn-secondary" onClick={() => setSel(new Set())}>Clear</button>
          <button className="btn-danger" onClick={() => setConfirm([...sel])}>Delete {sel.size}</button>
        </div>
      )}
      <div className="card overflow-x-auto">
        <table className="w-full min-w-[980px]">
          <thead className="border-b border-[#E7E9F0] bg-[#F6F7FB]">
            <tr>
              <th className="th w-9"><input type="checkbox" aria-label="Select all" checked={all} onChange={(e) => setSel(e.target.checked ? new Set(rows.map((r) => r.id)) : new Set())} /></th>
              <th className="th">Prospect</th><th className="th">Company & hiring signal</th>{showList && <th className="th">ICP list</th>}
              <th className="th">Status</th><th className="th">{marketing ? "LinkedIn" : "Sequence"}</th><th className="th">{marketing ? "Added" : "Next touch"}</th><th className="th">Owner</th>
              {marketing && <th className="th" />}
            </tr>
          </thead>
          <tbody className="divide-y divide-[#EEF0F4]">
            {rows.length === 0 && <tr><td colSpan={9} className="td py-10 text-center text-slate-500">{marketing ? "No one in the Marketing list yet." : "No prospects match."}</td></tr>}
            {rows.map((p) => {
              const overdue = p.nextDueAt && isBefore(p.nextDueAt, startOfToday());
              return (
                <tr key={p.id} className={clsx("hover:bg-[#F6F7FB]", sel.has(p.id) && "bg-[#F3F6FF]")}>
                  <td className="td"><input type="checkbox" aria-label={`Select ${nameOf(p.id)}`} checked={sel.has(p.id)} onChange={(e) => toggle(p.id, e.target.checked)} /></td>
                  <td className="td"><Link href={`/prospects/${p.id}`} className="font-medium hover:text-brand-600">{[p.firstName, p.lastName].filter(Boolean).join(" ")}</Link><div className="text-xs text-slate-500">{p.title}</div>{marketing && <div className="text-xs text-slate-500">{p.email}</div>}</td>
                  <td className="td">{p.company}<div className="text-xs text-slate-500">{p.city}</div><SignalBadge signal={p.hiringSignal} /></td>
                  {showList && <td className="td"><Link href={`/icp/${p.listId}`} className="text-brand-600 hover:underline">{p.listName}</Link></td>}
                  <td className="td">
                    <ProspectStatusBadge status={p.status} />
                    {p.leadId && <Link href={`/leads/${p.leadId}`} className="ml-2 text-xs text-brand-600 hover:underline">Open lead</Link>}
                    {p.replySummary && !["ACTIVE", "FINISHED", "MARKETING"].includes(p.status) && <div className="mt-0.5 max-w-xs truncate text-xs text-slate-500" title={p.replySummary}>{p.replySummary}</div>}
                  </td>
                  <td className="td">
                    {marketing ? (
                      p.linkedinUrl ? <a href={p.linkedinUrl} target="_blank" rel="noreferrer" className="text-sm text-brand-600 hover:underline">Profile ↗</a> : <span className="text-slate-400">—</span>
                    ) : (
                      <>
                        <StepDots total={totalSteps} current={p.currentStep} active={p.status === "ACTIVE"} />
                        <div className="text-xs text-slate-500">
                          {p.status === "MARKETING" ? "Step 5 · Marketing" : p.status === "FINISHED" ? `${totalSteps}/${totalSteps} · waiting for reply` : `Step ${Math.min(p.currentStep + 1, totalSteps)}/${totalSteps}${p.status === "ACTIVE" ? ` · ${p.emailDoneAt ? "✓" : "○"} email ${p.linkedinDoneAt ? "✓" : "○"} LinkedIn` : ""}`}
                        </div>
                      </>
                    )}
                  </td>
                  <td className="td text-sm">
                    {marketing ? (
                      <span className="text-slate-600">{p.updatedAt ? format(p.updatedAt, "d MMM yyyy") : "—"}</span>
                    ) : p.status === "ACTIVE" && p.nextDueAt ? (
                      <span className={overdue ? "font-medium text-red-700" : "text-slate-600"}>{overdue ? "Overdue" : p.nextDueAt <= endOfToday() ? "Today" : format(p.nextDueAt, "EEE d MMM")}</span>
                    ) : <span className="text-slate-400">—</span>}
                  </td>
                  <td className="td text-sm text-slate-600">{p.owner}</td>
                  {marketing && (
                    <td className="td text-right">
                      <button
                        className="btn-secondary"
                        disabled={pending}
                        onClick={() => start(async () => {
                          const r = await restartProspect(p.id);
                          setMsg({ ok: r.ok, text: r.ok ? `${nameOf(p.id)} is back in step 1 today` : r.error });
                          router.refresh();
                        })}
                      >
                        Restart outreach
                      </button>
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {confirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4" onClick={(e) => e.target === e.currentTarget && setConfirm(null)}>
          <div className="card w-full max-w-md p-5" role="dialog" aria-modal="true" aria-label="Confirm delete">
            <h2 className="text-lg font-semibold">Delete {confirm.length === 1 ? nameOf(confirm[0]) : `${confirm.length} prospects`}?</h2>
            <p className="mt-2 text-sm">This removes {confirm.length === 1 ? "it" : "them"} from the CRM with {confirm.length === 1 ? "its" : "their"} activity history and sequence progress. Emails already sent stay in your mailbox. This can&apos;t be undone.</p>
            <p className="mt-2 text-xs text-slate-500">Only the owner or an admin can delete. Claude can&apos;t delete anything.</p>
            <div className="mt-4 flex justify-end gap-2">
              <button className="btn-secondary" onClick={() => setConfirm(null)}>Cancel</button>
              <button
                className="btn bg-red-600 text-white hover:bg-red-700"
                disabled={pending}
                onClick={() => start(async () => {
                  const r = await deleteProspects(confirm);
                  setConfirm(null);
                  if (r.ok) setSel(new Set());
                  setMsg({ ok: r.ok, text: r.ok ? `Deleted ${r.deleted} prospect${r.deleted === 1 ? "" : "s"}` : r.error });
                  router.refresh();
                })}
              >
                {pending ? "Deleting…" : `Delete ${confirm.length === 1 ? "prospect" : `${confirm.length} prospects`}`}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
