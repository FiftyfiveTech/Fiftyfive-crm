"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import Papa from "papaparse";
import clsx from "clsx";
import { checkUpload, uploadProspects } from "@/lib/inside-actions";

type Row = { firstName?: string; lastName?: string; title?: string; company?: string; email?: string; linkedinUrl?: string; city?: string; country?: string; phone?: string };
type Checked = Row & { ok: boolean; reason?: string };

const KEYS: Record<string, keyof Row | "name"> = {
  firstname: "firstName", first: "firstName", lastname: "lastName", last: "lastName", name: "name", fullname: "name",
  title: "title", jobtitle: "title", company: "company", companyname: "company", organization: "company", account: "company",
  email: "email", emailaddress: "email", workemail: "email", linkedin: "linkedinUrl", linkedinurl: "linkedinUrl", linkedinprofile: "linkedinUrl",
  personlinkedinurl: "linkedinUrl", city: "city", country: "country", phone: "phone", mobile: "phone",
};

function toRows(data: Record<string, string>[]): Row[] {
  return data.map((r) => {
    const o: Row & { name?: string } = {};
    for (const [k, v] of Object.entries(r)) {
      const key = KEYS[k.toLowerCase().replace(/[^a-z]/g, "")];
      if (key && typeof v === "string" && v.trim()) (o as Record<string, string>)[key] = v.trim();
    }
    if (o.name && !o.firstName) {
      const [a, ...b] = o.name.split(/\s+/);
      o.firstName = a;
      o.lastName = b.join(" ") || undefined;
    }
    delete o.name;
    return o;
  }).filter((r) => Object.values(r).some(Boolean));
}

/** Upload prospects from a CSV into an ICP list. Each person needs an email and a LinkedIn profile; duplicates are skipped. */
export function UploadProspects({ lists, defaultListId }: { lists: { id: string; name: string }[]; defaultListId?: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [listId, setListId] = useState(defaultListId ?? lists[0]?.id ?? "");
  const [file, setFile] = useState<string | null>(null);
  const [rows, setRows] = useState<Checked[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const ok = rows?.filter((r) => r.ok) ?? [];

  const onFile = (f: File) => {
    setError(null);
    setRows(null);
    setFile(f.name);
    Papa.parse<Record<string, string>>(f, {
      header: true,
      skipEmptyLines: true,
      complete: (res) => {
        const parsed = toRows(res.data);
        if (!parsed.length) return setError("No rows found. Check the file has a header row.");
        if (parsed.length > 2000) return setError("Up to 2,000 rows per upload, please split the file.");
        start(async () => {
          const r = await checkUpload(parsed);
          if (!r.ok) return setError(r.error);
          setRows(r.rows as Checked[]);
        });
      },
      error: () => setError("Couldn't read that file. Save it as CSV and try again."),
    });
  };

  const close = () => { setOpen(false); setRows(null); setFile(null); setError(null); };

  if (!lists.length) return null;
  return (
    <>
      <button className="btn-primary" onClick={() => { setOpen(true); setDone(null); }}>⬆ Upload CSV</button>
      {done && <span className="ml-2 text-sm text-emerald-700" role="status">{done}</span>}
      {open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4" onClick={(e) => e.target === e.currentTarget && close()}>
          <div className="card max-h-[90vh] w-full max-w-xl overflow-auto p-5" role="dialog" aria-modal="true" aria-label="Upload prospects">
            <h2 className="text-lg font-semibold">Upload prospects</h2>
            <p className="mt-1 text-sm text-slate-600">
              CSV with first name, last name, title, company, email and LinkedIn URL (city, country and phone are optional). Each person needs an email and a LinkedIn profile; anyone already in the CRM is skipped. They start at step 1 today.
            </p>
            <label className="label mt-4" htmlFor="upList">Add to ICP list</label>
            <select id="upList" className="input" value={listId} onChange={(e) => setListId(e.target.value)}>
              {lists.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
            </select>
            <div className="mt-3 rounded-xl border-[1.5px] border-dashed border-[#E7E9F0] p-3.5">
              <input type="file" accept=".csv,text/csv" aria-label="CSV file" onChange={(e) => e.target.files?.[0] && onFile(e.target.files[0])} />
              <div className="mt-1.5 text-xs text-slate-500">
                <a className="text-brand-600 underline" href={"data:text/csv;charset=utf-8," + encodeURIComponent("First name,Last name,Title,Company,Email,LinkedIn URL,City,Country\n")} download="prospects-template.csv">Download template</a>
              </div>
            </div>
            {pending && !rows && <p className="mt-3 text-sm text-slate-600">Checking rows…</p>}
            {error && <p className="mt-3 text-sm text-red-700">{error}</p>}
            {rows && (
              <div className="mt-3 max-h-64 overflow-auto rounded-xl border border-[#E7E9F0] p-3">
                <div className="text-sm">
                  <b className="text-emerald-700">{ok.length} ready to add</b>
                  {rows.length > ok.length && <> · <b className="text-amber-700">{rows.length - ok.length} left out</b></>}
                  <span className="text-slate-500"> from {file}</span>
                </div>
                <table className="mt-2 w-full text-sm">
                  <tbody>
                    {rows.slice(0, 300).map((r, n) => (
                      <tr key={n}>
                        <td className="py-0.5 pr-2">{[r.firstName, r.lastName].filter(Boolean).join(" ") || "—"}</td>
                        <td className="py-0.5 pr-2 text-slate-500">{r.company}</td>
                        <td className={clsx("py-0.5", r.ok ? "text-emerald-700" : "text-amber-700")}>{r.ok ? "✓ Ready" : `✕ ${r.reason}`}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {rows.length > 300 && <p className="mt-1 text-xs text-slate-500">Showing the first 300 rows.</p>}
              </div>
            )}
            <div className="mt-4 flex justify-end gap-2">
              <button className="btn-secondary" onClick={close}>Cancel</button>
              <button
                className="btn-primary"
                disabled={!ok.length || pending || !listId}
                onClick={() => start(async () => {
                  const r = await uploadProspects(listId, ok);
                  if (!r.ok) return setError(r.error);
                  setDone(`Added ${r.added} prospect${r.added === 1 ? "" : "s"} to step 1${r.leftOut.length ? ` · ${r.leftOut.length} left out` : ""}`);
                  close();
                  router.refresh();
                })}
              >
                {pending && rows ? "Adding…" : `Add ${ok.length || ""} prospect${ok.length === 1 ? "" : "s"}`}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
