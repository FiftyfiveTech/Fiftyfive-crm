"use client";

import { useFormState, useFormStatus } from "react-dom";
import { useRef, useState, useTransition, useEffect } from "react";
import { format, isPast, isToday } from "date-fns";
import { Check, Clock, Trash2, Sparkles, Mail } from "lucide-react";
import { emailLead } from "@/lib/inside-actions";
import clsx from "clsx";
import {
  addActivity, addTask, completeTask, deleteLead, deleteTask, enrichLeadFromApollo, moveStage, snoozeTask,
} from "@/lib/actions";
import { ACTIVITY_TYPES, STAGES } from "@/lib/constants";
import type { Stage } from "@/db/schema";

function SubmitBtn({ children, className = "btn-primary" }: { children: React.ReactNode; className?: string }) {
  const { pending } = useFormStatus();
  return <button className={className} disabled={pending}>{pending ? "Saving…" : children}</button>;
}

export function StageSelect({ leadId, stage }: { leadId: string; stage: Stage }) {
  const [pending, start] = useTransition();
  return (
    <select
      aria-label="Stage"
      className={clsx("input w-auto font-medium", pending && "opacity-60")}
      defaultValue={stage}
      onChange={(e) => {
        const next = e.target.value as Stage;
        const reason = next === "LOST" ? window.prompt("Why was this lead lost? (optional)") ?? undefined : undefined;
        start(() => moveStage(leadId, next, reason));
      }}
    >
      {STAGES.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
    </select>
  );
}

const toLocalInput = (d: Date) => {
  const off = d.getTimezoneOffset();
  return new Date(d.getTime() - off * 60000).toISOString().slice(0, 16);
};

export function ActivityComposer({ leadId }: { leadId: string }) {
  const [state, action] = useFormState(addActivity.bind(null, leadId), undefined);
  const [type, setType] = useState("NOTE");
  const [followUp, setFollowUp] = useState(false);
  const ref = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (state?.ok) { ref.current?.reset(); setFollowUp(false); }
  }, [state]);
  const in3days = toLocalInput(new Date(Date.now() + 3 * 86400000));
  return (
    <form ref={ref} action={action} className="card p-4">
      <div className="mb-3 flex gap-1">
        {ACTIVITY_TYPES.map((t) => (
          <button type="button" key={t.value} onClick={() => setType(t.value)}
            className={clsx("rounded-md px-2.5 py-1 text-xs font-medium", type === t.value ? "bg-brand-500 text-white" : "bg-slate-100 text-slate-600 hover:bg-slate-200")}>
            {t.label}
          </button>
        ))}
      </div>
      <input type="hidden" name="type" value={type} />
      <textarea name="body" rows={3} className="input" placeholder={type === "NOTE" ? "Add a note…" : `What happened on this ${type.toLowerCase()}?`} />
      <label className="mt-3 flex items-center gap-2 text-sm text-slate-600">
        <input type="checkbox" checked={followUp} onChange={(e) => setFollowUp(e.target.checked)} /> Schedule a follow-up
      </label>
      {followUp && (
        <div className="mt-2 grid gap-2 sm:grid-cols-2">
          <input name="followUpTitle" className="input" placeholder="Follow up" />
          <input name="followUpDue" type="datetime-local" className="input" defaultValue={in3days} required />
        </div>
      )}
      <div className="mt-3 flex items-center gap-3">
        <SubmitBtn>Log {ACTIVITY_TYPES.find((t) => t.value === type)?.label.toLowerCase()}</SubmitBtn>
        {state?.error && <span className="text-sm text-red-600">{state.error}</span>}
      </div>
    </form>
  );
}

type TaskRow = { id: string; title: string; dueAt: Date; completedAt: Date | null; assignee: { name: string } | null };

export function TaskPanel({ leadId, tasks, users }: { leadId: string; tasks: TaskRow[]; users: { id: string; name: string }[] }) {
  const [state, action] = useFormState(addTask.bind(null, leadId), undefined);
  const ref = useRef<HTMLFormElement>(null);
  const [, start] = useTransition();
  useEffect(() => { if (state?.ok) ref.current?.reset(); }, [state]);
  const open = tasks.filter((t) => !t.completedAt);
  const done = tasks.filter((t) => t.completedAt);
  return (
    <div className="card p-4">
      <h2 className="mb-3 text-sm font-semibold">Follow-ups</h2>
      {open.length === 0 && <p className="mb-3 text-sm text-amber-700">No next step scheduled.</p>}
      <ul className="mb-3 space-y-2">
        {open.map((t) => {
          const due = new Date(t.dueAt);
          const overdue = isPast(due) && !isToday(due);
          return (
            <li key={t.id} className="flex items-start gap-2 rounded-lg border border-[#E7E9F0] p-2">
              <button title="Mark done" onClick={() => start(() => completeTask(t.id))}
                className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded border border-slate-300 hover:border-emerald-500 hover:bg-emerald-50">
                <Check size={12} className="text-emerald-600 opacity-0 hover:opacity-100" />
              </button>
              <div className="min-w-0 flex-1">
                <div className="text-sm">{t.title}</div>
                <div className={clsx("text-xs", overdue ? "font-medium text-red-700" : "text-slate-500")}>
                  {format(due, "EEE d MMM, HH:mm")}{overdue && " · overdue"}{t.assignee ? ` · ${t.assignee.name}` : ""}
                </div>
              </div>
              <button title="Snooze 1 day" className="text-slate-400 hover:text-slate-700" onClick={() => start(() => snoozeTask(t.id, 1))}><Clock size={14} /></button>
              <button title="Delete" className="text-slate-400 hover:text-red-600" onClick={() => start(() => deleteTask(t.id))}><Trash2 size={14} /></button>
            </li>
          );
        })}
      </ul>
      <form ref={ref} action={action} className="space-y-2 border-t border-slate-100 pt-3">
        <input name="title" className="input" placeholder="e.g. Send proposal, follow-up call" />
        <div className="grid grid-cols-[minmax(0,1fr),6.5rem] gap-2">
          <input name="dueAt" type="datetime-local" className="input min-w-0" defaultValue={toLocalInput(new Date(Date.now() + 86400000))} aria-label="Due" />
          <select name="assigneeId" className="input min-w-0" aria-label="Assignee">
            <option value="">Me</option>
            {users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
          </select>
        </div>
        <div className="flex items-center gap-2">
          <SubmitBtn className="btn-secondary">Add follow-up</SubmitBtn>
          {state?.error && <span className="text-xs text-red-600">{state.error}</span>}
        </div>
      </form>
      {done.length > 0 && (
        <details className="mt-3 text-sm text-slate-500">
          <summary className="cursor-pointer">{done.length} completed</summary>
          <ul className="mt-2 space-y-1">
            {done.map((t) => <li key={t.id} className="line-through">{t.title}</li>)}
          </ul>
        </details>
      )}
    </div>
  );
}

export function EnrichButton({ leadId }: { leadId: string }) {
  const [state, action] = useFormState(enrichLeadFromApollo.bind(null, leadId), undefined);
  return (
    <form action={action} className="space-y-1">
      <SubmitBtn className="btn-secondary w-full"><Sparkles size={14} /> Reveal email via Apollo</SubmitBtn>
      <p className="text-xs text-slate-500">Uses Apollo credits.</p>
      {state?.error && <p className="text-xs text-red-600">{state.error}</p>}
      {state?.ok && <p className="text-xs text-emerald-700">Updated from Apollo.</p>}
    </form>
  );
}

export function DeleteLeadButton({ leadId }: { leadId: string }) {
  const [pending, start] = useTransition();
  return (
    <button className="btn-danger" disabled={pending}
      onClick={() => { if (confirm("Delete this lead and its history? This can't be undone.")) start(() => deleteLead(leadId)); }}>
      <Trash2 size={14} /> Delete
    </button>
  );
}

/** Write and send an email to the lead from the rep's own inbox. Shown above the activity log. */
export function LeadEmailComposer(props: {
  leadId: string;
  to: string | null;
  firstName: string | null;
  fromEmail: string | null;
  mailboxIssue: string | null;
  threadSubject: string | null;
  signature: string | null;
}) {
  const { leadId, to, firstName, fromEmail, mailboxIssue, threadSubject, signature } = props;
  const blankBody = `Hi ${firstName || "there"},\n\n\n\n${signature ?? ""}`.trimEnd() + "\n";
  const [open, setOpen] = useState(false);
  const [inThread, setInThread] = useState(Boolean(threadSubject));
  const [subject, setSubject] = useState(threadSubject ? `Re: ${threadSubject.replace(/^re:\s*/i, "")}` : "");
  const [body, setBody] = useState(blankBody);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();

  if (!to) return null;
  if (!fromEmail) {
    return (
      <div className="card p-4 text-sm text-slate-600">
        <span className="font-medium text-slate-800">Email {to}</span> — {mailboxIssue ?? "connect your Gmail or Outlook in Settings to send emails from here."}
      </div>
    );
  }
  const toggleThread = (v: boolean) => {
    setInThread(v);
    if (v && threadSubject) setSubject(`Re: ${threadSubject.replace(/^re:\s*/i, "")}`);
  };
  const send = () => {
    if (!subject.trim() || !body.trim()) { setMsg({ ok: false, text: "Add a subject and a message." }); return; }
    if (!window.confirm(`Send this email to ${to} now from ${fromEmail}?`)) return;
    start(async () => {
      const r = await emailLead(leadId, subject, body, inThread);
      if (r.ok) {
        setMsg({ ok: true, text: `✓ ${r.message}. It's in the activity log below.` });
        setOpen(false);
        setBody(blankBody);
        if (!inThread) setSubject("");
      } else setMsg({ ok: false, text: r.error });
    });
  };

  return (
    <div className="card p-4">
      {!open ? (
        <div className="flex flex-wrap items-center gap-3">
          <button className="btn-primary" onClick={() => { setOpen(true); setMsg(null); }}><Mail size={14} /> Email {firstName || "lead"}</button>
          <span className="text-sm text-slate-500">Sent from {fromEmail} to {to}</span>
        </div>
      ) : (
        <div className="space-y-2">
          <div className="text-xs text-slate-500">From {fromEmail} · To {to}</div>
          {threadSubject && (
            <label className="flex items-center gap-2 text-sm text-slate-600">
              <input type="checkbox" checked={inThread} onChange={(e) => toggleThread(e.target.checked)} />
              Reply in the same thread as the outreach (“{threadSubject}”)
            </label>
          )}
          <input className="input" value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="Subject" aria-label="Subject" maxLength={300} />
          <textarea className="input font-[inherit]" rows={10} value={body} onChange={(e) => setBody(e.target.value)} aria-label="Message" />
          <div className="flex flex-wrap items-center gap-2">
            <button className="btn-primary" disabled={pending} onClick={send}>{pending ? "Sending…" : "Send"}</button>
            <button className="btn-secondary" disabled={pending} onClick={() => setOpen(false)}>Cancel</button>
          </div>
        </div>
      )}
      {msg && <p className={clsx("mt-2 text-sm", msg.ok ? "text-emerald-700" : "text-red-600")} role="status">{msg.text}</p>}
    </div>
  );
}
