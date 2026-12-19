"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { format, isPast } from "date-fns";
import type { Stage } from "@/db/schema";
import { StageBadge } from "@/components/ui";
import { bulkDeleteLeads } from "@/lib/actions";

type Row = { id: string; name: string; sub: string; company: string | null; stage: Stage; region: string; service: string; value: string; ownerId: string | null; ownerName: string | null; nextTask: string | null };

/** Leads list with select + bulk delete (owner or admin; everything else stays as it was). */
export function LeadTable({ rows, meId, isAdmin }: { rows: Row[]; meId: string; isAdmin: boolean }) {
  const router = useRouter();
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [confirm, setConfirm] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();
  const canDelete = (r: Row) => isAdmin || r.ownerId === meId;
  const deletable = rows.filter(canDelete);
  const all = deletable.length > 0 && deletable.every((r) => sel.has(r.id));
  const toggle = (id: string) => setSel((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });

  return (
    <>
      {msg && <p className={msg.ok ? "mb-3 text-sm text-emerald-700" : "mb-3 text-sm text-red-700"} role="status">{msg.text}</p>}
      {sel.size > 0 && (
        <div className="mb-3 flex flex-wrap items-center gap-3 rounded-xl border border-[#E7E9F0] bg-white p-3 text-sm">
          <b>{sel.size} selected</b>
          <button className="btn-danger" onClick={() => setConfirm(true)}>Delete</button>
          <button className="btn-ghost" onClick={() => setSel(new Set())}>Clear</button>
        </div>
      )}
      <div className="card overflow-x-auto">
        <table className="w-full min-w-[940px]">
          <thead className="border-b border-[#E7E9F0] bg-[#F6F7FB]">
            <tr>
              <th className="th w-8"><input type="checkbox" aria-label="Select all leads you can delete" checked={all} disabled={!deletable.length} onChange={() => setSel(all ? new Set() : new Set(deletable.map((r) => r.id)))} /></th>
              <th className="th">Lead</th><th className="th">Company</th><th className="th">Stage</th><th className="th">Region</th><th className="th">Service</th>
              <th className="th text-right">Value</th><th className="th">Owner</th><th className="th">Next follow-up</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#EEF0F4]">
            {rows.map((l) => (
              <tr key={l.id} className="hover:bg-[#F6F7FB]">
                <td className="td"><input type="checkbox" aria-label={`Select ${l.name}`} disabled={!canDelete(l)} title={canDelete(l) ? undefined : "Only the owner or an admin can delete"} checked={sel.has(l.id)} onChange={() => toggle(l.id)} /></td>
                <td className="td">
                  <Link href={`/leads/${l.id}`} className="font-medium text-slate-900 hover:text-brand-600">{l.name}</Link>
                  <div className="text-xs text-slate-500">{l.sub}</div>
                </td>
                <td className="td">{l.company ?? "—"}</td>
                <td className="td"><StageBadge stage={l.stage} /></td>
                <td className="td text-slate-600">{l.region}</td>
                <td className="td text-slate-600">{l.service}</td>
                <td className="td text-right tabular-nums">{l.value}</td>
                <td className="td text-slate-600">{l.ownerName ?? <span className="text-slate-400">Unassigned</span>}</td>
                <td className="td">
                  {l.nextTask ? (
                    <span className={isPast(new Date(l.nextTask)) ? "font-medium text-red-700" : "text-slate-600"}>
                      {format(new Date(l.nextTask), "d MMM")}{isPast(new Date(l.nextTask)) ? " · overdue" : ""}
                    </span>
                  ) : <span className="text-slate-400">None</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {confirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4" onClick={(e) => e.target === e.currentTarget && setConfirm(false)}>
          <div className="card w-full max-w-md p-5" role="dialog" aria-modal="true" aria-label="Confirm delete">
            <h2 className="text-lg font-semibold">Delete {sel.size} lead{sel.size === 1 ? "" : "s"}?</h2>
            <p className="mt-2 text-sm">Their activity history and follow-ups are deleted too. Emails already sent stay in your mailbox. This can&apos;t be undone.</p>
            <div className="mt-4 flex justify-end gap-2">
              <button className="btn-secondary" onClick={() => setConfirm(false)}>Cancel</button>
              <button
                className="btn bg-red-600 text-white hover:bg-red-700"
                disabled={pending}
                onClick={() => start(async () => {
                  const r = await bulkDeleteLeads(Array.from(sel));
                  setConfirm(false);
                  if (!r.ok) return setMsg({ ok: false, text: r.error });
                  setSel(new Set());
                  setMsg({ ok: true, text: `Deleted ${r.deleted} lead${r.deleted === 1 ? "" : "s"}${r.skipped ? ` · ${r.skipped} skipped (not yours)` : ""}.` });
                  router.refresh();
                })}
              >
                {pending ? "Deleting…" : "Delete"}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
