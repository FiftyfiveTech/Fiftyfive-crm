"use server";

import { acceptInvite } from "@/lib/services/team";
import { ServiceError } from "@/lib/services/context";

/** Public: accept an invite link. The token is the only credential, and it works once. */
export async function acceptInviteAction(token: string, input: { name: string; password: string }) {
  try {
    const r = await acceptInvite(String(token ?? ""), { name: String(input.name ?? ""), password: String(input.password ?? "") });
    return { ok: true as const, email: r.email };
  } catch (e) {
    return { ok: false as const, error: e instanceof ServiceError ? e.message : "Something went wrong. Please try again." };
  }
}
