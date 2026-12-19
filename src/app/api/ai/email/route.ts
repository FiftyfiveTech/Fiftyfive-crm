import { NextResponse } from "next/server";
import { z } from "zod";
import { currentUser } from "@/lib/auth";
import { checkAllowance } from "@/lib/ai-usage";
import { rewriteEmail, suggestEmails } from "@/lib/ai-write";
import { ServiceError } from "@/lib/services/context";

export const dynamic = "force-dynamic";
export const maxDuration = 90;

const body = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("suggest"), prospectId: z.string().uuid() }),
  z.object({
    mode: z.literal("rewrite"),
    prospectId: z.string().uuid(),
    instruction: z.string().trim().min(2).max(500),
    draft: z.object({ subject: z.string().max(300), body: z.string().max(20_000) }),
  }),
]);

/** Write with Claude: 3 email options for a prospect's current step, or a rewrite of the rep's draft. */
export async function POST(req: Request) {
  const me = await currentUser();
  if (!me) return NextResponse.json({ error: "Please sign in again." }, { status: 401 });
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  const allowance = await checkAllowance(me);
  if (!allowance.ok) return NextResponse.json({ error: allowance.reason }, { status: 429 });
  const ctx = { user: { id: me.id, name: me.name, email: me.email, role: me.role }, actor: "CLAUDE" as const, workspace: me.workspace };
  try {
    const out = parsed.data.mode === "suggest" ? await suggestEmails(ctx, parsed.data.prospectId) : await rewriteEmail(ctx, parsed.data.prospectId, parsed.data.draft, parsed.data.instruction);
    return NextResponse.json(out);
  } catch (e) {
    if (e instanceof ServiceError) return NextResponse.json({ error: e.message }, { status: 400 });
    console.error("ai email error", e);
    return NextResponse.json({ error: "Something went wrong. Please try again." }, { status: 500 });
  }
}
