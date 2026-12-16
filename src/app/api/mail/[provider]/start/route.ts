import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { appUrl } from "@/lib/oauth";
import { authUrl } from "@/lib/mail/providers";
import { randomToken } from "@/lib/crypto";

export async function GET(req: Request, { params }: { params: { provider: string } }) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.redirect(new URL("/login", appUrl()));
  const provider = params.provider === "google" ? "GOOGLE" : params.provider === "microsoft" ? "MICROSOFT" : null;
  if (!provider) return NextResponse.json({ error: "Unknown provider" }, { status: 404 });
  const missing = provider === "GOOGLE" ? !process.env.GOOGLE_CLIENT_ID : !process.env.MICROSOFT_CLIENT_ID;
  if (missing) return NextResponse.redirect(new URL(`/settings?mail_error=${provider.toLowerCase()}_not_configured`, appUrl()));
  const state = randomToken(24);
  const res = NextResponse.redirect(authUrl(provider, state));
  res.cookies.set("mail_oauth_state", state, { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", maxAge: 600, path: "/" });
  return res;
}
