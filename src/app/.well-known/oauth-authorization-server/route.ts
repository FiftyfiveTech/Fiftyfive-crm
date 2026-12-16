import { NextResponse } from "next/server";
import { authServerMetadata } from "@/lib/oauth";
export const dynamic = "force-dynamic";
export const GET = () => NextResponse.json(authServerMetadata(), { headers: { "Access-Control-Allow-Origin": "*" } });
