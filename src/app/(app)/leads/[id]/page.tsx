import Link from "next/link";
import { notFound } from "next/navigation";
import { format, formatDistanceToNow } from "date-fns";
import { Mail, Phone, Linkedin, Building2, Pencil } from "lucide-react";
import { getLead, listUsers } from "@/lib/queries";
import { requireUser } from "@/lib/auth";
import { ActivityComposer, DeleteLeadButton, EnrichButton, LeadEmailComposer, StageSelect, TaskPanel } from "@/components/LeadActions";
import { eq } from "drizzle-orm";
import { db, schema } from "@/db";
import { leadThread } from "@/lib/mail/send-now";
import { formatUSD, fullName, regionLabel, serviceLabel, sourceLabel, stageProbability } from "@/lib/constants";

const ACTIVITY_DOT: Record<string, string> = {
  NOTE: "bg-slate-400", CALL: "bg-emerald-500", EMAIL: "bg-sky-500", MEETING: "bg-violet-500",
  STAGE_CHANGE: "bg-amber-500", TASK_DONE: "bg-emerald-400", SYSTEM: "bg-slate-300",
};

export default async function LeadPage({ params }: { params: { id: string } }) {
  const me = await requireUser();
  const [lead, users] = await Promise.all([getLead(params.id), listUsers()]);
  if (!lead || lead.workspace !== me.workspace) notFound();
  const canDelete = me.role === "ADMIN" || lead.ownerId === me.id;
  const canEmail = me.role === "ADMIN" || !lead.ownerId || lead.ownerId === me.id;
  const [mailbox, profile] = await Promise.all([
    db.query.mailboxes.findFirst({ where: eq(schema.mailboxes.userId, me.id) }),
    db.query.users.findFirst({ where: eq(schema.users.id, me.id), columns: { signature: true } }),
  ]);
  const connected = mailbox?.status === "CONNECTED" ? mailbox : null;
  const thread = connected ? await leadThread(lead.id, connected.id) : null;

  return (
    <div className="mx-auto max-w-6xl">
      <div className="mb-1 text-sm"><Link href="/leads" className="text-slate-500 hover:text-slate-800">← Leads</Link></div>
      <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="font-display text-[30px] font-bold leading-tight">{fullName(lead)}</h1>
          <p className="text-slate-600">
            {lead.title}{lead.title && lead.company ? " at " : ""}{lead.company?.name}
          </p>
          <p className="mt-1 text-xs text-slate-500">
            In current stage {formatDistanceToNow(lead.stageChangedAt)} · last contacted{" "}
            {lead.lastContactedAt ? formatDistanceToNow(lead.lastContactedAt, { addSuffix: true }) : "never"}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <StageSelect leadId={lead.id} stage={lead.stage} />
          <Link href={`/leads/${lead.id}/edit`} className="btn-secondary"><Pencil size={14} /> Edit</Link>
          {canDelete && <DeleteLeadButton leadId={lead.id} />}
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-4 lg:col-span-2">
          {canEmail && (
            <LeadEmailComposer
              leadId={lead.id}
              to={lead.email}
              firstName={lead.firstName}
              fromEmail={connected?.email ?? null}
              mailboxIssue={mailbox && !connected ? `your mailbox ${mailbox.email} needs to be reconnected in Settings.` : null}
              threadSubject={thread?.subject ?? null}
              signature={profile?.signature ?? null}
            />
          )}
          <ActivityComposer leadId={lead.id} />
          <div className="card p-4">
            <h2 className="mb-4 text-sm font-semibold">Activity</h2>
            {lead.activities.length === 0 ? (
              <p className="text-sm text-slate-500">Nothing logged yet.</p>
            ) : (
              <ol className="relative space-y-4 border-l border-[#E7E9F0] pl-5">
                {lead.activities.map((a) => (
                  <li key={a.id} className="relative">
                    <span className={`absolute -left-[25px] top-1.5 h-2.5 w-2.5 rounded-full ring-4 ring-white ${ACTIVITY_DOT[a.type]}`} />
                    <div className="text-xs text-slate-500">
                      <span className="font-medium text-slate-700">{a.type.replace("_", " ").toLowerCase()}</span>
                      {" · "}{a.user?.name ?? "System"}{" · "}{format(a.createdAt, "d MMM yyyy, HH:mm")}
                    </div>
                    <p className="mt-0.5 whitespace-pre-wrap text-sm">{a.body}</p>
                  </li>
                ))}
              </ol>
            )}
          </div>
        </div>

        <div className="space-y-4">
          <TaskPanel leadId={lead.id} tasks={lead.tasks} users={users} />
          <div className="card space-y-3 p-4 text-sm">
            <h2 className="text-sm font-semibold">Details</h2>
            <dl className="grid grid-cols-[auto,1fr] gap-x-3 gap-y-2">
              <dt className="text-slate-500">Deal value</dt>
              <dd className="tabular-nums">{formatUSD(lead.dealValue)}{lead.dealValue ? <span className="text-slate-400"> · {Math.round(stageProbability(lead.stage) * 100)}% weighted</span> : null}</dd>
              <dt className="text-slate-500">Region</dt><dd>{regionLabel(lead.region)}</dd>
              <dt className="text-slate-500">Service</dt><dd>{serviceLabel(lead.serviceLine)}</dd>
              <dt className="text-slate-500">Source</dt><dd>{sourceLabel(lead.source)}</dd>
              <dt className="text-slate-500">Owner</dt><dd>{lead.owner?.name ?? "Unassigned"}</dd>
              {lead.hiringFor && (<><dt className="text-slate-500">Needs</dt><dd>{lead.hiringFor}</dd></>)}
              {lead.stage === "LOST" && lead.lostReason && (<><dt className="text-slate-500">Lost reason</dt><dd>{lead.lostReason}</dd></>)}
            </dl>
            <div className="space-y-1.5 border-t border-slate-100 pt-3">
              {lead.email && <a href={`mailto:${lead.email}`} className="flex items-center gap-2 text-brand-600 hover:underline"><Mail size={14} />{lead.email}</a>}
              {lead.phone && <a href={`tel:${lead.phone}`} className="flex items-center gap-2 text-brand-600 hover:underline"><Phone size={14} />{lead.phone}</a>}
              {lead.linkedinUrl && <a href={lead.linkedinUrl} target="_blank" rel="noreferrer" className="flex items-center gap-2 text-brand-600 hover:underline"><Linkedin size={14} />LinkedIn</a>}
            </div>
            {lead.company && (
              <div className="space-y-1 border-t border-slate-100 pt-3">
                <div className="flex items-center gap-2 font-medium"><Building2 size={14} />{lead.company.name}</div>
                <div className="text-slate-500">
                  {[lead.company.industry, lead.company.employeeCount ? `${lead.company.employeeCount} employees` : null, lead.company.country].filter(Boolean).join(" · ")}
                </div>
                {lead.company.domain && <a className="text-brand-600 hover:underline" href={`https://${lead.company.domain}`} target="_blank" rel="noreferrer">{lead.company.domain}</a>}
              </div>
            )}
            {(lead.apolloPersonId || lead.apolloContactId) && !lead.email && (
              <div className="border-t border-slate-100 pt-3"><EnrichButton leadId={lead.id} /></div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
