"use client";

import { useState, useTransition } from "react";
import Papa from "papaparse";
import clsx from "clsx";
import { importApolloProspects, importCsv, searchApollo, type CsvRow, type ImportResult } from "@/lib/actions";
import type { ApolloProspect } from "@/lib/apollo";
import { REGIONS, SERVICE_LINES, inferRegion, regionLabel } from "@/lib/constants";
import type { Region, ServiceLine } from "@/db/schema";

type Users = { id: string; name: string }[];
const EMPLOYEE_RANGES = ["1,50", "51,200", "201,500", "501,1000", "1001,5000", "5001,10000"];

function Defaults({ users, meId, value, onChange }: {
  users: Users; meId: string;
  value: { serviceLine: ServiceLine; region: Region | "AUTO"; ownerId: string };
  onChange: (v: { serviceLine: ServiceLine; region: Region | "AUTO"; ownerId: string }) => void;
}) {
  return (
    <div className="grid gap-3 sm:grid-cols-3">
      <div>
        <label className="label">Service line for imported leads</label>
        <select className="input" value={value.serviceLine} onChange={(e) => onChange({ ...value, serviceLine: e.target.value as ServiceLine })}>
          {SERVICE_LINES.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
        </select>
      </div>
      <div>
        <label className="label">Region</label>
        <select className="input" value={value.region} onChange={(e) => onChange({ ...value, region: e.target.value as Region | "AUTO" })}>
          <option value="AUTO">Auto-detect from country</option>
          {REGIONS.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
        </select>
      </div>
      <div>
        <label className="label">Owner</label>
        <select className="input" value={value.ownerId} onChange={(e) => onChange({ ...value, ownerId: e.target.value })}>
          {users.map((u) => <option key={u.id} value={u.id}>{u.name}{u.id === meId ? " (me)" : ""}</option>)}
        </select>
      </div>
    </div>
  );
}

function ResultBanner({ result }: { result: ImportResult | null }) {
  if (!result) return null;
  return (
    <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900">
      Imported <b>{result.created}</b> lead{result.created === 1 ? "" : "s"}; skipped {result.skipped} duplicate or empty row{result.skipped === 1 ? "" : "s"}.
      {result.errors.length > 0 && (
        <ul className="mt-2 list-disc pl-5 text-red-700">{result.errors.slice(0, 5).map((e) => <li key={e}>{e}</li>)}</ul>
      )}
    </div>
  );
}

export function ImportClient({ users, meId, apolloConfigured }: { users: Users; meId: string; apolloConfigured: boolean }) {
  const [tab, setTab] = useState<"apollo" | "csv">(apolloConfigured ? "apollo" : "csv");
  return (
    <div className="max-w-6xl space-y-4">
      <div className="flex gap-1 rounded-lg border border-slate-300 bg-white p-0.5 text-sm w-fit">
        {(["apollo", "csv"] as const).map((t) => (
          <button key={t} onClick={() => setTab(t)} className={clsx("rounded-md px-4 py-1.5", tab === t ? "bg-slate-100 font-medium" : "text-slate-600")}>
            {t === "apollo" ? "Apollo" : "CSV upload"}
          </button>
        ))}
      </div>
      {tab === "apollo" ? <ApolloImport users={users} meId={meId} configured={apolloConfigured} /> : <CsvImport users={users} meId={meId} />}
    </div>
  );
}

function ApolloImport({ users, meId, configured }: { users: Users; meId: string; configured: boolean }) {
  const [mode, setMode] = useState<"contacts" | "people">("contacts");
  const [form, setForm] = useState({ keywords: "", titles: "CTO, VP Engineering, Head of Engineering, Engineering Manager", locations: "United Arab Emirates, Qatar", ranges: ["51,200", "201,500"] });
  const [page, setPage] = useState(1);
  const [data, setData] = useState<{ prospects: ApolloProspect[]; totalPages: number; totalEntries: number; existing: Set<string> } | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [defaults, setDefaults] = useState({ serviceLine: "STAFF_AUGMENTATION" as ServiceLine, region: "AUTO" as Region | "AUTO", ownerId: meId });
  const [pending, start] = useTransition();

  if (!configured) {
    return (
      <div className="card p-5 text-sm">
        <h2 className="mb-1 font-semibold">Connect Apollo</h2>
        <p className="text-slate-600">Set <code className="rounded bg-slate-100 px-1">APOLLO_API_KEY</code> in your environment (Apollo → Settings → Integrations → API, create a master key) and restart the app.</p>
      </div>
    );
  }

  const run = (p = 1) =>
    start(async () => {
      setError(null); setResult(null);
      const res = await searchApollo({ mode, keywords: form.keywords, titles: form.titles, locations: form.locations, employeeRanges: form.ranges, page: p });
      if (!res.ok) { setError(res.error); return; }
      setPage(p);
      setData({ ...res.result, existing: new Set(res.existingIds) });
      setSelected(new Set(res.result.prospects.filter((x) => !res.existingIds.includes(x.apolloId)).map((x) => x.apolloId)));
    });

  const doImport = () =>
    start(async () => {
      if (!data) return;
      const chosen = data.prospects.filter((p) => selected.has(p.apolloId));
      const r = await importApolloProspects(chosen, defaults);
      setResult(r);
      setData({ ...data, existing: new Set([...data.existing, ...chosen.map((c) => c.apolloId)]) });
      setSelected(new Set());
    });

  const toggle = (id: string) => setSelected((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });

  return (
    <div className="space-y-4">
      <div className="card space-y-4 p-5">
        <div className="flex gap-4 text-sm">
          <label className="flex items-center gap-2"><input type="radio" checked={mode === "contacts"} onChange={() => setMode("contacts")} /> My Apollo contacts <span className="text-slate-500">(saved, with emails)</span></label>
          <label className="flex items-center gap-2"><input type="radio" checked={mode === "people"} onChange={() => setMode("people")} /> Apollo people search <span className="text-slate-500">(emails revealed later, uses credits)</span></label>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className={mode === "contacts" ? "sm:col-span-2" : ""}>
            <label className="label">Keywords</label>
            <input className="input" value={form.keywords} onChange={(e) => setForm({ ...form, keywords: e.target.value })} placeholder={mode === "contacts" ? "Name, company, title…" : "e.g. fintech, SaaS"} />
          </div>
          {mode === "people" && (
            <>
              <div>
                <label className="label">Job titles (comma-separated)</label>
                <input className="input" value={form.titles} onChange={(e) => setForm({ ...form, titles: e.target.value })} />
              </div>
              <div>
                <label className="label">Company locations (comma-separated)</label>
                <input className="input" value={form.locations} onChange={(e) => setForm({ ...form, locations: e.target.value })} />
              </div>
              <div>
                <label className="label">Company size</label>
                <div className="flex flex-wrap gap-1.5">
                  {EMPLOYEE_RANGES.map((r) => (
                    <button type="button" key={r} onClick={() => setForm({ ...form, ranges: form.ranges.includes(r) ? form.ranges.filter((x) => x !== r) : [...form.ranges, r] })}
                      className={clsx("rounded-md border px-2 py-1 text-xs", form.ranges.includes(r) ? "border-brand-500 bg-brand-50 text-brand-700" : "border-slate-300 text-slate-600")}>
                      {r.replace(",", "–")}
                    </button>
                  ))}
                </div>
              </div>
            </>
          )}
        </div>
        <div className="flex items-center gap-3">
          <button className="btn-primary" onClick={() => run(1)} disabled={pending}>{pending ? "Searching…" : "Search Apollo"}</button>
          {error && <span className="text-sm text-red-600">{error}</span>}
        </div>
      </div>

      {data && (
        <div className="card space-y-4 p-5">
          <Defaults users={users} meId={meId} value={defaults} onChange={setDefaults} />
          <div className="flex items-center justify-between text-sm">
            <span className="text-slate-600">{data.totalEntries.toLocaleString()} results · page {page} of {data.totalPages} · {selected.size} selected</span>
            <div className="flex gap-2">
              {page > 1 && <button className="btn-secondary" onClick={() => run(page - 1)} disabled={pending}>Previous</button>}
              {page < data.totalPages && <button className="btn-secondary" onClick={() => run(page + 1)} disabled={pending}>Next</button>}
              <button className="btn-primary" onClick={doImport} disabled={pending || selected.size === 0}>Import {selected.size} lead{selected.size === 1 ? "" : "s"}</button>
            </div>
          </div>
          <ResultBanner result={result} />
          <div className="overflow-x-auto">
            <table className="w-full min-w-[800px]">
              <thead className="border-b border-[#E7E9F0]"><tr>
                <th className="th w-8"><input type="checkbox" aria-label="Select all"
                  checked={data.prospects.filter((p) => !data.existing.has(p.apolloId)).every((p) => selected.has(p.apolloId))}
                  onChange={(e) => setSelected(e.target.checked ? new Set(data.prospects.filter((p) => !data.existing.has(p.apolloId)).map((p) => p.apolloId)) : new Set())} /></th>
                <th className="th">Name</th><th className="th">Title</th><th className="th">Company</th><th className="th">Email</th><th className="th">Region</th>
              </tr></thead>
              <tbody className="divide-y divide-[#EEF0F4]">
                {data.prospects.map((p) => {
                  const exists = data.existing.has(p.apolloId);
                  return (
                    <tr key={p.apolloId} className={exists ? "text-slate-400" : ""}>
                      <td className="td"><input type="checkbox" disabled={exists} checked={selected.has(p.apolloId)} onChange={() => toggle(p.apolloId)} aria-label={`Select ${p.firstName}`} /></td>
                      <td className="td font-medium">{p.firstName} {p.lastName}{exists && <span className="ml-2 badge bg-slate-100 text-slate-500">In CRM</span>}</td>
                      <td className="td">{p.title}</td>
                      <td className="td">{p.company.name}{p.company.employeeCount ? <span className="text-xs text-slate-500"> · {p.company.employeeCount}</span> : null}</td>
                      <td className="td">{p.email ?? <span className="text-slate-400">locked</span>}</td>
                      <td className="td text-slate-600">{regionLabel(defaults.region === "AUTO" ? inferRegion(p.company.country ?? p.country) : defaults.region).split(" (")[0]}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

function CsvImport({ users, meId }: { users: Users; meId: string }) {
  const [rows, setRows] = useState<CsvRow[]>([]);
  const [fileName, setFileName] = useState("");
  const [result, setResult] = useState<ImportResult | null>(null);
  const [defaults, setDefaults] = useState({ serviceLine: "STAFF_AUGMENTATION" as ServiceLine, region: "AUTO" as Region | "AUTO", ownerId: meId });
  const [pending, start] = useTransition();
  const headers = rows[0] ? Object.keys(rows[0]) : [];

  return (
    <div className="card space-y-4 p-5">
      <div>
        <label className="label">CSV file</label>
        <input type="file" accept=".csv,text/csv" className="text-sm"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (!file) return;
            setFileName(file.name); setResult(null);
            Papa.parse<CsvRow>(file, { header: true, skipEmptyLines: true, complete: (r) => setRows(r.data) });
          }} />
        <p className="mt-1 text-xs text-slate-500">
          Recognised columns: First Name, Last Name (or Name), Title, Email, Phone, LinkedIn, Company, Website/Domain, Country, Hiring For, Deal Value. Apollo CSV exports work as-is.
        </p>
      </div>
      {rows.length > 0 && (
        <>
          <Defaults users={users} meId={meId} value={defaults} onChange={setDefaults} />
          <div className="text-sm text-slate-600">{fileName}: {rows.length} rows. Preview:</div>
          <div className="overflow-x-auto rounded-lg border border-[#E7E9F0]">
            <table className="w-full text-xs">
              <thead className="bg-[#F6F7FB]"><tr>{headers.slice(0, 8).map((h) => <th key={h} className="th">{h}</th>)}</tr></thead>
              <tbody className="divide-y divide-[#EEF0F4]">
                {rows.slice(0, 5).map((r, i) => <tr key={i}>{headers.slice(0, 8).map((h) => <td key={h} className="px-3 py-1.5">{r[h]}</td>)}</tr>)}
              </tbody>
            </table>
          </div>
          <div className="flex items-center gap-3">
            <button className="btn-primary" disabled={pending} onClick={() => start(async () => setResult(await importCsv(rows, defaults)))}>
              {pending ? "Importing…" : `Import ${rows.length} rows`}
            </button>
          </div>
        </>
      )}
      <ResultBanner result={result} />
    </div>
  );
}
