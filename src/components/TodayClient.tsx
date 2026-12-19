"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import clsx from "clsx";
import { format, isBefore, startOfToday } from "date-fns";
import type { HiringSignal } from "@/db/schema";
import { partDone, removeFromQueue, saveEmail, sendAll, sendNow } from "@/lib/inside-actions";
import { ChannelIcon, SignalBadge, StepDots } from "./inside";
import { ReplyButton } from "./ReplyDialog";
import { EmailAssist } from "./EmailAssist";
import { dayLabel } from "@/lib/constants";

export type QueueItem = {
  id: string; name: string; title: string | null; company: string | null; email: string | null;
  linkedinUrl: string | null; listName: string; owner: string | null; mine: boolean; signal: HiringSignal | null; dueAt: string;
  step: { name: string; index: number; total: number; day: number; linkedinName: string | null; inThread: boolean };
  emailDoneAt: string | null;
  /** "n/a" when the step has no LinkedIn part */
  linkedinDoneAt: string | null;
  linkedinMessage: string | null;
  preview: { subject: string; body: string } | null;
  draft: { id: string; status: string; error: string | null; scheduledFor: string | null } | null;
};
type Reply = { id: string; name: string; company: string | null; list: string; summary: string };
type Props = {
  items: QueueItem[]; more: number; done: number; replies: Reply[]; canSend: boolean; mailboxEmail: string | null; autoSend: boolean;
  steps: { name: string; day: number; due: number; total: number }[];
  marketing: { total: number; addedToday: number; waiting: number; waitDays: number };
  sendQueue: { prospectId: string; at: string }[];
};

const hm = (iso: string) => format(new Date(iso), "HH:mm");

/** An email the signed-in rep can send from their own inbox right now. */
const canSendEmail = (i: QueueItem, canSend: boolean) =>
  canSend && i.mine && !i.emailDoneAt && Boolean(i.email) && !["SENDING", "SENT"].includes(i.draft?.status ?? "") && !i.draft?.scheduledFor;

export function TodayClient({ items, more, done, replies, canSend, mailboxEmail, autoSend, steps, marketing, sendQueue }: Props) {
  const firstWithWork = steps.findIndex((s) => s.due > 0);
  const [tab, setTab] = useState(firstWithWork >= 0 ? firstWithWork : 0);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();
  const shown = tab < 4 ? items.filter((i) => i.step.index === tab) : [];
  const sendable = shown.filter((i) => canSendEmail(i, canSend));
  const left = items.reduce((a, i) => a + (i.emailDoneAt ? 0 : 1) + (i.linkedinDoneAt ? 0 : 1), 0) + more;
  const total = done + left;
  const notify = (ok: boolean, text: string) => setMsg({ ok, text });

  return (
    <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr),300px]">
      <div className="min-w-0 space-y-4">
        {sendQueue.length > 0 && (
          <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-indigo-200 bg-indigo-50 px-4 py-3" role="status">
            <span className="h-2.5 w-2.5 rounded-full bg-brand-500 shadow-[0_0_0_4px_rgba(59,91,253,.18)]" />
            <div className="min-w-[220px] flex-1">
              <div className="font-semibold">Sending queue: {sendQueue.length} email{sendQueue.length > 1 ? "s" : ""}</div>
              <div className="text-xs text-slate-600">
                Next at {hm(sendQueue[0].at)} · last at {hm(sendQueue[sendQueue.length - 1].at)} · one every 7–10 minutes from {mailboxEmail ?? "your inbox"}, within your daily limit
              </div>
            </div>
            <button
              className="btn-secondary border-red-200 text-red-700"
              disabled={pending}
              onClick={() => {
                if (!window.confirm(`Cancel the queue? ${sendQueue.length} email${sendQueue.length > 1 ? "s go" : " goes"} back to drafts and nothing more is sent.`)) return;
                start(async () => {
                  const r = await removeFromQueue();
                  notify(r.ok, r.ok ? `Queue cancelled: ${r.count} email${r.count === 1 ? " is" : "s are"} back in your drafts` : r.error);
                });
              }}
            >
              Cancel queue
            </button>
          </div>
        )}

        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5" role="tablist" aria-label="Sequence steps">
          {[...steps, { name: "Marketing list", due: 0, total: marketing.total }].map((s, i) => (
            <button
              key={i}
              role="tab"
              aria-selected={tab === i}
              onClick={() => setTab(i)}
              className={clsx(
                "flex min-h-[74px] flex-col items-start gap-0.5 rounded-2xl border px-3 py-2.5 text-left",
                tab === i ? "border-ink bg-ink text-white" : i === 4 ? "border-violet-200 bg-violet-50/60 hover:border-violet-300" : "border-[#E7E9F0] bg-white hover:border-slate-300"
              )}
            >
              <span className={clsx("text-[11px] font-semibold uppercase tracking-[.05em]", tab === i ? "text-white/70" : "text-slate-500")}>Step {i + 1}</span>
              <b className="text-[15px] font-semibold">{s.name}</b>
              <span className={clsx("text-xs", tab === i ? "text-white/75" : "text-slate-500")}>
                {i < 4 ? (s.due ? `${s.due} to do today` : "Nothing today") : `${marketing.addedToday} added today · ${marketing.total} total`}
              </span>
            </button>
          ))}
        </div>

        {replies.length > 0 && (
          <section className="card border-amber-300 p-4">
            <h2 className="mb-2 text-sm font-semibold text-amber-900">Replies to handle ({replies.length}) · detected automatically in your inbox</h2>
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

        {msg && (
          <p className={clsx("rounded-lg border px-3 py-2 text-sm", msg.ok ? "border-emerald-200 bg-emerald-50 text-emerald-900" : "border-red-200 bg-red-50 text-red-800")} role="status">
            {msg.text}
          </p>
        )}

        {tab < 4 ? (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <b>Step {tab + 1} · {steps[tab].name}</b>
                <span className="text-sm text-slate-500"> · email{tab ? " (same thread)" : ""} + LinkedIn {tab ? "message" : "connection request"}</span>
              </div>
              {sendable.length > 0 && (
                <button
                  className="btn-primary"
                  disabled={pending}
                  title="One email now, then one every 7–10 minutes"
                  onClick={() => {
                    const n = Math.min(sendable.length, 25);
                    if (!window.confirm(`Send ${n} email${n === 1 ? "" : "s"} from ${mailboxEmail}? To avoid spam filters they go out one at a time: the first now, then one every 7–10 minutes.`)) return;
                    start(async () => {
                      const r = await sendAll(sendable.map((d) => d.id));
                      notify(r.ok, r.ok ? `✓ ${r.message}. Do their LinkedIn part to finish the step.` : r.error);
                    });
                  }}
                >
                  {pending ? "Working…" : `Send all ${Math.min(sendable.length, 25)} · spaced out`}
                </button>
              )}
            </div>
            <div className="card divide-y divide-[#EEF0F4]">
              {shown.length === 0 && <p className="p-8 text-center text-sm text-slate-500">Nothing due in step {tab + 1} today.</p>}
              {shown.map((i) => (
                <Row key={i.id + i.step.index} item={i} canSend={canSend} mailboxEmail={mailboxEmail} notify={notify} queuedAt={sendQueue.find((q) => q.prospectId === i.id)?.at ?? null} />
              ))}
            </div>
            <p className="px-0.5 text-xs text-slate-500">
              Only today&apos;s actions are shown.
              {steps[tab].total > steps[tab].due ? ` ${steps[tab].total - steps[tab].due} more in step ${tab + 1} for later days; see the schedule on ` : " The full schedule is on "}
              <Link href="/prospects" className="text-brand-600 underline">Prospects</Link>.
              {more > 0 ? ` +${more} more due today appear as you work through the list.` : ""}
            </p>
          </>
        ) : (
          <div className="card p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <b>Step 5 · Marketing list</b>
                <span className="text-sm text-slate-500"> · no action needed: no reply {marketing.waitDays} days after the closing step → saved automatically</span>
              </div>
              <Link href="/marketing" className="btn-secondary">Open Marketing list ({marketing.total})</Link>
            </div>
            <p className="mt-3 text-sm text-slate-600">
              {marketing.addedToday ? `${marketing.addedToday} moved to the Marketing list today.` : "No one moved to the Marketing list today."}{" "}
              {marketing.waiting ? `${marketing.waiting} ${marketing.waiting === 1 ? "person is" : "people are"} waiting for a reply after the closing step.` : ""}
            </p>
          </div>
        )}
      </div>

      <aside className="space-y-4">
        <div className="card p-4">
          <h2 className="text-sm font-semibold">Today&apos;s progress</h2>
          <div className="mt-1 text-3xl font-semibold tabular-nums">{done} <span className="text-base font-normal text-slate-500">of {total} actions</span></div>
          <div className="mt-2 h-2.5 overflow-hidden rounded-full bg-slate-100"><div className="h-full bg-emerald-500" style={{ width: `${total ? (done / total) * 100 : 0}%` }} /></div>
          <p className="mt-2 text-xs text-slate-500">
            {canSend
              ? `Emails go out from ${mailboxEmail} and are marked done when sent.${autoSend ? " Auto-send is on too: due emails are also sent for you, one at a time, in your sending window." : ""}`
              : "Connect Gmail or Outlook in Settings to send emails from here."}
          </p>
        </div>
        <div className="card p-4">
          <h2 className="mb-2 text-sm font-semibold">How the steps work</h2>
          <ol className="space-y-2 text-sm">
            {steps.map((s, i) => (
              <li key={i} className="flex gap-2.5">
                <span className="inline-flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-md bg-ink text-[11px] font-bold text-white">{i + 1}</span>
                <span><b className="font-semibold">{dayLabel(s.day)} · {s.name}</b><br /><span className="text-slate-500">Email + LinkedIn</span></span>
              </li>
            ))}
            <li className="flex gap-2.5">
              <span className="inline-flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-md bg-violet-600 text-[11px] font-bold text-white">5</span>
              <span><b className="font-semibold">No reply after {marketing.waitDays} days</b><br /><span className="text-slate-500">Saved to the Marketing list</span></span>
            </li>
          </ol>
          <p className="mt-3 text-xs text-slate-500">The next step only opens when both parts are done and its day has come.</p>
        </div>
      </aside>
    </div>
  );
}

function Row({ item: i, canSend, mailboxEmail, notify, queuedAt }: {
  item: QueueItem; canSend: boolean; mailboxEmail: string | null; notify: (ok: boolean, t: string) => void; queuedAt: string | null;
}) {
  const overdue = isBefore(new Date(i.dueAt), startOfToday());
  const [pending, start] = useTransition();
  const doneCount = (i.emailDoneAt ? 1 : 0) + (i.linkedinDoneAt ? 1 : 0);
  const finishedNote = (r: { stepDone?: boolean; finished?: boolean; nextStep?: number | null; nextDueAt?: string | null }) =>
    r.finished ? " · All 4 steps done. Moves to the Marketing list in 5 days if they don't reply."
      : r.stepDone && r.nextStep != null ? ` · Step ${i.step.index + 1} done → step ${r.nextStep + 1} due ${r.nextDueAt ? format(new Date(r.nextDueAt), "EEE d MMM") : "soon"}`
      : "";

  return (
    <div className={clsx("p-4", pending && "opacity-60")}>
      <div className="flex gap-3">
        <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-ink text-[11px] font-bold text-white">{i.step.index + 1}</span>
        <div className="min-w-0 flex-1">
          <div>
            <Link href={`/prospects/${i.id}`} className="font-medium hover:text-brand-600">{i.name}</Link>
            <span className="text-sm text-slate-500"> · {i.title}{i.company ? ` at ${i.company}` : ""}</span>
          </div>
          <div className="mt-0.5"><SignalBadge signal={i.signal} /></div>
          <div className="mt-1 text-sm">
            <span className="font-medium">Step {i.step.index + 1} of {i.step.total}: {i.step.name}</span>
            <span className="text-slate-500"> · {i.listName}{i.owner && !i.mine ? ` · ${i.owner}` : ""}</span>
            {overdue && <span className="font-semibold text-red-700"> · overdue since {format(new Date(i.dueAt), "EEE d MMM")}</span>}
          </div>
          <div className="mt-1.5"><StepDots total={i.step.total} current={i.step.index} /></div>
        </div>
      </div>

      <div className="mt-3 space-y-2.5 sm:ml-10">
        <EmailPart item={i} canSend={canSend} mailboxEmail={mailboxEmail} notify={notify} queuedAt={queuedAt} finishedNote={finishedNote} />

        {i.linkedinDoneAt && i.linkedinDoneAt !== "n/a" ? (
          <div className="flex items-start gap-2.5 rounded-xl border border-emerald-200 bg-emerald-50/60 px-3 py-2.5">
            <ChannelIcon channel="LINKEDIN" />
            <div className="text-sm"><b>LinkedIn · {i.step.linkedinName}</b> <span className="font-medium text-emerald-700">✓ Done {format(new Date(i.linkedinDoneAt), "EEE d MMM")}</span></div>
          </div>
        ) : i.linkedinDoneAt !== "n/a" ? (
          <div className="flex items-start gap-2.5 rounded-xl border border-[#E7E9F0] px-3 py-2.5">
            <ChannelIcon channel="LINKEDIN" />
            <div className="min-w-0 flex-1">
              <div className="text-sm"><b>LinkedIn · {i.step.linkedinName}</b> <span className="text-slate-500">· do it on LinkedIn, then mark it done</span></div>
              {i.linkedinMessage && <pre className="mt-2 whitespace-pre-wrap rounded-lg border border-[#E7E9F0] bg-[#FBFBFD] p-3 font-sans text-sm">{i.linkedinMessage}</pre>}
              <div className="mt-2 flex flex-wrap gap-2">
                {i.linkedinUrl ? (
                  <a className="btn-secondary" href={i.linkedinUrl} target="_blank" rel="noreferrer">Open LinkedIn profile ↗</a>
                ) : (
                  <span className="text-sm text-amber-700">No LinkedIn profile on file.</span>
                )}
                {i.linkedinMessage && (
                  <button
                    className="btn-secondary"
                    onClick={async () => {
                      try {
                        await navigator.clipboard.writeText(i.linkedinMessage!);
                        notify(true, "LinkedIn message copied");
                      } catch {
                        notify(false, "Copy is blocked here; select the text instead");
                      }
                    }}
                  >
                    Copy message
                  </button>
                )}
                {i.mine && (
                  <button
                    className="btn-primary"
                    disabled={pending}
                    onClick={() =>
                      start(async () => {
                        const r = await partDone(i.id, "LINKEDIN", i.step.index);
                        notify(r.ok, r.ok ? `LinkedIn done for ${i.name}${r.stepDone ? finishedNote(r) : " · email still to do for this step"}` : r.error);
                      })
                    }
                  >
                    Mark LinkedIn done
                  </button>
                )}
              </div>
            </div>
          </div>
        ) : null}

        <div className="flex flex-wrap items-center gap-2 pt-1">
          <span className="mr-auto text-xs text-slate-500">
            {doneCount} of 2 done · {i.step.index < i.step.total - 1 ? `step ${i.step.index + 2} unlocks when both are done` : "after this, no reply → Marketing list"}
          </span>
          {!i.mine && <span className="text-xs text-slate-500">{i.owner ?? "Its owner"} works this one</span>}
          <ReplyButton prospectId={i.id} name={i.name} />
        </div>
      </div>
    </div>
  );
}

function EmailPart({ item: i, canSend, mailboxEmail, notify, queuedAt, finishedNote }: {
  item: QueueItem; canSend: boolean; mailboxEmail: string | null; notify: (ok: boolean, t: string) => void; queuedAt: string | null;
  finishedNote: (r: { stepDone?: boolean; finished?: boolean; nextStep?: number | null; nextDueAt?: string | null }) => string;
}) {
  const [open, setOpen] = useState(i.draft?.status === "DRAFT" || i.draft?.status === "FAILED");
  const [subject, setSubject] = useState(i.preview?.subject ?? "");
  const [body, setBody] = useState(i.preview?.body ?? "");
  const [saved, setSaved] = useState({ subject: i.preview?.subject ?? "", body: i.preview?.body ?? "" });
  const [assist, setAssist] = useState(false);
  const [pending, start] = useTransition();

  if (i.emailDoneAt) {
    return (
      <div className="flex items-start gap-2.5 rounded-xl border border-emerald-200 bg-emerald-50/60 px-3 py-2.5">
        <ChannelIcon channel="EMAIL" />
        <div className="text-sm"><b>Email · {i.step.name}</b> <span className="font-medium text-emerald-700">✓ Sent {format(new Date(i.emailDoneAt), "EEE d MMM")} · marked done automatically</span></div>
      </div>
    );
  }
  const editable = canSend && i.mine && Boolean(i.email) && !["SENDING", "SENT"].includes(i.draft?.status ?? "") && !queuedAt;
  const dirty = subject !== saved.subject || body !== saved.body;

  return (
    <div className="flex items-start gap-2.5 rounded-xl border border-[#E7E9F0] px-3 py-2.5">
      <ChannelIcon channel="EMAIL" />
      <div className="min-w-0 flex-1">
        <div className="text-sm"><b>Email · {i.step.name}</b> <span className="text-slate-500">· to {i.email ?? "no address"}</span></div>
        {!i.email && <p className="mt-1 text-sm text-amber-700">No email address. Find it, or mark the email done once you&apos;ve contacted them another way.</p>}
        {i.draft?.status === "FAILED" && <p className="mt-1 text-sm text-red-700">Last attempt failed: {i.draft.error}</p>}
        {i.draft?.status === "SENDING" && <p className="mt-1 text-sm text-slate-600">Sending…</p>}
        {queuedAt && (
          <p className="mt-1.5 text-sm">⏱ In the sending queue: goes out at <b>{hm(queuedAt)}</b> from {mailboxEmail}. Spaced out so your inbox isn&apos;t flagged as spam.</p>
        )}
        {i.draft?.status === "APPROVED" && !queuedAt && <p className="mt-1.5 text-sm text-emerald-700">✓ Approved: goes out automatically in your sending window, one at a time.</p>}

        {open && i.preview && (
          <div className="mt-2 space-y-2">
            {editable && <div className="text-xs text-slate-500">From {mailboxEmail}{i.step.inThread ? " · reply in the same thread" : ""}</div>}
            {editable ? (
              <input className="input" value={subject} onChange={(e) => setSubject(e.target.value)} aria-label="Subject" readOnly={i.step.inThread} title={i.step.inThread ? "Follow-ups keep the thread's subject" : undefined} />
            ) : (
              <div className="text-sm"><b>Subject:</b> {subject}</div>
            )}
            {editable ? (
              <textarea className="input font-[inherit]" rows={Math.min(16, body.split("\n").length + 2)} value={body} onChange={(e) => setBody(e.target.value)} aria-label="Message" />
            ) : (
              <pre className="whitespace-pre-wrap rounded-lg bg-[#F6F7FB] p-3 font-sans text-sm">{body}</pre>
            )}
          </div>
        )}

        <div className="mt-2 flex flex-wrap gap-2">
          {i.preview && <button className="btn-secondary" onClick={() => setOpen(!open)}>{open ? "Hide" : editable ? "Edit email" : "Preview email"}</button>}
          {editable && (
            <button className="btn-secondary border-[#f0d5c9] text-[#C96442]" onClick={() => { setAssist(!assist); setOpen(true); }}>✨ Write with Claude</button>
          )}
          {editable && (
            <button
              className="btn-primary"
              disabled={pending}
              onClick={() => {
                if (!subject.trim()) return notify(false, "Add a subject before sending");
                if (!window.confirm(`Send this email to ${i.email} now?`)) return;
                start(async () => {
                  const r = await sendNow(i.id, { subject, body });
                  notify(r.ok, r.ok ? `✓ ${r.message}${i.linkedinDoneAt ? "" : " · LinkedIn still to do for this step"}` : r.error);
                });
              }}
            >
              {pending ? "Sending…" : "Send now"}
            </button>
          )}
          {editable && open && dirty && (
            <button
              className="btn-secondary"
              disabled={pending}
              onClick={() =>
                start(async () => {
                  const r = await saveEmail(i.id, subject, body);
                  if (r.ok) setSaved({ subject, body });
                  notify(r.ok, r.ok ? "Draft saved" : r.error);
                })
              }
            >
              Save draft
            </button>
          )}
          {queuedAt && i.mine && (
            <>
              <button className="btn-primary" disabled={pending} onClick={() => start(async () => { const r = await sendNow(i.id); notify(r.ok, r.ok ? `✓ ${r.message}` : r.error); })}>Send now instead</button>
              <button className="btn-secondary" disabled={pending} onClick={() => start(async () => { const r = await removeFromQueue(i.id); notify(r.ok, r.ok ? "Removed from the queue. It's back in your drafts" : r.error); })}>Remove from queue</button>
            </>
          )}
          {!canSend && i.mine && (
            <>
              {i.preview && (
                <button
                  className="btn-secondary"
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(`Subject: ${subject}\n\n${body}`);
                      notify(true, "Email copied");
                    } catch {
                      setOpen(true);
                      notify(false, "Copy is blocked here; select the text instead");
                    }
                  }}
                >
                  Copy
                </button>
              )}
              <button
                className="btn-primary"
                disabled={pending}
                onClick={() => start(async () => { const r = await partDone(i.id, "EMAIL", i.step.index); notify(r.ok, r.ok ? `Email logged for ${i.name}${r.stepDone ? finishedNote(r) : ""}` : r.error); })}
              >
                Mark sent
              </button>
            </>
          )}
        </div>

        {assist && editable && (
          <EmailAssist
            prospectId={i.id}
            draft={{ subject, body }}
            inThread={i.step.inThread}
            onUse={(s) => {
              if (s.subject && !i.step.inThread) setSubject(s.subject);
              setBody(s.body);
              setAssist(false);
              setOpen(true);
              notify(true, "Added to the draft. Edit it if you like, then click Send now");
            }}
            onClose={() => setAssist(false)}
          />
        )}
      </div>
    </div>
  );
}
