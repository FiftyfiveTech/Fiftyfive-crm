import Link from "next/link";
import { eq } from "drizzle-orm";
import { requireUser } from "@/lib/auth";
import { db, schema } from "@/db";
import { renderLinkedin, repliesToTriage, stepCounts, stepsFor, todayQueue, touchesToday } from "@/lib/services/inside-sales";
import { emailForStep, myQueue } from "@/lib/mail/send-now";
import { PageHeader } from "@/components/ui";
import { TodayClient, type QueueItem } from "@/components/TodayClient";
import { fullName, MARKETING_WAIT_DAYS, WORKSPACE_INFO } from "@/lib/constants";

export default async function TodayPage({ searchParams }: { searchParams: { scope?: string } }) {
  const me = await requireUser();
  const ws = me.workspace;
  const team = searchParams.scope === "team";
  const owner = team ? undefined : me.id;
  const ctx = { user: { id: me.id, name: me.name, email: me.email, role: me.role }, actor: "USER" as const, workspace: ws };
  const [queue, replies, done, mailbox, counts, sendQueue] = await Promise.all([
    todayQueue(ws, owner),
    repliesToTriage(ws, owner),
    touchesToday(ws, owner),
    db.query.mailboxes.findFirst({ where: eq(schema.mailboxes.userId, me.id) }),
    stepCounts(ws, owner),
    myQueue(ctx),
  ]);

  const items: QueueItem[] = [];
  for (const q of queue.slice(0, 200)) {
    const p = q.prospect;
    const emailPart = p.emailDoneAt ? null : q.draft ? { subject: q.draft.subject, body: q.draft.body } : await emailForStep(p.id, q.step);
    items.push({
      id: p.id,
      name: fullName(p),
      title: p.title,
      company: p.company?.name ?? null,
      email: p.email,
      linkedinUrl: p.linkedinUrl,
      listName: p.icpList.name,
      owner: p.owner?.name ?? null,
      mine: p.ownerId === me.id,
      signal: p.hiringSignal,
      dueAt: p.nextDueAt!.toISOString(),
      step: { name: q.step.name, index: p.currentStep, total: q.totalSteps, day: q.step.dayOffset, linkedinName: q.step.linkedinName, inThread: q.step.position > 0 },
      emailDoneAt: p.emailDoneAt?.toISOString() ?? null,
      linkedinDoneAt: p.linkedinDoneAt?.toISOString() ?? (q.step.linkedinBody ? null : "n/a"),
      linkedinMessage: p.linkedinDoneAt ? null : await renderLinkedin(p.id, q.step),
      preview: emailPart ? { subject: emailPart.subject ?? "", body: emailPart.body } : null,
      draft: q.draft ? { id: q.draft.id, status: q.draft.status, error: q.draft.error, scheduledFor: q.draft.scheduledFor?.toISOString() ?? null } : null,
    });
  }

  const seqSteps = await stepsFor(null, me.workspace);
  return (
    <>
      <PageHeader
        title="Today's activities"
        subtitle={`${new Date().toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" })} · ${WORKSPACE_INFO[ws].full}`}
        actions={
          <div className="flex rounded-lg border border-slate-300 bg-white p-0.5 text-sm">
            <Link href="/today" className={`rounded-md px-3 py-1 ${!team ? "bg-slate-100 font-medium" : "text-slate-600"}`}>Mine</Link>
            <Link href="/today?scope=team" className={`rounded-md px-3 py-1 ${team ? "bg-slate-100 font-medium" : "text-slate-600"}`}>Team</Link>
          </div>
        }
      />
      {!mailbox && (
        <div className="mb-4 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
          Connect your Gmail or Outlook in <Link href="/settings" className="font-medium underline">Settings</Link> to edit and send emails straight from here. Replies are then detected automatically. Until then, copy each email and mark it sent.
        </div>
      )}
      {mailbox && mailbox.status !== "CONNECTED" && (
        <div className="mb-4 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">
          Your mailbox {mailbox.email} needs to be reconnected. <Link href="/settings" className="font-medium underline">Reconnect in Settings</Link>.
        </div>
      )}
      <TodayClient
        items={items}
        more={Math.max(0, queue.length - items.length)}
        done={done}
        canSend={mailbox?.status === "CONNECTED"}
        mailboxEmail={mailbox?.status === "CONNECTED" ? mailbox.email : null}
        autoSend={Boolean(mailbox?.autoSend && mailbox.status === "CONNECTED")}
        steps={seqSteps.map((st, i) => {
          const c = counts.steps.find((s) => s.step === i);
          return { name: st.name, day: st.dayOffset, due: c?.due ?? 0, total: c?.total ?? 0 };
        })}
        marketing={{ total: counts.marketing, addedToday: counts.addedToday, waiting: counts.waiting, waitDays: MARKETING_WAIT_DAYS }}
        sendQueue={sendQueue.map((q) => ({ prospectId: q.prospectId, at: q.scheduledFor!.toISOString() }))}
        replies={replies.map((r) => ({ id: r.id, name: fullName(r), company: r.company?.name ?? null, list: r.icpList.name, summary: r.replySummary ?? "" }))}
      />
    </>
  );
}
