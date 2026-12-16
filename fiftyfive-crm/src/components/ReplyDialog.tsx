"use client";

import { useState, useTransition } from "react";
import clsx from "clsx";
import { saveReply } from "@/lib/inside-actions";
import { REPLY_OUTCOMES, type ReplyOutcome } from "@/lib/constants";

export function ReplyButton({ prospectId, name, defaultNote = "", label = "Got a reply", className = "btn bg-emerald-600 text-white hover:bg-emerald-700" }: {
  prospectId: string; name: string; defaultNote?: string; label?: string; className?: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button className={className} onClick={() => setOpen(true)}>{label}</button>
      {open && <ReplyDialog prospectId={prospectId} name={name} defaultNote={defaultNote} onClose={() => setOpen(false)} />}
    </>
  );
}

function ReplyDialog({ prospectId, name, defaultNote, onClose }: { prospectId: string; name: string; defaultNote: string; onClose: () => void }) {
  const [outcome, setOutcome] = useState<ReplyOutcome>("INTERESTED");
  const [note, setNote] = useState(defaultNote);
  const [channel, setChannel] = useState<"EMAIL" | "LINKEDIN" | "CALL">("EMAIL");
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="card max-h-[90vh] w-full max-w-lg overflow-auto p-5" role="dialog" aria-label={`Reply from ${name}`}>
        <h2 className="text-lg font-semibold">{name} replied</h2>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <div>
            <label className="label">Replied on</label>
            <select className="input" value={channel} onChange={(e) => setChannel(e.target.value as typeof channel)}>
              <option value="EMAIL">Email</option><option value="LINKEDIN">LinkedIn</option><option value="CALL">Phone</option>
            </select>
          </div>
          <div>
            <label className="label">Est. deal value (USD)</label>
            <input className="input" type="number" min={0} value={value} onChange={(e) => setValue(e.target.value)} placeholder="optional" />
          </div>
        </div>
        <label className="label mt-3">What did they say?</label>
        <textarea className="input" rows={3} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Interested, asked for 2 Java profiles" />
        <div className="mt-3 grid gap-2">
          {REPLY_OUTCOMES.map((o) => (
            <label key={o.value} className={clsx("flex cursor-pointer items-start gap-3 rounded-lg border p-3", outcome === o.value ? "border-brand-500 bg-brand-50" : "border-[#E7E9F0]")}>
              <input type="radio" name="outcome" checked={outcome === o.value} onChange={() => setOutcome(o.value)} className="mt-1" />
              <span><span className="block text-sm font-medium">{o.label}</span><span className="text-xs text-slate-500">{o.hint}</span></span>
            </label>
          ))}
        </div>
        {error && <p className="mt-2 text-sm text-red-600">{error}</p>}
        <div className="mt-4 flex justify-end gap-2">
          <button className="btn-secondary" onClick={onClose}>Cancel</button>
          <button
            className="btn-primary"
            disabled={pending}
            onClick={() =>
              start(async () => {
                const r = await saveReply(prospectId, { outcome, note, channel, dealValue: value ? Number(value) : null });
                if (r && !r.ok) setError(r.error);
                else onClose();
              })
            }
          >
            {pending ? "Saving…" : outcome === "INTERESTED" || outcome === "MEETING" ? "Convert to lead" : "Save"}
          </button>
        </div>
      </div>
    </div>
  );
}
