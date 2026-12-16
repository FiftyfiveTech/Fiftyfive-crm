"use client";

import { useState, useTransition } from "react";
import { checkInboundNow, disconnectMailbox, removeMailbox, runWorkerNow, toggleInboundSource, updateMailbox } from "@/lib/inside-actions";

const TZ = ["Asia/Dubai", "Asia/Qatar", "Asia/Riyadh", "Asia/Kolkata", "Europe/Stockholm", "Europe/London", "America/New_York", "America/Chicago", "America/Los_Angeles"];

export function MailboxRow({ mb }: { mb: { id: string; provider: string; email: string; status: string; autoSend: boolean; dailyCap: number; sendWindowStart: number; sendWindowEnd: number; timezone: string; lastError: string | null; lastSyncAt: string | null } }) {
  const [pending, start] = useTransition();
  const save = (patch: Parameters<typeof updateMailbox>[1]) => start(() => updateMailbox(mb.id, patch));
  return (
    <div className={`rounded-lg border p-4 ${pending ? "opacity-60" : ""} ${mb.status === "CONNECTED" ? "border-[#E7E9F0]" : "border-red-200 bg-red-50/40"}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="font-medium">{mb.email}</div>
          <div className="text-xs text-slate-500">
            {mb.provider === "GOOGLE" ? "Gmail / Google Workspace" : "Outlook / Microsoft 365"} · {mb.status === "CONNECTED" ? "Connected" : mb.status === "NEEDS_RECONNECT" ? "Needs reconnect" : "Disconnected"}
            {mb.lastSyncAt ? ` · checked for replies ${new Date(mb.lastSyncAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}` : ""}
          </div>
          {mb.lastError && mb.status !== "CONNECTED" && <div className="text-xs text-red-700">{mb.lastError}</div>}
        </div>
        <div className="flex gap-2">
          {mb.status !== "CONNECTED" && <a className="btn-primary" href={`/api/mail/${mb.provider === "GOOGLE" ? "google" : "microsoft"}/start`}>Reconnect</a>}
          {mb.status !== "DISCONNECTED" && <button className="btn-danger" onClick={() => { if (confirm("Disconnect this mailbox? Sending stops until you reconnect.")) start(() => disconnectMailbox(mb.id)); }}>Disconnect</button>}
          {mb.status === "DISCONNECTED" && <button className="btn-danger" onClick={() => { if (confirm(`Remove ${mb.email}? It disappears from the CRM as if it was never connected. Unsent drafts and any inbound-lead source on this inbox are deleted too. Emails already sent stay in each prospect's history.`)) start(() => removeMailbox(mb.id)); }}>Remove</button>}
        </div>
      </div>
      {mb.status !== "DISCONNECTED" && (
        <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <label className="label">Sending mode</label>
            <select className="input" value={mb.autoSend ? "auto" : "review"} onChange={(e) => save({ autoSend: e.target.value === "auto" })}>
              <option value="review">Review drafts before sending</option>
              <option value="auto">Send automatically</option>
            </select>
          </div>
          <div><label className="label">Max new emails per day</label><input className="input" type="number" min={1} max={300} defaultValue={mb.dailyCap} onBlur={(e) => save({ dailyCap: Number(e.target.value) })} /></div>
          <div>
            <label className="label">Sending window</label>
            <div className="flex items-center gap-1">
              <input className="input" type="number" min={0} max={23} defaultValue={mb.sendWindowStart} onBlur={(e) => save({ sendWindowStart: Number(e.target.value) })} aria-label="Start hour" />
              <span className="text-slate-400">–</span>
              <input className="input" type="number" min={1} max={24} defaultValue={mb.sendWindowEnd} onBlur={(e) => save({ sendWindowEnd: Number(e.target.value) })} aria-label="End hour" />
            </div>
          </div>
          <div>
            <label className="label">Time zone (Mon–Fri only)</label>
            <select className="input" value={mb.timezone} onChange={(e) => save({ timezone: e.target.value })}>{TZ.map((t) => <option key={t}>{t}</option>)}</select>
          </div>
        </div>
      )}
    </div>
  );
}

export function InboundToggle({ id, active }: { id: string; active: boolean }) {
  const [pending, start] = useTransition();
  return <button className="btn-secondary" disabled={pending} onClick={() => start(() => toggleInboundSource(id, !active))}>{active ? "Pause" : "Resume"}</button>;
}

export function CheckInboundButton() {
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<string | null>(null);
  return (
    <span className="inline-flex items-center gap-2">
      <button className="btn-secondary" disabled={pending} onClick={() => start(async () => { const r = await checkInboundNow(); setMsg(`${r.created} new lead(s)${r.errors.length ? ` · ${r.errors[0]}` : ""}`); })}>{pending ? "Checking…" : "Check now"}</button>
      {msg && <span className="text-xs text-slate-600">{msg}</span>}
    </span>
  );
}

export function RunWorkerButton() {
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<string | null>(null);
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <button className="btn-secondary" disabled={pending} onClick={() => start(async () => {
        const r = await runWorkerNow();
        setMsg(`Drafts ${r.drafts} · sent ${r.send.sent} · replies ${r.sync.replies} · bounces ${r.sync.bounces} · refilled ${r.refill.imported} · inbound ${r.inbound.created}`);
      })}>{pending ? "Running…" : "Run background jobs now"}</button>
      {msg && <span className="text-xs text-slate-600">{msg}</span>}
    </span>
  );
}
