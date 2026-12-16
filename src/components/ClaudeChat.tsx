"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import { ArrowRight, X } from "lucide-react";

type Step = { tool: string; ok: boolean; note: string };
type Msg = { role: "user" | "assistant"; content: string; steps?: Step[]; error?: boolean };

const SUGGESTIONS = ["Run my day", "Handle my replies", "Weekly pipeline review", "Which deals have no next step?"];

/** Other components open the chat with a prompt by dispatching this event; see askClaude(). */
const ASK_EVENT = "claude:ask";
export function askClaude(prompt: string) {
  window.dispatchEvent(new CustomEvent<string>(ASK_EVENT, { detail: prompt }));
}

const Spark = ({ size = 18 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
    <path d="M12 3v4M12 17v4M3 12h4M17 12h4M5.6 5.6l2.8 2.8M15.6 15.6l2.8 2.8M5.6 18.4l2.8-2.8M15.6 8.4l2.8-2.8" />
  </svg>
);

/** Minimal, safe formatting: escapes everything, then **bold** and "- " bullets. */
function Rich({ text }: { text: string }) {
  const lines = text.split("\n");
  const out: React.ReactNode[] = [];
  let bullets: string[] = [];
  const inline = (s: string, k: string) =>
    s.split(/(\*\*[^*]+\*\*)/g).map((part, i) => (part.startsWith("**") && part.endsWith("**") ? <b key={k + i}>{part.slice(2, -2)}</b> : <span key={k + i}>{part}</span>));
  const flush = (k: string) => {
    if (bullets.length) out.push(<ul key={"u" + k} className="my-1 list-disc space-y-0.5 pl-5">{bullets.map((b, i) => <li key={i}>{inline(b, k + i)}</li>)}</ul>);
    bullets = [];
  };
  lines.forEach((l, i) => {
    const m = l.match(/^\s*[-•]\s+(.*)$/);
    if (m) return void bullets.push(m[1]);
    flush(String(i));
    if (l.trim()) out.push(<p key={i} className="my-1">{inline(l, String(i))}</p>);
  });
  flush("end");
  return <>{out}</>;
}

export function ClaudeChat({ firstName }: { firstName: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => { box.current?.scrollTo({ top: box.current.scrollHeight }); }, [msgs, busy]);
  // Keep the handler current without re-subscribing: it closes over the latest send().
  const sendRef = useRef<(text: string) => void>(() => {});
  sendRef.current = (text) => { setOpen(true); void send(text); };
  useEffect(() => {
    const onAsk = (e: Event) => sendRef.current((e as CustomEvent<string>).detail);
    window.addEventListener(ASK_EVENT, onAsk);
    return () => window.removeEventListener(ASK_EVENT, onAsk);
  }, []);
  useEffect(() => {
    if (open) setTimeout(() => inputRef.current?.focus(), 50);
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  async function send(text: string) {
    const t = text.trim();
    if (!t || busy) return;
    const next: Msg[] = [...msgs, { role: "user", content: t }];
    setMsgs(next);
    setInput("");
    setConfirm(false);
    setBusy(true);
    try {
      const res = await fetch("/api/assistant", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages: next.filter((m) => !m.error).map(({ role, content }) => ({ role, content })) }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Something went wrong");
      setMsgs([...next, { role: "assistant", content: data.reply, steps: data.steps }]);
      setConfirm(Boolean(data.needsConfirmation));
      if (data.changedData) router.refresh();
    } catch (e) {
      setMsgs([...next, { role: "assistant", content: (e as Error).message, error: true }]);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      {!open && (
        <button
          onClick={() => setOpen(true)}
          aria-label="Ask Claude"
          className="fixed bottom-6 right-6 z-40 flex min-h-[52px] items-center gap-2.5 rounded-full bg-ink py-2 pl-2 pr-5 font-semibold text-white shadow-[0_10px_30px_rgba(14,17,22,.28)] transition hover:-translate-y-0.5"
        >
          <span className="flex h-9 w-9 items-center justify-center rounded-full bg-claude"><Spark /></span>
          Ask Claude
        </button>
      )}
      {open && (
        <section
          aria-label="Claude chat"
          className="fixed bottom-6 right-6 z-50 flex h-[min(640px,calc(100vh-48px))] w-[min(420px,calc(100vw-32px))] flex-col overflow-hidden rounded-[22px] border border-[#E7E9F0] bg-white shadow-[0_24px_60px_rgba(14,17,22,.25)] max-sm:bottom-2 max-sm:right-2 max-sm:h-[calc(100vh-16px)] max-sm:w-[calc(100vw-16px)]"
        >
          <header className="flex items-center gap-2.5 border-b border-[#E7E9F0] px-4 py-3">
            <span className="flex h-8 w-8 items-center justify-center rounded-full bg-claude text-white"><Spark size={16} /></span>
            <div className="min-w-0 flex-1">
              <div className="font-semibold">Claude</div>
              <div className="text-xs text-[#5B6472]">Works in your CRM as you · asks before sending</div>
            </div>
            {msgs.length > 0 && <button className="btn-ghost min-h-[36px] px-2.5 text-xs" onClick={() => { setMsgs([]); setConfirm(false); }}>New chat</button>}
            <button className="btn-ghost h-10 w-10 px-0" onClick={() => setOpen(false)} aria-label="Close chat"><X size={18} /></button>
          </header>

          <div ref={box} className="flex flex-1 flex-col gap-2.5 overflow-y-auto p-4 text-sm">
            {msgs.length === 0 && (
              <div className="my-auto px-2 text-center text-[#5B6472]">
                <span className="inline-flex h-12 w-12 items-center justify-center rounded-2xl bg-claude text-white"><Spark /></span>
                <p className="mt-3 font-display text-base font-semibold text-ink">Hi {firstName}, I work inside your CRM.</p>
                <p className="mt-1 leading-relaxed">I can prepare today&apos;s outreach, rewrite emails around each company&apos;s open roles, handle replies, build lists and review the pipeline. I&apos;ll ask before sending anything.</p>
              </div>
            )}
            {msgs.map((m, i) =>
              m.role === "user" ? (
                <div key={i} className="max-w-[85%] self-end rounded-[16px_16px_4px_16px] bg-brand-500 px-3.5 py-2 text-white">{m.content}</div>
              ) : (
                <div key={i} className="space-y-1.5">
                  {m.steps?.map((s, j) => (
                    <div key={j} className="w-fit max-w-full rounded-lg border border-dashed border-[#E7E9F0] px-2.5 py-1 font-mono text-[11.5px] text-[#5B6472]">
                      <b className={s.ok ? "text-claude" : "text-amber-700"}>{s.tool}</b> → {s.note}
                    </div>
                  ))}
                  <div className={clsx("rounded-[16px_16px_16px_4px] px-3.5 py-2.5 leading-relaxed", m.error ? "bg-red-50 text-red-800" : "bg-[#F1F3F8]")}>
                    <Rich text={m.content} />
                  </div>
                </div>
              )
            )}
            {busy && (
              <div className="flex gap-1 px-1 py-2" aria-label="Claude is working">
                {[0, 1, 2].map((i) => <i key={i} className="h-1.5 w-1.5 animate-pulse rounded-full bg-[#5B6472]" style={{ animationDelay: `${i * 150}ms` }} />)}
              </div>
            )}
            {confirm && !busy && (
              <div className="flex gap-2">
                <button className="btn bg-claude font-semibold text-white" onClick={() => send("Yes, go ahead")}>Yes, go ahead</button>
                <button className="btn-secondary" onClick={() => send("No, don't do that")}>No</button>
              </div>
            )}
          </div>

          {msgs.length === 0 && (
            <div className="flex gap-1.5 overflow-x-auto px-4 pb-2.5">
              {SUGGESTIONS.map((s) => (
                <button key={s} onClick={() => send(s)} className="min-h-[36px] shrink-0 rounded-full border border-[#E7E9F0] px-3 text-[13px] hover:border-claude">{s}</button>
              ))}
            </div>
          )}
          <form onSubmit={(e) => { e.preventDefault(); send(input); }} className="flex gap-2 border-t border-[#E7E9F0] p-3">
            <label htmlFor="claude-input" className="sr-only">Message Claude</label>
            <input id="claude-input" ref={inputRef} value={input} onChange={(e) => setInput(e.target.value)} placeholder="Ask Claude… e.g. run my day" className="input bg-canvas" autoComplete="off" />
            <button type="submit" disabled={busy || !input.trim()} aria-label="Send" className="flex h-[42px] w-[44px] shrink-0 items-center justify-center rounded-[11px] bg-claude text-white disabled:opacity-50"><ArrowRight size={18} /></button>
          </form>
        </section>
      )}
    </>
  );
}
