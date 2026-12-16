import { NextResponse } from "next/server";
import { resourceMetadata } from "@/lib/oauth";
export const dynamic = "force-dynamic";
export const GET = () => NextResponse.json(resourceMetadata(), { headers: { "Access-Control-Allow-Origin": "*" } });
