"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { deleteProspects, restartProspect } from "@/lib/inside-actions";

/** Delete a prospect (after confirming) or, from the Marketing list, restart their outreach. */
export function ProspectActions({ id, name, marketing }: { id: string; name: string; marketing: boolean }) {
  const router = useRouter();
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  return (
    <>
      {marketing && (
        <button className="btn-secondary" disabled={pending} onClick={() => start(async () => { const r = await restartProspect(id); if (!r.ok) setError(r.error); router.refresh(); })}>
          Restart outreach
        </button>
      )}
      <button className="btn-danger" onClick={() => setConfirm(true)}>Delete</button>
      {error && <span className="text-sm text-red-700">{error}</span>}
      {confirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4" onClick={(e) => e.target === e.currentTarget && setConfirm(false)}>
          <div className="card w-full max-w-md p-5" role="dialog" aria-modal="true" aria-label="Confirm delete">
            <h2 className="text-lg font-semibold">Delete {name}?</h2>
            <p className="mt-2 text-sm">This removes them from the CRM with their activity history and sequence progress. Emails already sent stay in your mailbox. This can&apos;t be undone.</p>
            <div className="mt-4 flex justify-end gap-2">
              <button className="btn-secondary" onClick={() => setConfirm(false)}>Cancel</button>
              <button
                className="btn bg-red-600 text-white hover:bg-red-700"
                disabled={pending}
                onClick={() => start(async () => {
                  const r = await deleteProspects([id]);
                  if (!r.ok) { setError(r.error); setConfirm(false); return; }
                  router.push("/prospects");
                })}
              >
                {pending ? "Deleting…" : "Delete prospect"}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
