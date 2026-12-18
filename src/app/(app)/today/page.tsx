import Link from "next/link";
import { and, eq } from "drizzle-orm";
import { requireUser } from "@/lib/auth";
import { db, schema } from "@/db";
import { renderStep, repliesToTriage, todayQueue, touchesToday } from "@/lib/services/inside-sales";
import { emailForStep } from "@/lib/mail/send-now";
import { PageHeader } from "@/components/ui";
import { TodayClient, type QueueItem } from "@/components/TodayClient";
import { fullName } from "@/lib/constants";

export default async function TodayPage({ searchParams }: { searchParams: { scope?: string } }) {
  const me = await requireUser();
  const team = searchParams.scope === "team";
  const owner = team ? undefined : me.id;
  const [queue, replies, done, mailbox] = await Promise.all([
    todayQueue(owner),
    repliesToTriage(owner),
    touchesToday(owner),
    db.query.mailboxes.findFirst({ where: and(eq(schema.mailboxes.userId, me.id)) }),
  ]);

  const items: QueueItem[] = [];
  for (const q of queue.slice(0, 150)) {
    const p = q.prospect;
    const preview = q.draft
      ? { subject: q.draft.subject, body: q.draft.body }
      : q.step.channel === "EMAIL"
        ? await emailForStep(p.id, q.step)
        : await renderStep(p.id, q.step);
    items.push({
      id: p.id,
      name: fullName(p),
      title: p.title,
      company: p.company?.name ?? null,
      email: p.email,
      phone: p.phone,
      linkedinUrl: p.linkedinUrl,
      listName: p.icpList.name,
      owner: p.owner?.name ?? null,
      mine: p.ownerId === me.id,
      signal: p.hiringSignal,
      dueAt: p.nextDueAt!.toISOString(),
      step: { name: q.step.name, channel: q.step.channel, position: q.step.position, index: p.currentStep, total: q.totalSteps },
      preview: { subject: preview.subject ?? null, body: preview.body },
      draft: q.draft ? { id: q.draft.id, status: q.draft.status, error: q.draft.error } : null,
    });
  }

  return (
    <>
      <PageHeader
        title="Today's activities"
        subtitle={new Date().toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" })}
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
        autoSend={Boolean(mailbox?.autoSend && mailbox.status === "CONNECTED")}
        canSend={mailbox?.status === "CONNECTED"}
        mailboxEmail={mailbox?.status === "CONNECTED" ? mailbox.email : null}
        replies={replies.map((r) => ({ id: r.id, name: fullName(r), company: r.company?.name ?? null, list: r.icpList.name, summary: r.replySummary ?? "" }))}
      />
    </>
  );
}
