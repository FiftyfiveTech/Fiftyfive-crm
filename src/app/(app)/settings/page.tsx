import { asc, desc, eq } from "drizzle-orm";
import { formatDistanceToNow } from "date-fns";
import { db, schema } from "@/db";
import { requireUser } from "@/lib/auth";
import { listUsers } from "@/lib/queries";
import { getDefaultSequence, stepsFor } from "@/lib/services/inside-sales";
import { addInboundSource, saveProfile, saveStep } from "@/lib/inside-actions";
import { PageHeader } from "@/components/ui";
import Link from "next/link";
import { ChangePasswordForm } from "@/components/SettingsForms";
import { dayLabel, WORKSPACE_INFO } from "@/lib/constants";
import { CheckInboundButton, InboundToggle, MailboxRow, RunWorkerButton } from "@/components/SettingsInside";
import { TEMPLATE_VARS } from "@/lib/templates";
import { usageSummary } from "@/lib/ai-usage";

export default async function SettingsPage({ searchParams }: { searchParams: { mail_error?: string; mail_connected?: string } }) {
  const me = await requireUser();
  const [users, profile, myMailboxes, allMailboxes, sources, seq, claudeActions, usage] = await Promise.all([
    listUsers(),
    db.query.users.findFirst({ where: eq(schema.users.id, me.id) }),
    db.query.mailboxes.findMany({ where: eq(schema.mailboxes.userId, me.id), orderBy: asc(schema.mailboxes.createdAt) }),
    db.query.mailboxes.findMany({ with: { user: { columns: { name: true } } }, where: eq(schema.mailboxes.status, "CONNECTED") }),
    db.query.inboundSources.findMany({ orderBy: asc(schema.inboundSources.createdAt) }),
    getDefaultSequence(me.workspace),
    db.query.auditLog.findMany({ where: eq(schema.auditLog.actor, "CLAUDE"), orderBy: desc(schema.auditLog.createdAt), limit: 15, with: undefined }),
    me.role === "ADMIN" ? usageSummary() : Promise.resolve(null),
  ]);
  const steps = await stepsFor(seq.id, me.workspace);
  const appUrl = (process.env.APP_URL || process.env.NEXTAUTH_URL || "").replace(/\/$/, "");
  const userName = (id: string | null) => users.find((u) => u.id === id)?.name ?? "—";

  return (
    <div className="max-w-5xl space-y-6">
      <PageHeader title="Settings" />
      {searchParams.mail_connected && <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900">Mailbox connected. Drafts and reply detection start on the next background run.</div>}
      {searchParams.mail_error && <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">Could not connect mailbox: {searchParams.mail_error.replace(/_/g, " ")}</div>}

      <section className="card space-y-4 p-5" id="mailbox">
        <div>
          <h2 className="text-sm font-semibold">Your mailbox</h2>
          <p className="text-sm text-slate-500">Outreach emails are sent from your own inbox and follow-ups stay in the same thread. Replies and bounces are detected every few minutes and stop the sequence.</p>
        </div>
        {myMailboxes.map((mb) => <MailboxRow key={mb.id} mb={{ ...mb, lastSyncAt: mb.lastSyncAt?.toISOString() ?? null }} />)}
        <div className="flex flex-wrap gap-2">
          <a className="btn-secondary" href="/api/mail/google/start">Connect Gmail (Google Workspace)</a>
          <a className="btn-secondary" href="/api/mail/microsoft/start">Connect Outlook (Microsoft 365)</a>
        </div>
      </section>

      <section className="card p-5">
        <h2 className="mb-3 text-sm font-semibold">Your email signature & time zone</h2>
        <form action={saveProfile} className="grid gap-3 sm:grid-cols-[1fr,14rem]">
          <textarea name="signature" rows={4} className="input" defaultValue={profile?.signature ?? ""} placeholder={"Abhishek Jangid\nSales Director, FiftyFive Technologies\n+971 58 539 1665 | +91 98180 64240"} />
          <div className="space-y-2">
            <select name="timezone" className="input" defaultValue={profile?.timezone ?? "Asia/Dubai"}>
              {["Asia/Dubai", "Asia/Qatar", "Asia/Riyadh", "Asia/Kolkata", "Europe/Stockholm", "Europe/London", "America/New_York", "America/Los_Angeles"].map((t) => <option key={t}>{t}</option>)}
            </select>
            <button className="btn-primary w-full">Save</button>
          </div>
        </form>
      </section>

      <section className="card space-y-4 p-5" id="inbound">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold">Inbound leads from email (55talent.com)</h2>
            <p className="text-sm text-slate-500">Watches a connected inbox for 55talent.com notification emails, turns each into a lead (service line 55talent) and creates a reply follow-up.</p>
          </div>
          {sources.length > 0 && <CheckInboundButton />}
        </div>
        {sources.map((s) => (
          <div key={s.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#E7E9F0] p-3 text-sm">
            <div>
              <div className="font-medium">{s.name} {!s.active && <span className="badge ml-1 bg-slate-100 text-slate-600">Paused</span>}</div>
              <div className="text-xs text-slate-500">
                Inbox {allMailboxes.find((m) => m.id === s.mailboxId)?.email ?? "(disconnected)"} · from {s.matchFrom || "anyone"}{s.matchSubject ? ` · subject contains "${s.matchSubject}"` : ""} · owner {s.ownerId ? userName(s.ownerId) : "round-robin"} · reply within {s.responseMinutes} min
                {s.lastCheckedAt ? ` · checked ${formatDistanceToNow(s.lastCheckedAt, { addSuffix: true })}` : ""}
              </div>
            </div>
            <InboundToggle id={s.id} active={s.active} />
          </div>
        ))}
        {allMailboxes.length === 0 ? (
          <p className="text-sm text-amber-700">Connect the inbox that receives 55talent.com notifications first.</p>
        ) : (
          <form action={addInboundSource} className="grid gap-2 rounded-lg bg-[#F6F7FB] p-3 sm:grid-cols-3">
            <input name="name" className="input" defaultValue="55talent.com" aria-label="Source name" />
            <select name="mailboxId" className="input" aria-label="Inbox">{allMailboxes.map((m) => <option key={m.id} value={m.id}>{m.email} ({m.user.name})</option>)}</select>
            <input name="matchFrom" className="input" defaultValue="55talent.com" placeholder="Sender or domain" aria-label="Sender or domain" />
            <input name="matchSubject" className="input" placeholder="Subject contains (optional)" aria-label="Subject contains" />
            <select name="ownerId" className="input" aria-label="Owner"><option value="">Round-robin across team</option>{users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select>
            <div className="flex gap-2"><input name="responseMinutes" type="number" className="input" defaultValue={60} min={5} aria-label="Reply within minutes" /><button className="btn-primary shrink-0">Add source</button></div>
          </form>
        )}
      </section>

      <section className="card space-y-4 p-5" id="sequence">
        <div>
          <h2 className="text-sm font-semibold">Outreach sequence · {WORKSPACE_INFO[me.workspace].full}</h2>
          <p className="text-sm text-slate-500">4 steps, each an email plus a LinkedIn action. The next step opens when both parts are done and its day has come. No reply 5 days after the closing step moves the person to the Marketing list. Switch workspace in the menu to edit the other sequence. Variables: {TEMPLATE_VARS.map((v) => `{{${v}}}`).join(" ")}. Add a fallback with a pipe, e.g. {"{{hiring_role|engineers}}"}. Follow-up emails with no subject are sent as replies in the same thread.</p>
        </div>
        {steps.map((s) => (
          <details key={s.id} className="rounded-lg border border-[#E7E9F0] p-3">
            <summary className="cursor-pointer text-sm"><b>Step {s.position + 1}</b> · {dayLabel(s.dayOffset)} · {s.name} · email{s.linkedinName ? ` + LinkedIn ${s.linkedinName.toLowerCase()}` : ""}</summary>
            <form action={saveStep.bind(null, s.id)} className="mt-3 grid gap-2">
              <div className="grid gap-2 sm:grid-cols-[1fr,8rem]">
                <input name="name" className="input" defaultValue={s.name} aria-label="Step name" />
                <input name="dayOffset" type="number" min={0} className="input" defaultValue={s.dayOffset} aria-label="Days after start" title="Days after the prospect enters the sequence" />
              </div>
              <span className="label mb-0 mt-1">Email</span>
              <input name="subject" className="input" defaultValue={s.subject ?? ""} placeholder="Subject (blank = reply in thread)" aria-label="Subject" />
              <textarea name="body" rows={7} className="input" defaultValue={s.body} aria-label="Email message" />
              <span className="label mb-0 mt-1">LinkedIn {s.linkedinName ? `(${s.linkedinName.toLowerCase()})` : ""}</span>
              <textarea name="linkedinBody" rows={3} className="input" defaultValue={s.linkedinBody ?? ""} aria-label="LinkedIn message" maxLength={s.position === 0 ? 300 : 1900} placeholder={s.position === 0 ? "Connection note (LinkedIn allows 300 characters)" : "LinkedIn message"} />
              <div><button className="btn-primary">Save step</button></div>
            </form>
          </details>
        ))}
      </section>

      <section className="card space-y-3 p-5" id="claude">
        <h2 className="text-sm font-semibold">Claude</h2>
        <p className="text-sm text-slate-600"><b>In the CRM:</b> the <b>Ask Claude</b> button (bottom right) runs on the company&apos;s Anthropic API key (billed per question) and uses the same tools as the connector. It asks before sending emails, spending Apollo credits or converting prospects.</p>
        {usage && <AskClaudeUsage usage={usage} userName={userName} />}
        <p className="text-sm text-slate-600"><b>In Claude (chat, desktop, scheduled tasks):</b> add the connector below. It runs on each person&apos;s own Claude plan, not the company key.</p>
        <p className="text-sm text-slate-600">
          Lets Claude work in this CRM as each rep: build ICP lists, prepare the daily queue, draft and approve emails, triage replies, convert leads, move deals and report. Every action is recorded below.
        </p>
        <div className="rounded-lg bg-[#F6F7FB] p-3 text-sm">
          <div className="text-xs text-slate-500">Connector URL</div>
          <code className="break-all font-medium">{appUrl ? `${appUrl}/api/mcp` : "Set APP_URL to show the connector URL"}</code>
        </div>
        <ol className="list-decimal space-y-1 pl-5 text-sm text-slate-600">
          <li><b>Team plan:</b> an Owner adds it under Organization settings → Connectors → Add → Custom → Web, using the URL above. Each rep then clicks Connect and signs in with their CRM account.</li>
          <li><b>Individual Pro/Max plan:</b> add it yourself under Settings → Connectors → Add custom connector.</li>
          <li>Optional: install the FiftyFive Sales plugin (ask your admin for it) for the daily routine, reply triage and pipeline review skills.</li>
        </ol>
        <h3 className="pt-2 text-xs font-semibold uppercase tracking-wide text-slate-500">Recent actions by Claude</h3>
        {claudeActions.length === 0 ? <p className="text-sm text-slate-500">None yet.</p> : (
          <ul className="divide-y divide-[#EEF0F4] text-sm">
            {claudeActions.map((a) => (
              <li key={a.id} className="flex justify-between gap-3 py-1.5">
                <span><b className="font-medium">{a.action}</b> <span className="text-slate-500">for {userName(a.userId)}</span></span>
                <span className="text-xs text-slate-500">{formatDistanceToNow(a.createdAt, { addSuffix: true })}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {me.role === "ADMIN" && (
        <section className="card flex flex-wrap items-center justify-between gap-3 p-5">
          <div>
            <h2 className="text-sm font-semibold">Team & access</h2>
            <p className="text-sm text-slate-500">{users.length} people. Invite people by email, choose their role and workspaces, or deactivate accounts.</p>
          </div>
          <Link href="/team" className="btn-secondary">Open Team & access</Link>
        </section>
      )}

      <section className="card p-5">
        <h2 className="mb-3 text-sm font-semibold">Change your password</h2>
        <ChangePasswordForm />
      </section>

      <section className="card space-y-2 p-5 text-sm">
        <h2 className="font-semibold">Integrations status</h2>
        <p className="text-slate-600">Apollo: {process.env.APOLLO_API_KEY ? "connected" : "not connected (set APOLLO_API_KEY)"} · Google OAuth: {process.env.GOOGLE_CLIENT_ID ? "configured" : "not configured"} · Microsoft OAuth: {process.env.MICROSOFT_CLIENT_ID ? "configured" : "not configured"} · Background jobs: {process.env.CRON_SECRET ? "cron secret set" : "set CRON_SECRET"} · Ask Claude chat: {process.env.ANTHROPIC_API_KEY ? "on" : "off (set ANTHROPIC_API_KEY)"}</p>
        {me.role === "ADMIN" && <RunWorkerButton />}
      </section>
    </div>
  );
}

const usd = (n: number) => `$${n < 10 ? n.toFixed(2) : n.toFixed(0)}`;

function AskClaudeUsage({ usage, userName }: { usage: Awaited<ReturnType<typeof usageSummary>>; userName: (id: string | null) => string }) {
  const { dailyPerUser, monthlyBudgetUsd } = usage.limits;
  const pct = monthlyBudgetUsd > 0 ? Math.min(100, Math.round((usage.monthCostUsd / monthlyBudgetUsd) * 100)) : 0;
  return (
    <div className="space-y-2 rounded-lg border border-[#E7E9F0] p-3 text-sm">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <b className="font-medium">Ask Claude usage this month</b>
        <span>
          {usd(usage.monthCostUsd)}
          {monthlyBudgetUsd > 0 && <span className="text-slate-500"> of {usd(monthlyBudgetUsd)} budget</span>}
        </span>
      </div>
      {monthlyBudgetUsd > 0 && (
        <div className="h-2 overflow-hidden rounded-full bg-[#EEF0F4]" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="Monthly budget used">
          <div className={pct >= 90 ? "h-full bg-red-500" : pct >= 70 ? "h-full bg-amber-500" : "h-full bg-claude"} style={{ width: `${pct}%` }} />
        </div>
      )}
      <p className="text-xs text-slate-500">
        {dailyPerUser > 0 || monthlyBudgetUsd > 0
          ? `Limits: ${dailyPerUser > 0 ? `${dailyPerUser} questions per rep per day (admins exempt)` : "no daily limit"} · ${monthlyBudgetUsd > 0 ? `${usd(monthlyBudgetUsd)} a month for the whole team` : "no monthly budget"}. `
          : "No usage caps are set (optional: ASSISTANT_DAILY_LIMIT, ASSISTANT_MONTHLY_BUDGET_USD). "}
        Costs are estimates from token counts; the Anthropic Console has the exact bill.
      </p>
      {usage.users.length === 0 ? <p className="text-slate-500">No questions yet this month.</p> : (
        <table className="w-full">
          <thead><tr className="border-b border-[#E7E9F0]"><th className="th pl-0">User</th><th className="th text-right">Today</th><th className="th text-right">This month</th><th className="th text-right">Est. cost</th></tr></thead>
          <tbody className="divide-y divide-[#EEF0F4]">
            {usage.users.map((u) => (
              <tr key={u.userId ?? "deleted"}><td className="py-1.5">{userName(u.userId)}</td><td className="px-3 py-1.5 text-right">{u.today}</td><td className="px-3 py-1.5 text-right">{u.questions}</td><td className="px-3 py-1.5 text-right">{usd(u.costUsd)}</td></tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
