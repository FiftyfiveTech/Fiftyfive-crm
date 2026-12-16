"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { PROSPECT_STATUSES } from "@/lib/constants";

export function ProspectFilters({ lists }: { lists: { id: string; name: string }[] }) {
  const router = useRouter();
  const path = usePathname();
  const params = useSearchParams();
  const [q, setQ] = useState(params.get("q") ?? "");
  const set = (k: string, v: string) => {
    const n = new URLSearchParams(params.toString());
    if (v) n.set(k, v); else n.delete(k);
    n.delete("page");
    router.replace(`${path}?${n}`);
  };
  useEffect(() => {
    const t = setTimeout(() => { if ((params.get("q") ?? "") !== q) set("q", q); }, 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q]);
  return (
    <div className="mb-4 flex flex-wrap gap-2">
      <input className="input w-64" placeholder="Search name, company, title…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search prospects" />
      <select className="input w-auto" value={params.get("list") ?? ""} onChange={(e) => set("list", e.target.value)} aria-label="ICP list">
        <option value="">ICP list: all</option>{lists.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
      </select>
      <select className="input w-auto" value={params.get("status") ?? ""} onChange={(e) => set("status", e.target.value)} aria-label="Status">
        <option value="">Status: all</option>{PROSPECT_STATUSES.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
      </select>
      <select className="input w-auto" value={params.get("owner") ?? ""} onChange={(e) => set("owner", e.target.value)} aria-label="Owner">
        <option value="">Owner: all</option><option value="me">Mine</option>
      </select>
    </div>
  );
}
