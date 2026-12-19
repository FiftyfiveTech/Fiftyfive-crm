import { NextResponse } from "next/server";
import { z } from "zod";
import { currentUser } from "@/lib/auth";
import { assistantError, runAssistant } from "@/lib/assistant";
import { checkAllowance } from "@/lib/ai-usage";
import { acquireSlot } from "@/lib/assistant-load";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

const body = z.object({
  messages: z.array(z.object({ role: z.enum(["user", "assistant"]), content: z.string().max(8000) })).min(1).max(40),
});

export async function POST(req: Request) {
  const me = await currentUser();
  if (!me) return NextResponse.json({ error: "Please sign in again." }, { status: 401 });
  const session = { user: { id: me.id, name: me.name, email: me.email, role: me.role } };
  if (!process.env.ANTHROPIC_API_KEY) {
    return NextResponse.json({ error: "Claude isn't set up yet: add ANTHROPIC_API_KEY on the server." }, { status: 503 });
  }
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid request" }, { status: 400 });

  const allowance = await checkAllowance(session.user);
  if (!allowance.ok) return NextResponse.json({ error: allowance.reason }, { status: 429 });

  const slot = await acquireSlot(session.user.id);
  if (!slot.ok) return NextResponse.json({ error: slot.reason }, { status: slot.status });
  try {
    const out = await runAssistant({ user: session.user, actor: "CLAUDE", workspace: me.workspace, allowedWorkspaces: me.workspaces }, parsed.data.messages);
    return NextResponse.json(out);
  } catch (e) {
    console.error("assistant error", e);
    const { status, message } = assistantError(e);
    return NextResponse.json({ error: message }, { status });
  } finally {
    slot.release();
  }
}
