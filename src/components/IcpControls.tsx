"use client";

import { useState, useTransition } from "react";
import { refillNow, toggleIcp } from "@/lib/inside-actions";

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
        setMsg(r.ok ? `Added ${r.result.imported}, skipped ${r.result.skipped}${r.result.errors.length ? ` · ${r.result.errors[0]}` : ""}` : r.error);
      })}>{pending ? "Pulling…" : `Pull ${dailyLimit} more from Apollo`}</button>
      {msg && <span className="w-full text-right text-xs text-slate-600">{msg}</span>}
    </div>
  );
}
