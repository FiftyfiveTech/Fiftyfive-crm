import Link from "next/link";
import { notFound } from "next/navigation";
import { format } from "date-fns";
import { requireUser } from "@/lib/auth";
import { getProspect } from "@/lib/services/inside-sales";
import { ChannelIcon, ProspectStatusBadge, SignalBadge, StepDots } from "@/components/inside";
import { ReplyButton } from "@/components/ReplyDialog";

const KIND: Record<string, string> = { SENT: "sent", DONE: "done", SKIPPED: "skipped", REPLY: "replied", BOUNCE: "bounced", NOTE: "note", SYSTEM: "system" };

export default async function ProspectPage({ params }: { params: { id: string } }) {
  await requireUser();
  const p = await getProspect(params.id);
  if (!p) notFound();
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
        <div className="flex gap-2">
          {p.leadId ? <Link href={`/leads/${p.leadId}`} className="btn-primary">Open lead</Link> : p.status !== "CONVERTED" && <ReplyButton prospectId={p.id} name={name} defaultNote={p.status === "REPLIED" ? p.replySummary ?? "" : ""} label={p.status === "REPLIED" ? "Handle reply" : "Got a reply"} />}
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
                      <b className="text-slate-800">{p.steps.find((s) => s.position === t.stepPosition)?.name ?? (t.kind === "REPLY" ? "Reply" : "Update")}</b> {KIND[t.kind]}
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
            <StepDots total={p.steps.length} current={p.currentStep} active={p.status === "ACTIVE"} />
            <ul className="mt-3 space-y-1.5">
              {p.steps.map((s, i) => (
                <li key={s.id} className={`flex items-center gap-2 ${i < p.currentStep ? "text-slate-400 line-through" : i === p.currentStep && p.status === "ACTIVE" ? "font-medium" : ""}`}>
                  <span className="w-12 text-xs text-slate-500">Day {s.dayOffset + 1}</span>{s.name}
                </li>
              ))}
            </ul>
            {p.status === "ACTIVE" && p.nextDueAt && <p className="mt-3 text-xs text-slate-500">Next touch: {format(p.nextDueAt, "EEE d MMM")}</p>}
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
