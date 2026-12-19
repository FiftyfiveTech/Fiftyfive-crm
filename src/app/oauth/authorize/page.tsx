import { redirect } from "next/navigation";
import { eq } from "drizzle-orm";
import { db, schema } from "@/db";
import { requireUser } from "@/lib/auth";
import { createCode } from "@/lib/oauth";
import { audit } from "@/lib/services/context";

type SP = Record<string, string | undefined>;

export default async function AuthorizePage({ searchParams }: { searchParams: SP }) {
  const me = await requireUser();
  const { client_id, redirect_uri, code_challenge, code_challenge_method, state, scope, response_type } = searchParams;
  const client = client_id ? await db.query.oauthClients.findFirst({ where: eq(schema.oauthClients.id, client_id) }) : null;
  const error =
    !client ? "Unknown application." :
    !redirect_uri || !client.redirectUris.includes(redirect_uri) ? "This redirect address is not registered for the application." :
    response_type !== "code" ? "Unsupported response type." :
    !code_challenge || code_challenge_method !== "S256" ? "PKCE (S256) is required." : null;

  async function decide(fd: FormData) {
    "use server";
    const user = await requireUser();
    const back = new URL(redirect_uri!);
    if (fd.get("decision") === "allow") {
      const code = await createCode({ clientId: client_id!, userId: user.id, redirectUri: redirect_uri!, codeChallenge: code_challenge!, scope: scope ?? null });
      back.searchParams.set("code", code);
      await audit({ user, actor: "USER", workspace: user.workspace }, "claude.authorize", "oauth_client", client_id!);
    } else {
      back.searchParams.set("error", "access_denied");
    }
    if (state) back.searchParams.set("state", state);
    redirect(back.toString());
  }

  return (
    <main className="flex min-h-screen items-center justify-center p-4">
      <div className="card w-full max-w-md space-y-4 p-6">
        <div className="text-lg font-semibold">Fifty<span className="text-brand-500">Five</span> CRM</div>
        {error ? (
          <p className="text-sm text-red-700">{error}</p>
        ) : (
          <>
            <p className="text-sm">
              <b>{client!.name ?? "Claude"}</b> wants to access FiftyFive CRM as <b>{me.name}</b> ({me.email}).
            </p>
            <ul className="list-disc space-y-1 pl-5 text-sm text-slate-600">
              <li>Read your ICP lists, prospects, leads and pipeline</li>
              <li>Create ICP lists, prepare and approve outreach emails</li>
              <li>Record replies, convert prospects to leads, update deals and follow-ups</li>
            </ul>
            <p className="text-xs text-slate-500">It can do what you can do in the CRM, nothing more. Every action is recorded in Settings → Claude connector. Nothing can be deleted through Claude.</p>
            <form action={decide} className="flex gap-2">
              <button name="decision" value="allow" className="btn-primary flex-1">Allow</button>
              <button name="decision" value="deny" className="btn-secondary flex-1">Deny</button>
            </form>
          </>
        )}
      </div>
    </main>
  );
}
