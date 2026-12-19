import Link from "next/link";
import { inviteForToken, MIN_PASSWORD } from "@/lib/services/team";
import { WORKSPACE_INFO } from "@/lib/constants";
import { AcceptInviteForm } from "@/components/AcceptInviteForm";

export const dynamic = "force-dynamic";
export const metadata = { title: "Join FiftyFive CRM", robots: { index: false } };

export default async function InvitePage({ params }: { params: { token: string } }) {
  const r = await inviteForToken(params.token);
  const msg = !r || r.state === "invalid" ? "This invite link isn't valid." : r.state === "used" ? "This invite has already been used." : r.state === "revoked" ? "This invite was cancelled." : r.state === "expired" ? "This invite link has expired." : null;
  return (
    <main className="flex min-h-screen items-center justify-center p-4">
      <div className="card w-full max-w-sm space-y-4 p-6">
        <div>
          <div className="text-lg font-semibold">Join FiftyFive CRM</div>
          {r?.state === "ok" && (
            <p className="text-sm text-slate-500">
              {r.invite.role === "ADMIN" ? "Admin" : "Team member"} · {r.invite.workspaces.map((w) => WORKSPACE_INFO[w].full).join(", ")}
            </p>
          )}
        </div>
        {r?.state === "ok" ? (
          <AcceptInviteForm token={params.token} email={r.invite.email} minPassword={MIN_PASSWORD} />
        ) : (
          <>
            <p className="text-sm">{msg} Ask your admin to send a new one.</p>
            <Link href="/login" className="btn-secondary w-full">Go to sign in</Link>
          </>
        )}
      </div>
    </main>
  );
}
