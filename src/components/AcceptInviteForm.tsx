"use client";

import { useState } from "react";
import { signIn } from "next-auth/react";
import { useRouter } from "next/navigation";
import { acceptInviteAction } from "@/app/invite/actions";

export function AcceptInviteForm({ token, email, minPassword }: { token: string; email: string; minPassword: number }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [show, setShow] = useState(false);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const name = String(fd.get("name") ?? "");
    const password = String(fd.get("password") ?? "");
    if (password !== String(fd.get("confirm") ?? "")) return setError("The passwords don't match.");
    setPending(true);
    setError(null);
    const r = await acceptInviteAction(token, { name, password });
    if (!r.ok) {
      setPending(false);
      return setError(r.error);
    }
    const s = await signIn("credentials", { email, password, redirect: false });
    if (s?.error) return router.push("/login");
    router.push("/today");
    router.refresh();
  }

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      <div>
        <label className="label" htmlFor="email">Email (your username)</label>
        <input id="email" className="input bg-slate-50" value={email} readOnly aria-readonly="true" />
      </div>
      <div>
        <label className="label" htmlFor="name">Full name</label>
        <input id="name" name="name" className="input" required minLength={2} maxLength={80} autoComplete="name" />
      </div>
      <div>
        <label className="label" htmlFor="password">Password</label>
        <input id="password" name="password" type={show ? "text" : "password"} className="input" required minLength={minPassword} maxLength={200} autoComplete="new-password" />
        <p className="mt-1 text-xs text-slate-500">At least {minPassword} characters, with letters and a number.</p>
      </div>
      <div>
        <label className="label" htmlFor="confirm">Confirm password</label>
        <input id="confirm" name="confirm" type={show ? "text" : "password"} className="input" required autoComplete="new-password" />
      </div>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={show} onChange={(e) => setShow(e.target.checked)} /> Show password</label>
      {error && <p className="text-sm text-red-600" role="alert">{error}</p>}
      <button className="btn-primary w-full" disabled={pending}>{pending ? "Setting up…" : "Create account and sign in"}</button>
    </form>
  );
}
