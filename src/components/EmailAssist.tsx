"use client";

import { useEffect, useState } from "react";

type Suggestion = { label: string; why: string; subject: string | null; body: string };

/**
 * Write with Claude: Claude reads the prospect's ICP list, role, company, hiring signal and step, and suggests
 * three emails. Or the rep tells Claude how to change their own draft. "Use this" puts the email in the draft;
 * nothing is sent until the rep clicks Send now.
 */
export function EmailAssist({ prospectId, draft, inThread, onUse, onClose }: {
  prospectId: string;
  draft: { subject: string; body: string };
  inThread: boolean;
  onUse: (s: Suggestion) => void;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState<string | null>("Reading the prospect and writing 3 options…");
  const [error, setError] = useState<string | null>(null);
  const [chips, setChips] = useState<string[]>([]);
  const [sugs, setSugs] = useState<Suggestion[]>([]);
  const [instruction, setInstruction] = useState("");

  async function call(payload: object, label: string) {
    setBusy(label);
    setError(null);
    try {
      const res = await fetch("/api/ai/email", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ prospectId, ...payload }) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Something went wrong");
      setChips(data.chips ?? []);
      setSugs(data.suggestions ?? []);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  useEffect(() => {
    void call({ mode: "suggest" }, "Reading the prospect and writing 3 options…");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prospectId]);

  return (
    <div className="mt-3 rounded-xl border border-[#f0d5c9] bg-[#fffaf7] p-3" aria-live="polite">
      <div className="flex items-center gap-2">
        <span className="inline-flex h-6 w-6 items-center justify-center rounded-md bg-[#C96442] text-xs text-white">✳</span>
        <b className="text-sm">Write with Claude</b>
        <button className="btn-ghost ml-auto px-2 py-1 text-xs" onClick={onClose} aria-label="Close">✕</button>
      </div>
      {chips.length > 0 && (
        <div className="mt-2 text-xs text-slate-500">
          Claude looked at:{" "}
          {chips.map((c) => (
            <span key={c} className="mr-1 mt-1 inline-block rounded-full border border-[#E7E9F0] bg-white px-2 py-0.5 text-[12px] text-ink">{c}</span>
          ))}
        </div>
      )}
      {busy && (
        <div className="mt-3 flex items-center gap-2 text-sm text-slate-600">
          <span className="inline-block h-4 w-4 animate-spin rounded-full border-2 border-[#C96442] border-t-transparent" aria-hidden /> {busy}
        </div>
      )}
      {error && <p className="mt-3 text-sm text-red-700">{error}</p>}
      {!busy && sugs.length > 0 && (
        <div className="mt-3 grid gap-2.5">
          {sugs.map((s, n) => (
            <div key={n} className="grid gap-1.5 rounded-lg border border-[#E7E9F0] bg-white p-3">
              <div className="flex flex-wrap items-baseline gap-2"><b className="text-sm">{s.label}</b><span className="text-xs text-slate-500">{s.why}</span></div>
              {s.subject && <div className="text-sm"><b>Subject:</b> {s.subject}{inThread ? <span className="text-slate-500"> (same thread)</span> : null}</div>}
              <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded-md bg-[#F6F7FB] p-2.5 font-sans text-[13px] leading-relaxed">{s.body}</pre>
              <div><button className="btn-primary" onClick={() => onUse(s)}>Use this</button></div>
            </div>
          ))}
        </div>
      )}
      <form
        className="mt-3 flex flex-col gap-2 sm:flex-row"
        onSubmit={(e) => {
          e.preventDefault();
          if (instruction.trim().length < 2) return setError("Tell Claude what to change first");
          void call({ mode: "rewrite", instruction: instruction.trim(), draft }, "Rewriting your draft…");
        }}
      >
        <input className="input flex-1" value={instruction} onChange={(e) => setInstruction(e.target.value)} placeholder="Or tell Claude how to change your draft: shorter, more formal, mention our team in Dubai…" aria-label="Instruction for Claude" maxLength={500} />
        <button className="btn bg-[#C96442] text-white hover:bg-[#b35836]" disabled={Boolean(busy)}>Rewrite my draft</button>
      </form>
      <p className="mt-2 text-xs text-slate-500">Picking one puts it in your draft. You can still edit it by hand; nothing is sent until you click Send now.</p>
    </div>
  );
}
