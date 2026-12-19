import { NextResponse } from "next/server";
import { z } from "zod";
import { currentUser } from "@/lib/auth";
import { checkAllowance } from "@/lib/ai-usage";
import { buildIcpFromText } from "@/lib/ai-write";
import { ServiceError } from "@/lib/services/context";

export const dynamic = "force-dynamic";
export const maxDuration = 90;

const body = z.object({ text: z.string().trim().min(8).max(1500) });

/** Build with Claude: a plain description of the ideal customer → Apollo filters for a new ICP list. */
export async function POST(req: Request) {
  const me = await currentUser();
  if (!me) return NextResponse.json({ error: "Please sign in again." }, { status: 401 });
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Describe the companies and people you want to reach (a sentence or two)." }, { status: 400 });
  const allowance = await checkAllowance(me);
  if (!allowance.ok) return NextResponse.json({ error: allowance.reason }, { status: 429 });
  const ctx = { user: { id: me.id, name: me.name, email: me.email, role: me.role }, actor: "CLAUDE" as const, workspace: me.workspace };
  try {
    return NextResponse.json(await buildIcpFromText(ctx, parsed.data.text));
  } catch (e) {
    if (e instanceof ServiceError) return NextResponse.json({ error: e.message }, { status: 400 });
    console.error("ai icp error", e);
    return NextResponse.json({ error: "Something went wrong. Please try again." }, { status: 500 });
  }
}
