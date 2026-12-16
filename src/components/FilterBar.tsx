"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { Search, X } from "lucide-react";
import { REGIONS, SERVICE_LINES, SOURCES, STAGES } from "@/lib/constants";

type Show = { search?: boolean; stage?: boolean; region?: boolean; service?: boolean; source?: boolean; owner?: boolean };

export function FilterBar({ users, show }: { users: { id: string; name: string }[]; show: Show }) {
  const router = useRouter();
  const path = usePathname();
  const params = useSearchParams();
  const [pending, start] = useTransition();
  const [q, setQ] = useState(params.get("q") ?? "");

  const set = (key: string, value: string) => {
    const next = new URLSearchParams(params.toString());
    if (value) next.set(key, value);
    else next.delete(key);
    next.delete("page");
    start(() => router.replace(`${path}?${next.toString()}`));
  };

  useEffect(() => {
    const t = setTimeout(() => {
      if ((params.get("q") ?? "") !== q) set("q", q);
    }, 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q]);

  const active = ["q", "stage", "region", "service", "source", "owner"].some((k) => params.get(k));

  return (
    <div className={`mb-4 flex flex-wrap items-center gap-2 ${pending ? "opacity-70" : ""}`}>
      {show.search && (
        <div className="relative w-64">
          <Search size={15} className="absolute left-2.5 top-2.5 text-slate-400" />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search name, company, email…"
            className="input pl-8"
            aria-label="Search leads"
          />
        </div>
      )}
      {show.stage && (
        <Sel label="Stage" value={params.get("stage") ?? ""} onChange={(v) => set("stage", v)}
          options={[{ value: "OPEN", label: "All open" }, ...STAGES]} />
      )}
      {show.region && <Sel label="Region" value={params.get("region") ?? ""} onChange={(v) => set("region", v)} options={REGIONS} />}
      {show.service && <Sel label="Service line" value={params.get("service") ?? ""} onChange={(v) => set("service", v)} options={SERVICE_LINES} />}
      {show.source && <Sel label="Source" value={params.get("source") ?? ""} onChange={(v) => set("source", v)} options={SOURCES} />}
      {show.owner && (
        <Sel label="Owner" value={params.get("owner") ?? ""} onChange={(v) => set("owner", v)}
          options={[{ value: "me", label: "My leads" }, { value: "none", label: "Unassigned" }, ...users.map((u) => ({ value: u.id, label: u.name }))]} />
      )}
      {active && (
        <button className="btn-ghost" onClick={() => { setQ(""); start(() => router.replace(path)); }}>
          <X size={14} /> Clear
        </button>
      )}
    </div>
  );
}

function Sel({ label, value, onChange, options }: { label: string; value: string; onChange: (v: string) => void; options: { value: string; label: string }[] }) {
  return (
    <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)} className="input w-auto min-w-[9rem]">
      <option value="">{label}: all</option>
      {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
    </select>
  );
}
