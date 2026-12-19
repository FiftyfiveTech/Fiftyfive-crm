"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { formatDistanceToNow } from "date-fns";
import clsx from "clsx";
import type { Workspace } from "@/db/schema";
import { WORKSPACE_INFO, WORKSPACE_LIST } from "@/lib/constants";
import { inviteMember, resendInvite, revokeInvite, setMemberActive, updateMember } from "@/lib/inside-actions";

type Role = "ADMIN" | "REP";
type U = { id: string; name: string; email: string; role: Role; workspaces: Workspace[]; status: string; createdAt: string };
type I = { id: string; email: string; role: Role; workspaces: Workspace[]; expiresAt: string; lastSentAt: string | null; invitedBy: string | null };
type L = { id: string; action: string; details: unknown; createdAt: string; by: string | null };
type Sent = { email: string; link: string; emailed: boolean; from: string | null; emailError: string | null };

const roleLabel = (r: Role) => (r === "ADMIN" ? "Admin" : "Team member");

function WsPicker({ role, value, onChange, idPrefix }: { role: Role; value: Workspace[]; onChange: (v: Workspace[]) => void; idPrefix: string }) {
  if (role === "ADMIN") return <p className="text-xs text-slate-500">Admins can use both workspaces.</p>;
  return (
    <div className="flex flex-wrap gap-2">
      {WORKSPACE_LIST.map((w) => (
        <label key={w} htmlFor={`${idPrefix}-${w}`} className={clsx("flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-sm", value.includes(w) ? "border-brand-500 bg-brand-50" : "border-[#E7E9F0] bg-white")}>
          <input id={`${idPrefix}-${w}`} type="checkbox" checked={value.includes(w)} onChange={() => onChange(value.includes(w) ? value.filter((x) => x !== w) : [...value, w])} />
          {WORKSPACE_INFO[w].full}
        </label>
      ))}
    </div>
  );
}

function SentNotice({ s, onClose }: { s: Sent; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm" role="status">
      <div className="flex items-start justify-between gap-2">
        <div>
          {s.emailed ? <b>Invite sent to {s.email} from {s.from}.</b> : <b>Invite created for {s.email}.</b>}{" "}
          {!s.emailed && (s.emailError ? `The email couldn't be sent (${s.emailError}). ` : "Connect your Gmail or Outlook in Settings to email invites automatically. ")}
          {!s.emailed && "Copy the link and send it to them yourself."}
          {s.emailed && "You can also copy the link below."} It works once. This is the only time the link is shown.
        </div>
        <button className="btn-ghost px-2 py-1" onClick={onClose} aria-label="Close">✕</button>
      </div>
      <div className="mt-2 flex gap-2">
        <input className="input flex-1 font-mono text-xs" readOnly value={s.link} aria-label="Invite link" onFocus={(e) => e.currentTarget.select()} />
        <button className="btn-secondary" onClick={() => navigator.clipboard.writeText(s.link).then(() => setCopied(true))}>{copied ? "Copied" : "Copy link"}</button>
      </div>
    </div>
  );
}

export function TeamClient({ meId, users, invites, log, mailbox }: { meId: string; users: U[]; invites: I[]; log: L[]; mailbox: string | null }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState<Sent | null>(null);
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<Role>("REP");
  const [ws, setWs] = useState<Workspace[]>(["SOFTWARE"]);
  const [edit, setEdit] = useState<{ id: string; role: Role; workspaces: Workspace[] } | null>(null);
  const [confirmOff, setConfirmOff] = useState<U | null>(null);

  const run = (fn: () => Promise<{ ok: boolean; error?: string }>, after?: () => void) =>
    start(async () => {
      setError(null);
      const r = await fn();
      if (!r.ok) return setError(r.error ?? "Something went wrong");
      after?.();
      router.refresh();
    });

  const invite = (e: React.FormEvent) => {
    e.preventDefault();
    start(async () => {
      setError(null);
      const r = await inviteMember({ email, role, workspaces: ws });
      if (!r.ok) return setError(r.error);
      setSent(r);
      setEmail("");
      router.refresh();
    });
  };
  const active = users.filter((u) => u.status === "ACTIVE");
  const inactive = users.filter((u) => u.status !== "ACTIVE");

  return (
    <div className="grid gap-5 xl:grid-cols-[1fr_340px]">
      <div className="space-y-5">
        <section className="card space-y-3 p-5">
          <h2 className="text-sm font-semibold">Invite someone</h2>
          <form onSubmit={invite} className="space-y-3">
            <div className="grid gap-3 sm:grid-cols-[1fr_200px]">
              <div>
                <label className="label" htmlFor="invEmail">Email (this becomes their username)</label>
                <input id="invEmail" className="input" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@fiftyfivetech.io" maxLength={200} />
              </div>
              <div>
                <label className="label" htmlFor="invRole">Role</label>
                <select id="invRole" className="input" value={role} onChange={(e) => setRole(e.target.value as Role)}>
                  <option value="REP">Team member</option>
                  <option value="ADMIN">Admin</option>
                </select>
              </div>
            </div>
            <div>
              <span className="label">Workspace</span>
              <WsPicker role={role} value={ws} onChange={setWs} idPrefix="inv" />
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <button className="btn-primary" disabled={pending}>{pending ? "Sending…" : "Send invite"}</button>
              <span className="text-xs text-slate-500">{mailbox ? `Sent from ${mailbox}.` : "No mailbox connected: you'll get a link to send yourself."}</span>
            </div>
          </form>
          {sent && <SentNotice s={sent} onClose={() => setSent(null)} />}
          {error && <p className="text-sm text-red-700" role="alert">{error}</p>}
        </section>

        {invites.length > 0 && (
          <section className="card p-5">
            <h2 className="mb-2 text-sm font-semibold">Pending invites ({invites.length})</h2>
            <table className="w-full text-sm">
              <tbody className="divide-y divide-[#EEF0F4]">
                {invites.map((i) => {
                  const expired = new Date(i.expiresAt) <= new Date();
                  return (
                    <tr key={i.id}>
                      <td className="py-2 pr-3"><div className="font-medium">{i.email}</div><div className="text-xs text-slate-500">{roleLabel(i.role)} · {i.workspaces.map((w) => WORKSPACE_INFO[w].name).join(", ")}{i.invitedBy ? ` · by ${i.invitedBy}` : ""}</div></td>
                      <td className={clsx("py-2 pr-3 text-xs", expired ? "text-amber-700" : "text-slate-500")}>{expired ? "Expired" : `Expires ${formatDistanceToNow(new Date(i.expiresAt), { addSuffix: true })}`}</td>
                      <td className="py-2 text-right whitespace-nowrap">
                        <button className="btn-ghost px-2 py-1 text-xs" disabled={pending} onClick={() => start(async () => { setError(null); const r = await resendInvite(i.id); if (!r.ok) return setError(r.error); setSent(r); router.refresh(); })}>Resend</button>
                        <button className="btn-ghost px-2 py-1 text-xs text-red-700" disabled={pending} onClick={() => run(() => revokeInvite(i.id))}>Revoke</button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <p className="mt-2 text-xs text-slate-500">Resend makes a new link; the old one stops working.</p>
          </section>
        )}

        <section className="card p-5">
          <h2 className="mb-2 text-sm font-semibold">People ({active.length})</h2>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[620px] text-sm">
              <thead><tr className="border-b border-[#E7E9F0]"><th className="th pl-0">Name</th><th className="th">Role</th><th className="th">Workspaces</th><th className="th"></th></tr></thead>
              <tbody className="divide-y divide-[#EEF0F4]">
                {[...active, ...inactive].map((u) => {
                  const editing = edit?.id === u.id;
                  const off = u.status !== "ACTIVE";
                  return (
                    <tr key={u.id} className={off ? "text-slate-400" : ""}>
                      <td className="py-2 pr-3"><div className="font-medium">{u.name}{u.id === meId && <span className="text-xs text-slate-500"> (you)</span>}</div><div className="text-xs text-slate-500">{u.email}</div></td>
                      <td className="py-2 pr-3">
                        {editing ? (
                          <select className="input py-1" aria-label={`Role for ${u.name}`} value={edit.role} onChange={(e) => setEdit({ ...edit, role: e.target.value as Role })}>
                            <option value="REP">Team member</option><option value="ADMIN">Admin</option>
                          </select>
                        ) : off ? <span className="badge bg-slate-100 text-slate-500">Deactivated</span> : <span className={clsx("badge", u.role === "ADMIN" ? "bg-brand-50 text-brand-700" : "bg-slate-100 text-slate-700")}>{roleLabel(u.role)}</span>}
                      </td>
                      <td className="py-2 pr-3">
                        {editing ? <WsPicker role={edit.role} value={edit.workspaces} onChange={(w) => setEdit({ ...edit, workspaces: w })} idPrefix={`e-${u.id}`} />
                          : <span className="text-xs">{(u.role === "ADMIN" ? (["SOFTWARE", "GAMING"] as Workspace[]) : u.workspaces).map((w) => WORKSPACE_INFO[w].name).join(" · ")}</span>}
                      </td>
                      <td className="py-2 text-right whitespace-nowrap">
                        {editing ? (
                          <>
                            <button className="btn-primary px-3 py-1 text-xs" disabled={pending} onClick={() => run(() => updateMember(u.id, edit), () => setEdit(null))}>Save</button>
                            <button className="btn-ghost px-2 py-1 text-xs" onClick={() => setEdit(null)}>Cancel</button>
                          </>
                        ) : off ? (
                          <button className="btn-ghost px-2 py-1 text-xs" disabled={pending} onClick={() => run(() => setMemberActive(u.id, true))}>Reactivate</button>
                        ) : (
                          <>
                            <button className="btn-ghost px-2 py-1 text-xs" onClick={() => setEdit({ id: u.id, role: u.role, workspaces: u.workspaces })}>Edit</button>
                            {u.id !== meId && <button className="btn-ghost px-2 py-1 text-xs text-red-700" onClick={() => setConfirmOff(u)}>Deactivate</button>}
                          </>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      </div>

      <aside className="space-y-5">
        <section className="card space-y-2 p-5 text-sm">
          <h2 className="font-semibold">How access works</h2>
          <p><b>Admin:</b> both workspaces, can invite people, change roles and workspaces, and deactivate accounts.</p>
          <p><b>Team member:</b> works in the workspaces you pick and sees the whole team&apos;s data there.</p>
          <p>Deactivated people can&apos;t sign in or use Claude; their leads and history stay. There&apos;s always at least one admin.</p>
        </section>
        <section className="card p-5 text-sm">
          <h2 className="mb-2 font-semibold">Recent changes</h2>
          {log.length === 0 ? <p className="text-slate-500">Nothing yet.</p> : (
            <ul className="space-y-1.5">
              {log.map((l) => {
                const d = (l.details ?? {}) as { email?: string };
                const what = { "team.invite": "invited", "team.invite_resend": "resent invite to", "team.invite_revoke": "revoked invite for", "team.invite_accept": "joined:", "team.update": "changed access for", "team.deactivate": "deactivated", "team.reactivate": "reactivated" }[l.action] ?? l.action;
                return <li key={l.id}><b>{l.by ?? "Someone"}</b> {what} {d.email} <span className="text-xs text-slate-500">· {formatDistanceToNow(new Date(l.createdAt), { addSuffix: true })}</span></li>;
              })}
            </ul>
          )}
        </section>
      </aside>

      {confirmOff && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4" onClick={(e) => e.target === e.currentTarget && setConfirmOff(null)}>
          <div className="card w-full max-w-md p-5" role="dialog" aria-modal="true" aria-label="Deactivate">
            <h2 className="text-lg font-semibold">Deactivate {confirmOff.name}?</h2>
            <p className="mt-2 text-sm">They&apos;ll be signed out and can&apos;t sign in or use Claude with the CRM. Their prospects, leads and history stay. You can reactivate them later.</p>
            <div className="mt-4 flex justify-end gap-2">
              <button className="btn-secondary" onClick={() => setConfirmOff(null)}>Cancel</button>
              <button className="btn bg-red-600 text-white hover:bg-red-700" disabled={pending} onClick={() => run(() => setMemberActive(confirmOff.id, false), () => setConfirmOff(null))}>Deactivate</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
