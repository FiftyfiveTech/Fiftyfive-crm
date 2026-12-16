import { NextResponse } from "next/server";
import { exchangeCode, OAuthError, refreshTokens } from "@/lib/oauth";

export async function POST(req: Request) {
  const ct = req.headers.get("content-type") ?? "";
  const p: Record<string, string> = ct.includes("application/json")
    ? await req.json().catch(() => ({}))
    : Object.fromEntries(new URLSearchParams(await req.text()));
  try {
    if (p.grant_type === "authorization_code") {
      const t = await exchangeCode({ code: p.code, clientId: p.client_id, redirectUri: p.redirect_uri, verifier: p.code_verifier });
      return NextResponse.json(t, { headers: { "Cache-Control": "no-store" } });
    }
    if (p.grant_type === "refresh_token") {
      const t = await refreshTokens(p.refresh_token, p.client_id);
      return NextResponse.json(t, { headers: { "Cache-Control": "no-store" } });
    }
    return NextResponse.json({ error: "unsupported_grant_type" }, { status: 400 });
  } catch (e) {
    const err = e instanceof OAuthError ? e : new OAuthError("server_error", "Token request failed");
    return NextResponse.json({ error: err.code, error_description: err.message }, { status: 400 });
  }
}
