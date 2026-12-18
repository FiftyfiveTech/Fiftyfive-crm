"use client";

import { useMemo, useState, useTransition } from "react";
import Link from "next/link";
import clsx from "clsx";
import { format, isBefore, startOfToday } from "date-fns";
import type { Channel, HiringSignal } from "@/db/schema";
import { saveEmail, sendAllNow, sendNow, stepDone, stepSkip, unapproveDraft } from "@/lib/inside-actions";
import { ChannelIcon, SignalBadge, StepDots } from "./inside";
import { ReplyButton } from "./ReplyDialog";

export type QueueItem = {
  id: string; name: string; title: string | null; company: string | null; email: string | null; phone: string | null;
  linkedinUrl: string | null; listName: string; owner: string | null; mine: boolean; signal: HiringSignal | null; dueAt: string;
  step: { name: string; channel: Channel; position: number; index: number; total: number };
  preview: { subject: string | null; body: string };
  draft: { id: string; status: string; error: string | null } | null;
};
type Reply = { id: string; name: string; company: string | null; list: string; summary: string };

const FILTERS = [
  { k: "ALL", label: "All" },
  { k: "REVIEW", label: "Emails to send" },
  { k: "EMAIL", label: "Emails" },
  { k: "LINKEDIN", label: "LinkedIn" },
  { k: "CALL", label: "Calls" },
] as const;

type Props = { items: QueueItem[]; more: number; done: number; replies: Reply[]; autoSend: boolean; canSend: boolean; mailboxEmail: string | null };

/** An email the signed-in rep can send right now from their own inbox. */
const sendable = (i: QueueItem, canSend: boolean) =>
  canSend && i.mine && i.step.channel === "EMAIL" && Boolean(i.email) && !["SENT", "SENDING"].includes(i.draft?.status ?? "");

export function TodayClient({ items, more, done, replies, autoSend, canSend, mailboxEmail }: Props) {
  const [filter, setFilter] = useState<(typeof FILTERS)[number]["k"]>("ALL");
  const [pending, start] = useTransition();
  const [bulkMsg, setBulkMsg] = useState<string | null>(null);
  const drafts = items.filter((i) => sendable(i, canSend));
  const count = (k: string) =>
    k === "ALL" ? items.length : k === "REVIEW" ? drafts.length : items.filter((i) => i.step.channel === k).length;
  const shown = useMemo(
    () => items.filter((i) => filter === "ALL" || (filter === "REVIEW" ? drafts.includes(i) : i.step.channel === filter)),
    [items, filter, drafts]
  );
  const total = done + items.length + more;

  return (
    <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr),300px]">
      <div className="min-w-0 space-y-4">
        {replies.length > 0 && (
          <section className="card border-amber-300 p-4">
            <h2 className="mb-2 text-sm font-semibold text-amber-900">Replies to handle ({replies.length})</h2>
            <ul className="divide-y divide-[#EEF0F4]">
              {replies.map((r) => (
                <li key={r.id} className="flex flex-wrap items-center gap-3 py-2.5">
                  <div className="min-w-0 flex-1">
                    <Link href={`/prospects/${r.id}`} className="font-medium hover:text-brand-600">{r.name}</Link>
                    <span className="text-sm text-slate-500"> · {r.company} · {r.list}</span>
                    {r.summary && <p className="mt-0.5 line-clamp-2 text-sm text-slate-600">“{r.summary}”</p>}
                  </div>
                  <ReplyButton prospectId={r.id} name={r.name} label="Handle reply" />
                </li>
              ))}
            </ul>
          </section>
        )}

        <div className="flex flex-wrap items-center gap-2">
          {FILTERS.map((f) => (
            <button key={f.k} onClick={() => setFilter(f.k)}
              className={clsx("rounded-full border px-3.5 py-1.5 text-sm", filter === f.k ? "border-slate-900 bg-slate-900 text-white" : "border-slate-300 bg-white text-slate-700")}>
              {f.label} · {count(f.k)}
            </button>
          ))}
          {drafts.length > 0 && (
            <button
              className="btn-primary ml-auto"
              disabled={pending}
              onClick={() => {
                const n = Math.min(drafts.length, 25);
                if (!window.confirm(`Send ${n} email${n === 1 ? "" : "s"} now from ${mailboxEmail}? They go out exactly as shown, including any edits you saved.`)) return;
                start(async () => {
                  const r = await sendAllNow(drafts.map((d) => d.id));
                  setBulkMsg(r.ok ? r.message : r.error);
                });
              }}
            >
              {pending ? "Sending…" : `Send all ${Math.min(drafts.length, 25)} now`}
            </button>
          )}
        </div>
        {bulkMsg && <p className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-900" role="status">{bulkMsg}</p>}

        <div className="card divide-y divide-[#EEF0F4]">
          {shown.length === 0 && (
            <p className="p-10 text-center text-sm text-slate-500">
              Nothing here. New prospects from your ICP lists appear each morning.
            </p>
          )}
          {shown.map((i) => <Row key={i.id + i.step.position} item={i} autoSend={autoSend} canSend={canSend} notify={setBulkMsg} />)}
        </div>
        {more > 0 && <p className="text-sm text-slate-500">+{more} more due today. They appear as you work through the list.</p>}
      </div>

      <aside className="space-y-4">
        <div className="card p-4">
          <h2 className="text-sm font-semibold">Today&apos;s progress</h2>
          <div className="mt-1 text-3xl font-semibold tabular-nums">{done} <span className="text-base font-normal text-slate-500">of {total} touches</span></div>
          <div className="mt-2 h-2.5 overflow-hidden rounded-full bg-slate-100"><div className="h-full bg-emerald-500" style={{ width: `${total ? (done / total) * 100 : 0}%` }} /></div>
          <p className="mt-2 text-xs text-slate-500">
            {canSend
              ? `Emails go out from ${mailboxEmail} when you click Send now. Edit them first if you like.${autoSend ? " Auto-send is also on, so due emails are sent for you during your sending window." : ""}`
              : "Connect Gmail or Outlook in Settings to send emails from here."}
          </p>
        </div>
      </aside>
    </div>
  );
}

function Row({ item: i, autoSend, canSend, notify }: { item: QueueItem; autoSend: boolean; canSend: boolean; notify: (m: string) => void }) {
  const isEmail = i.step.channel === "EMAIL";
  const canEdit = isEmail && canSend && i.mine && Boolean(i.email) && !["SENT", "SENDING"].includes(i.draft?.status ?? "");
  const [open, setOpen] = useState(i.draft?.status === "DRAFT" || i.draft?.status === "FAILED");
  const [subject, setSubject] = useState(i.preview.subject ?? "");
  const [body, setBody] = useState(i.preview.body);
  const [saved, setSaved] = useState({ subject: i.preview.subject ?? "", body: i.preview.body });
  const [msg, setMsg] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const overdue = isBefore(new Date(i.dueAt), startOfToday());
  const dirty = subject !== saved.subject || body !== saved.body;
  const act = (fn: () => Promise<unknown>, okMsg?: string) => start(async () => {
    setMsg(null);
    const r = (await fn()) as { ok?: boolean; error?: string; message?: string } | undefined;
    if (r && r.ok === false) setMsg(r.error ?? "Failed");
    else if (r?.message || okMsg) setMsg(r?.message ?? okMsg ?? null);
  });
  const copy = async () => {
    try {
      await navigator.clipboard.writeText((isEmail && subject ? `Subject: ${subject}\n\n` : "") + body);
      setMsg("Copied");
    } catch {
      setMsg("Copy blocked. Select the text instead");
      setOpen(true);
    }
  };
  const save = () => act(async () => {
    const r = await saveEmail(i.id, subject, body);
    if (r.ok) setSaved({ subject, body });
    return r;
  }, "Draft saved");
  const send = () => {
    if (!window.confirm(`Send this email to ${i.email} now?`)) return;
    act(async () => {
      const r = await sendNow(i.id, { subject, body });
      if (r.ok) notify(`✓ ${r.message}`);
      return r;
    });
  };
  const li = i.linkedinUrl || `https://www.linkedin.com/search/results/people/?keywords=${encodeURIComponent(`${i.name} ${i.company ?? ""}`)}`;

  return (
    <div className={clsx("p-4", pending && "opacity-60")}>
      <div className="flex gap-3">
        <ChannelIcon channel={i.step.channel} />
        <div className="min-w-0 flex-1">
          <div>
            <Link href={`/prospects/${i.id}`} className="font-medium hover:text-brand-600">{i.name}</Link>
            <span className="text-sm text-slate-500"> · {i.title}{i.company ? ` at ${i.company}` : ""}</span>
          </div>
          <div className="mt-0.5"><SignalBadge signal={i.signal} /></div>
          <div className="mt-1 text-sm">
            <span className="font-medium">Step {i.step.index + 1} of {i.step.total}: {i.step.name}</span>
            <span className="text-slate-500"> · {i.listName}{i.owner ? ` · ${i.owner}` : ""}</span>
            {overdue && <span className="font-semibold text-red-700"> · overdue since {format(new Date(i.dueAt), "EEE d MMM")}</span>}
          </div>
          <div className="mt-1.5"><StepDots total={i.step.total} current={i.step.index} /></div>
          {i.draft?.status === "APPROVED" && <p className="mt-2 text-sm text-emerald-700">✓ Scheduled for your sending window. Click Send now to send it straight away.</p>}
          {i.draft?.status === "SENDING" && <p className="mt-2 text-sm text-slate-600">Sending…</p>}
          {i.draft?.status === "FAILED" && <p className="mt-2 text-sm text-red-700">Last attempt failed: {i.draft.error}</p>}
          {isEmail && !i.email && <p className="mt-2 text-sm text-amber-700">No email address. Find it or skip this step.</p>}
          {isEmail && i.email && !i.mine && canSend && <p className="mt-2 text-sm text-slate-500">{i.owner ?? "Its owner"} sends this one, from their own inbox.</p>}

          {open && (
            <div className="mt-3 space-y-2">
              {isEmail && i.email && <div className="text-xs text-slate-500">To: {i.email}</div>}
              {isEmail && (canEdit ? <input className="input" value={subject} onChange={(e) => setSubject(e.target.value)} aria-label="Subject" placeholder="Subject" /> : <div className="text-sm"><b>Subject:</b> {subject}</div>)}
              {canEdit ? (
                <textarea className="input font-[inherit]" rows={Math.min(16, body.split("\n").length + 2)} value={body} onChange={(e) => setBody(e.target.value)} aria-label="Message" />
              ) : (
                <pre className="whitespace-pre-wrap rounded-lg bg-[#F6F7FB] p-3 font-sans text-sm">{body}</pre>
              )}
            </div>
          )}

          <div className="mt-3 flex flex-wrap gap-2">
            <button className="btn-secondary" onClick={() => setOpen(!open)}>{open ? "Hide" : canEdit ? "Edit email" : isEmail ? "Preview email" : "Preview message"}</button>
            {canEdit && <button className="btn-primary" disabled={pending} onClick={send}>{pending ? "Sending…" : "Send now"}</button>}
            {canEdit && dirty && <button className="btn-secondary" disabled={pending} onClick={save}>Save draft</button>}
            {i.draft?.status === "APPROVED" && !autoSend && i.mine && <button className="btn-secondary" onClick={() => act(() => unapproveDraft(i.draft!.id))}>Unschedule</button>}
            {(!canEdit || !isEmail) && <button className="btn-secondary" onClick={copy}>Copy</button>}
            {i.step.channel === "LINKEDIN" && <a className="btn-secondary" href={li} target="_blank" rel="noreferrer">Open LinkedIn</a>}
            {i.step.channel === "CALL" && i.phone && <a className="btn-secondary" href={`tel:${i.phone}`}>Call {i.phone}</a>}
            {(!canEdit || !isEmail) && (
              <button className="btn-primary" onClick={() => act(() => stepDone(i.id))}>{isEmail ? "Mark sent" : "Mark done"}</button>
            )}
            <button className="btn-secondary" onClick={() => act(() => stepSkip(i.id))}>Skip step</button>
            <ReplyButton prospectId={i.id} name={i.name} />
          </div>
          {msg && <p className="mt-2 text-sm text-slate-700" role="status">{msg}</p>}
        </div>
      </div>
    </div>
  );
}
