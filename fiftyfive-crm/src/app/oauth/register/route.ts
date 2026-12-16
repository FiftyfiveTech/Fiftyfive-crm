import { NextResponse } from "next/server";
import { db, schema } from "@/db";
import { randomToken } from "@/lib/crypto";
import { validRedirect } from "@/lib/oauth";

/** OAuth 2.0 Dynamic Client Registration (RFC 7591), used by Claude when the connector is added. */
export async function POST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as { redirect_uris?: string[]; client_name?: string };
  const uris = Array.isArray(body.redirect_uris) ? body.redirect_uris.filter((u) => typeof u === "string") : [];
  if (!uris.length || !uris.every(validRedirect)) {
    return NextResponse.json({ error: "invalid_redirect_uri", error_description: "redirect_uris must be https" }, { status: 400 });
  }
  const id = `c_${randomToken(18)}`;
  await db.insert(schema.oauthClients).values({ id, name: body.client_name?.slice(0, 100) ?? "MCP client", redirectUris: uris });
  return NextResponse.json(
    {
      client_id: id,
      client_id_issued_at: Math.floor(Date.now() / 1000),
      client_name: body.client_name,
      redirect_uris: uris,
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
    },
    { status: 201 }
  );
}
