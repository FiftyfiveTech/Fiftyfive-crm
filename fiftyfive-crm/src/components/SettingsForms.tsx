"use client";

import { useEffect, useRef } from "react";
import { useFormState, useFormStatus } from "react-dom";
import { changePassword, createUser } from "@/lib/actions";

function Btn({ children }: { children: React.ReactNode }) {
  const { pending } = useFormStatus();
  return <button className="btn-primary" disabled={pending}>{pending ? "Saving…" : children}</button>;
}

export function AddUserForm() {
  const [state, action] = useFormState(createUser, undefined);
  const ref = useRef<HTMLFormElement>(null);
  useEffect(() => { if (state?.ok) ref.current?.reset(); }, [state]);
  return (
    <form ref={ref} action={action} className="mt-4 grid gap-2 border-t border-slate-100 pt-4 sm:grid-cols-5">
      <input name="name" className="input" placeholder="Name" required />
      <input name="email" type="email" className="input sm:col-span-2" placeholder="email@fiftyfivetech.io" required />
      <select name="role" className="input" aria-label="Role"><option value="REP">Sales rep</option><option value="ADMIN">Admin</option></select>
      <input name="password" type="text" className="input" placeholder="Temp password" required minLength={8} />
      <div className="flex items-center gap-3 sm:col-span-5">
        <Btn>Add teammate</Btn>
        {state?.error && <span className="text-sm text-red-600">{state.error}</span>}
        {state?.ok && <span className="text-sm text-emerald-700">Added. Share the temp password with them.</span>}
      </div>
    </form>
  );
}

export function ChangePasswordForm() {
  const [state, action] = useFormState(changePassword, undefined);
  return (
    <form action={action} className="grid gap-2 sm:grid-cols-3">
      <input name="current" type="password" className="input" placeholder="Current password" required />
      <input name="next" type="password" className="input" placeholder="New password (8+ chars)" required />
      <Btn>Update</Btn>
      {state?.error && <span className="text-sm text-red-600 sm:col-span-3">{state.error}</span>}
      {state?.ok && <span className="text-sm text-emerald-700 sm:col-span-3">Password updated.</span>}
    </form>
  );
}
