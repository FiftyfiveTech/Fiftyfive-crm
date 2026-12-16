import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { z } from "zod";
import { authOptions } from "@/lib/auth";
import { runAssistant } from "@/lib/assistant";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

const body = z.object({
  messages: z.array(z.object({ role: z.enum(["user", "assistant"]), content: z.string().max(8000) })).min(1).max(40),
});

export async function POST(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "Please sign in again." }, { status: 401 });
  if (!process.env.ANTHROPIC_API_KEY) {
    return NextResponse.json({ error: "Claude isn't set up yet: add ANTHROPIC_API_KEY on the server." }, { status: 503 });
  }
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  try {
    const out = await runAssistant({ user: session.user, actor: "CLAUDE" }, parsed.data.messages);
    return NextResponse.json(out);
  } catch (e) {
    console.error("assistant error", e);
    return NextResponse.json({ error: "Claude couldn't finish that. Try again in a moment." }, { status: 502 });
  }
}
