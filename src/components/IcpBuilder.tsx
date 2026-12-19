"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import type { IcpCriteria } from "@/db/schema";
import type { ApolloProspect } from "@/lib/apollo";
import { createIcpAndImport, previewIcp } from "@/lib/inside-actions";
import {
  DECISION_TITLES, EMPLOYEE_RANGES, HIRING_ROLES, INDUSTRIES, JOB_LOCATIONS, LOCATIONS, REGIONS, SERVICE_LINES,
} from "@/lib/constants";

type Person = ApolloProspect & { alreadyInCrm?: boolean };

function Chips({ options, value, onChange, custom }: { options: { value: string; label: string }[]; value: string[]; onChange: (v: string[]) => void; custom?: boolean }) {
  const [extra, setExtra] = useState("");
  const all = [...options, ...value.filter((v) => !options.some((o) => o.value === v)).map((v) => ({ value: v, label: v }))];
  return (
    <div className="flex flex-wrap gap-1.5">
      {all.map((o) => (
        <button type="button" key={o.value} onClick={() => onChange(value.includes(o.value) ? value.filter((x) => x !== o.value) : [...value, o.value])}
          className={clsx("rounded-md border px-2.5 py-1.5 text-sm", value.includes(o.value) ? "border-brand-500 bg-brand-50 text-brand-700" : "border-slate-300 bg-white text-slate-700")}>
          {o.label}
        </button>
      ))}
      {custom && (
        <input className="input w-40 py-1.5" placeholder="+ Add other" value={extra} onChange={(e) => setExtra(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && extra.trim()) { e.preventDefault(); onChange([...value, extra.trim()]); setExtra(""); } }} />
      )}
    </div>
  );
}
const opts = (a: string[]) => a.map((v) => ({ value: v, label: v }));

export function IcpBuilder({ users, meId, apolloConfigured }: { users: { id: string; name: string }[]; meId: string; apolloConfigured: boolean }) {
  const router = useRouter();
  const [name, setName] = useState("UAE SaaS hiring Java & DevOps");
  const [region, setRegion] = useState("MIDDLE_EAST");
  const [serviceLine, setServiceLine] = useState("STAFF_AUGMENTATION");
  const [ownerId, setOwnerId] = useState(meId);
  const [dailyLimit, setDailyLimit] = useState(25);
  const revealEmails = true; // always: needed to check the email is verified
  const [autoRefill, setAutoRefill] = useState(true);
  const [c, setC] = useState<IcpCriteria>({
    titles: ["CTO", "VP Engineering", "Head of Engineering"],
    locations: ["United Arab Emirates"],
    employeeRanges: ["51,200", "201,500"],
    industries: [],
    hiringRoles: ["Java Developer", "DevOps Engineer"],
    jobLocations: ["United Arab Emirates", "Remote"],
    minOpenJobs: 2,
    postedWithinDays: 30,
  });
  const set = <K extends keyof IcpCriteria>(k: K, v: IcpCriteria[K]) => setC((x) => ({ ...x, [k]: v }));
  const [page, setPage] = useState(1);
  const [result, setResult] = useState<{ people: Person[]; total: number; pages: number } | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const search = (p = 1) =>
    start(async () => {
      setError(null);
      const r = await previewIcp(c, p);
      if (!r.ok) return setError(r.error);
      setPage(p);
      setResult({ people: r.result.prospects, total: r.result.totalEntries, pages: r.result.totalPages });
      setPicked(new Set(r.result.prospects.filter((x) => !x.alreadyInCrm).map((x) => x.apolloId)));
    });

  const create = (withPeople: boolean) =>
    start(async () => {
      setError(null);
      const people = withPeople && result ? result.people.filter((p) => picked.has(p.apolloId)) : [];
      const r = await createIcpAndImport({ name, region, serviceLine, ownerId, dailyLimit, revealEmails, autoRefill, criteria: c }, people);
      if (!r.ok) return setError(r.error);
      router.push(`/icp/${r.listId}?imported=${r.result.imported}&skipped=${r.result.skipped}&unverified=${r.result.notVerified}&nolinkedin=${r.result.noLinkedin}`);
    });

  return (
    <div className="space-y-5">
      <section className="card grid gap-4 p-5 sm:grid-cols-2 lg:grid-cols-3">
        <div className="sm:col-span-2 lg:col-span-1"><label className="label">List name</label><input className="input" value={name} onChange={(e) => setName(e.target.value)} /></div>
        <div><label className="label">Region</label><select className="input" value={region} onChange={(e) => setRegion(e.target.value)}>{REGIONS.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}</select></div>
        <div><label className="label">Service line</label><select className="input" value={serviceLine} onChange={(e) => setServiceLine(e.target.value)}>{SERVICE_LINES.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}</select></div>
        <div><label className="label">Assign to</label><select className="input" value={ownerId} onChange={(e) => setOwnerId(e.target.value)}>{users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select></div>
        <div><label className="label">New prospects per day</label><input className="input" type="number" min={1} max={200} value={dailyLimit} onChange={(e) => setDailyLimit(Number(e.target.value))} /></div>
        <div className="flex flex-col justify-end gap-1.5 text-sm">
          <label className="flex items-center gap-2"><input type="checkbox" checked={autoRefill} onChange={(e) => setAutoRefill(e.target.checked)} /> Refill from Apollo every morning</label>
          <p className="text-slate-600">Only people with a <b>verified email</b> and a <b>LinkedIn profile</b> are added. Emails are revealed on import (uses Apollo credits).</p>
        </div>
      </section>

      <section className="card space-y-4 border-emerald-200 bg-emerald-50/40 p-5">
        <div>
          <h2 className="text-sm font-semibold">Hiring signals</h2>
          <p className="text-xs text-slate-600">Only companies with matching active job postings in Apollo. The intro email mentions the role they are hiring for.</p>
        </div>
        <div><label className="label">Roles the company is hiring for</label><Chips options={opts(HIRING_ROLES)} value={c.hiringRoles} onChange={(v) => set("hiringRoles", v)} custom /></div>
        <div><label className="label">Where the jobs are</label><Chips options={opts(JOB_LOCATIONS)} value={c.jobLocations} onChange={(v) => set("jobLocations", v)} custom /></div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div><label className="label">Job posted within</label>
            <select className="input" value={c.postedWithinDays ?? ""} onChange={(e) => set("postedWithinDays", e.target.value ? Number(e.target.value) : undefined)}>
              <option value="">Any time</option>{[7, 14, 30, 60, 90].map((d) => <option key={d} value={d}>Last {d} days</option>)}
            </select>
          </div>
          <div><label className="label">Minimum open roles at the company</label><input className="input" type="number" min={0} value={c.minOpenJobs ?? ""} onChange={(e) => set("minOpenJobs", e.target.value ? Number(e.target.value) : undefined)} /></div>
        </div>
      </section>

      <section className="card space-y-4 p-5">
        <div><label className="label">Decision-maker job titles (who to contact)</label><Chips options={opts(DECISION_TITLES)} value={c.titles} onChange={(v) => set("titles", v)} custom /></div>
        <div><label className="label">Company location</label><Chips options={opts(LOCATIONS)} value={c.locations} onChange={(v) => set("locations", v)} custom /></div>
        <div><label className="label">Company size (employees)</label><Chips options={EMPLOYEE_RANGES} value={c.employeeRanges} onChange={(v) => set("employeeRanges", v)} /></div>
        <div><label className="label">Industry keywords</label><Chips options={opts(INDUSTRIES)} value={c.industries} onChange={(v) => set("industries", v)} custom /></div>
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <button className="btn-primary" onClick={() => search(1)} disabled={pending || !apolloConfigured}>{pending ? "Working…" : "Search Apollo"}</button>
          <button className="btn-secondary" onClick={() => create(false)} disabled={pending}>Create list without importing</button>
          {!apolloConfigured && <span className="text-sm text-amber-700">Set APOLLO_API_KEY to search Apollo.</span>}
          {error && <span className="text-sm text-red-600">{error}</span>}
        </div>
      </section>

      {result && (
        <section className="card space-y-3 p-5">
          <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
            <span><b>{result.total.toLocaleString()}</b> people match · page {page} of {result.pages} · {picked.size} selected</span>
            <div className="flex gap-2">
              {page > 1 && <button className="btn-secondary" onClick={() => search(page - 1)} disabled={pending}>Previous</button>}
              {page < result.pages && <button className="btn-secondary" onClick={() => search(page + 1)} disabled={pending}>Next</button>}
              <button className="btn-primary" onClick={() => create(true)} disabled={pending || picked.size === 0}>Create list & start sequence for {picked.size}</button>
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px]">
              <thead className="border-b border-[#E7E9F0]"><tr><th className="th w-8"></th><th className="th">Name</th><th className="th">Title</th><th className="th">Company</th><th className="th">Location</th></tr></thead>
              <tbody className="divide-y divide-[#EEF0F4]">
                {result.people.map((p) => (
                  <tr key={p.apolloId} className={p.alreadyInCrm ? "text-slate-400" : ""}>
                    <td className="td"><input type="checkbox" disabled={p.alreadyInCrm} checked={picked.has(p.apolloId)} aria-label={`Select ${p.firstName}`}
                      onChange={() => setPicked((s) => { const n = new Set(s); n.has(p.apolloId) ? n.delete(p.apolloId) : n.add(p.apolloId); return n; })} /></td>
                    <td className="td font-medium">{p.firstName} {p.lastName}{p.alreadyInCrm && <span className="badge ml-2 bg-slate-100 text-slate-500">In CRM</span>}</td>
                    <td className="td">{p.title}</td>
                    <td className="td">{p.company.name}{p.company.employeeCount ? <span className="text-xs text-slate-500"> · {p.company.employeeCount} emp.</span> : null}</td>
                    <td className="td text-slate-600">{[p.city, p.country].filter(Boolean).join(", ")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-xs text-slate-500">Apollo only returns people with a verified email. On import, each email is revealed and checked, and anyone without a verified email or a LinkedIn profile is left out. Each company&apos;s matching job post is attached as its hiring signal.</p>
        </section>
      )}
    </div>
  );
}
