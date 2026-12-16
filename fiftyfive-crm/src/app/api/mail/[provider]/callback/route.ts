import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { connectMailbox } from "@/lib/mail/providers";
import { audit } from "@/lib/services/context";

export async function GET(req: Request, { params }: { params: { provider: string } }) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.redirect(new URL("/login", req.url));
  const url = new URL(req.url);
  const provider = params.provider === "google" ? "GOOGLE" : "MICROSOFT";
  const state = url.searchParams.get("state");
  const expected = cookies().get("mail_oauth_state")?.value;
  if (!state || state !== expected) return NextResponse.redirect(new URL("/settings?mail_error=state_mismatch", req.url));
  const err = url.searchParams.get("error");
  const code = url.searchParams.get("code");
  if (err || !code) return NextResponse.redirect(new URL(`/settings?mail_error=${encodeURIComponent(err ?? "no_code")}`, req.url));
  try {
    const id = await connectMailbox(provider, session.user.id, code);
    await audit({ user: session.user, actor: "USER" }, "mailbox.connect", "mailbox", id, { provider });
    const res = NextResponse.redirect(new URL("/settings?mail_connected=1", req.url));
    res.cookies.delete("mail_oauth_state");
    return res;
  } catch (e) {
    return NextResponse.redirect(new URL(`/settings?mail_error=${encodeURIComponent((e as Error).message.slice(0, 120))}`, req.url));
  }
}
