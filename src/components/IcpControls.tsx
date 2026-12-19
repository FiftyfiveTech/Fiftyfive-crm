"use client";

import { useState, useTransition } from "react";
import { refillNow, toggleIcp } from "@/lib/inside-actions";

function importSummary(r: { imported: number; skipped: number; notVerified: number; noLinkedin: number; errors: string[] }) {
  const parts = [`Added ${r.imported}`];
  if (r.skipped) parts.push(`${r.skipped} already in the CRM`);
  if (r.notVerified) parts.push(`${r.notVerified} left out: no verified email`);
  if (r.noLinkedin) parts.push(`${r.noLinkedin} left out: no LinkedIn profile`);
  if (r.errors.length) parts.push(r.errors[0]);
  return parts.join(" · ");
}

export function IcpControls({ listId, active, autoRefill, dailyLimit }: { listId: string; active: boolean; autoRefill: boolean; dailyLimit: number }) {
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<string | null>(null);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <label className="flex items-center gap-1.5 text-sm text-slate-600">
        <input type="checkbox" checked={autoRefill} onChange={(e) => start(() => toggleIcp(listId, "autoRefill", e.target.checked))} /> Daily refill
      </label>
      <button className="btn-secondary" disabled={pending} onClick={() => start(() => toggleIcp(listId, "active", !active))}>{active ? "Pause list" : "Resume list"}</button>
      <button className="btn-primary" disabled={pending} onClick={() => start(async () => {
        const r = await refillNow(listId);
        setMsg(r.ok ? importSummary(r.result) : r.error);
      })}>{pending ? "Pulling…" : `Pull ${dailyLimit} more from Apollo`}</button>
      {msg && <span className="w-full text-right text-xs text-slate-600">{msg}</span>}
    </div>
  );
}
