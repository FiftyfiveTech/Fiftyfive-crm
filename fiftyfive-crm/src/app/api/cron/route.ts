import { NextResponse } from "next/server";
import { runWorker } from "@/lib/mail/worker";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** Call every 5 minutes with `Authorization: Bearer $CRON_SECRET` (Vercel Cron sends this automatically). */
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  return NextResponse.json(await runWorker());
}
