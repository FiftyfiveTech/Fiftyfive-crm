import Link from "next/link";
import { notFound } from "next/navigation";
import { format } from "date-fns";
import { requireUser } from "@/lib/auth";
import { getProspect } from "@/lib/services/inside-sales";
import { ChannelIcon, ProspectStatusBadge, SignalBadge, StepDots } from "@/components/inside";
import { ReplyButton } from "@/components/ReplyDialog";
import { ProspectActions } from "@/components/ProspectActions";
import { MARKETING_WAIT_DAYS } from "@/lib/constants";

const KIND: Record<string, string> = { SENT: "sent", DONE: "done", SKIPPED: "skipped", REPLY: "replied", BOUNCE: "bounced", NOTE: "note", SYSTEM: "system" };

export default async function ProspectPage({ params }: { params: { id: string } }) {
  const me = await requireUser();
  const p = await getProspect(params.id);
  if (!p || p.workspace !== me.workspace) notFound();
  const canEdit = me.role === "ADMIN" || p.ownerId === me.id;
  const name = [p.firstName, p.lastName].filter(Boolean).join(" ");
  return (
    <div className="mx-auto max-w-5xl">
      <div className="mb-1 text-sm"><Link href="/prospects" className="text-slate-500 hover:text-slate-800">← Prospects</Link></div>
      <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="font-display text-[30px] font-bold leading-tight">{name}</h1>
          <p className="text-slate-600">{p.title}{p.company ? ` at ${p.company.name}` : ""}</p>
          <div className="mt-1.5 flex flex-wrap items-center gap-2"><ProspectStatusBadge status={p.status} /><SignalBadge signal={p.hiringSignal} /></div>
        </div>
        <div className="flex flex-wrap gap-2">
          {p.leadId ? <Link href={`/leads/${p.leadId}`} className="btn-primary">Open lead</Link> : p.status !== "CONVERTED" && <ReplyButton prospectId={p.id} name={name} defaultNote={p.status === "REPLIED" ? p.replySummary ?? "" : ""} label={p.status === "REPLIED" ? "Handle reply" : "Got a reply"} />}
          {canEdit && <ProspectActions id={p.id} name={name} marketing={p.status === "MARKETING"} />}
        </div>
      </div>
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="card p-4 lg:col-span-2">
          <h2 className="mb-3 text-sm font-semibold">Outreach history</h2>
          {p.touches.length === 0 ? <p className="text-sm text-slate-500">No touches yet.</p> : (
            <ol className="space-y-4">
              {p.touches.map((t) => (
                <li key={t.id} className="flex gap-3">
                  {t.channel ? <ChannelIcon channel={t.channel} /> : <span className="h-7 w-7" />}
                  <div className="min-w-0 flex-1">
                    <div className="text-xs text-slate-500">
                      <b className="text-slate-800">
                        {t.stepPosition != null ? `Step ${t.stepPosition + 1} · ${p.steps.find((s) => s.position === t.stepPosition)?.name ?? ""} ${t.channel === "LINKEDIN" ? "LinkedIn" : "email"}` : t.kind === "REPLY" ? "Reply" : "Update"}
                      </b>{" "}
                      {KIND[t.kind]}
                      {" · "}{format(t.createdAt, "d MMM yyyy, HH:mm")}{t.actor !== "USER" ? ` · ${t.actor === "CLAUDE" ? "via Claude" : "automatic"}` : ""}
                    </div>
                    {t.subject && <div className="text-sm font-medium">{t.subject}</div>}
                    {t.body && <p className={`mt-0.5 whitespace-pre-wrap text-sm ${t.kind === "REPLY" ? "rounded-lg bg-amber-50 p-2" : "text-slate-700"}`}>{t.body}</p>}
                  </div>
                </li>
              ))}
            </ol>
          )}
        </div>
        <div className="space-y-4">
          <div className="card p-4 text-sm">
            <h2 className="mb-2 font-semibold">Sequence</h2>
            <StepDots total={p.steps.length + 1} current={p.status === "MARKETING" || p.status === "FINISHED" ? p.steps.length : p.currentStep} active={["ACTIVE", "MARKETING"].includes(p.status)} />
            <ul className="mt-3 space-y-2">
              {p.steps.map((s, i) => {
                const past = i < p.currentStep, cur = i === p.currentStep && p.status === "ACTIVE";
                return (
                  <li key={s.id} className={past ? "text-slate-400" : cur ? "font-medium" : ""}>
                    <span className="inline-block w-14 text-xs text-slate-500">Day {s.dayOffset}</span>
                    {i + 1}. {s.name}
                    <div className="ml-14 text-xs text-slate-500">
                      {past ? "✓ email ✓ LinkedIn" : cur ? `${p.emailDoneAt ? "✓" : "○"} email · ${p.linkedinDoneAt || !s.linkedinBody ? "✓" : "○"} LinkedIn ${s.linkedinName ? `(${s.linkedinName.toLowerCase()})` : ""}` : `Email + LinkedIn ${s.linkedinName ? `(${s.linkedinName.toLowerCase()})` : ""}`}
                    </div>
                  </li>
                );
              })}
              <li className={p.status === "MARKETING" ? "font-medium" : ""}>
                <span className="inline-block w-14 text-xs text-slate-500">+{MARKETING_WAIT_DAYS} days</span>5. Marketing list
                <div className="ml-14 text-xs text-slate-500">
                  {p.status === "MARKETING" ? "✓ In the Marketing list" : p.status === "FINISHED" && p.finishedAt ? `On ${format(new Date(p.finishedAt.getTime() + MARKETING_WAIT_DAYS * 86_400_000), "EEE d MMM")} if no reply` : "If no reply after the closing step"}
                </div>
              </li>
            </ul>
            {p.status === "ACTIVE" && p.nextDueAt && <p className="mt-3 text-xs text-slate-500">Step {p.currentStep + 1} due: {format(p.nextDueAt, "EEE d MMM")}. The next step opens when both parts are done.</p>}
          </div>
          <div className="card space-y-1.5 p-4 text-sm">
            <h2 className="mb-1 font-semibold">Contact</h2>
            {p.email && <div>{p.email}</div>}
            {p.phone && <div>{p.phone}</div>}
            {p.linkedinUrl && <a href={p.linkedinUrl} target="_blank" rel="noreferrer" className="text-brand-600 hover:underline">LinkedIn profile</a>}
            <div className="text-slate-500">{[p.city, p.country].filter(Boolean).join(", ")}</div>
            <div className="pt-2 text-slate-500">ICP list: <Link href={`/icp/${p.icpListId}`} className="text-brand-600 hover:underline">{p.icpList.name}</Link></div>
            <div className="text-slate-500">Owner: {p.owner?.name ?? "Unassigned"}</div>
          </div>
        </div>
      </div>
    </div>
  );
}
