/**
 * FiftyFive CRM connector for Claude — MCP over Streamable HTTP (stateless JSON responses).
 * Auth: OAuth 2.1 bearer tokens issued by this app (/oauth/*), so Claude acts as the signed-in rep.
 */
import { NextResponse } from "next/server";
import { userForAccessToken, appUrl } from "@/lib/oauth";
import { callTool, toolList } from "@/lib/mcp/tools";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

const SUPPORTED = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const INSTRUCTIONS = `FiftyFive CRM: inside-sales and pipeline for FiftyFive Technologies. Two workspaces with separate data: SOFTWARE (FiftyFive Software Engineering, engineering teams from India) and GAMING (FiftyFive Game Studio). Every tool takes an optional "workspace"; the default is the one the person last used.
Flow: ICP lists (Apollo criteria + hiring signals) → prospects in a 4-step sequence (day 0, 4, 9, 14), each step an email + a LinkedIn action → no reply 5 days after the last step moves them to the Marketing list → replies become leads in the pipeline.
Start with get_my_day. Emails are sent from the rep's own Gmail/Outlook only after approve_email_drafts (spaced at least 7 minutes apart); confirm with the user before approving unless they asked you to send. LinkedIn parts are manual: give the rep the message and use complete_step (part "linkedin", with the step number) when they confirm. The next step opens only when both parts are done. Use record_reply to convert interested prospects into leads. There are no delete tools.`;

type RpcReq = { jsonrpc: "2.0"; id?: string | number | null; method: string; params?: Record<string, unknown> };

function unauthorized() {
  return new NextResponse(JSON.stringify({ error: "unauthorized" }), {
    status: 401,
    headers: {
      "Content-Type": "application/json",
      "WWW-Authenticate": `Bearer resource_metadata="${appUrl()}/.well-known/oauth-protected-resource"`,
    },
  });
}

export async function POST(req: Request) {
  const token = req.headers.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1];
  const user = token ? await userForAccessToken(token) : null;
  if (!user) return unauthorized();

  let payload: RpcReq | RpcReq[];
  try {
    payload = await req.json();
  } catch {
    return NextResponse.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, { status: 400 });
  }
  const { workspaces, ...who } = user;
  const ctx = { user: who, actor: "CLAUDE" as const, workspace: workspaces[0] ?? ("SOFTWARE" as const) };

  async function handle(m: RpcReq) {
    const reply = (result: unknown) => ({ jsonrpc: "2.0", id: m.id ?? null, result });
    const fail = (code: number, message: string) => ({ jsonrpc: "2.0", id: m.id ?? null, error: { code, message } });
    switch (m.method) {
      case "initialize": {
        const requested = String(m.params?.protocolVersion ?? "");
        return reply({
          protocolVersion: SUPPORTED.includes(requested) ? requested : SUPPORTED[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "fiftyfive-crm", title: "FiftyFive CRM", version: "1.1.0" },
          instructions: INSTRUCTIONS,
        });
      }
      case "ping":
        return reply({});
      case "tools/list":
        return reply({ tools: toolList() });
      case "tools/call": {
        const name = String(m.params?.name ?? "");
        try {
          const result = await callTool(ctx, name, m.params?.arguments, workspaces);
          return reply({ content: [{ type: "text", text: JSON.stringify(result, null, 1) }] });
        } catch (e) {
          return reply({ isError: true, content: [{ type: "text", text: (e as Error).message }] });
        }
      }
      case "resources/list":
        return reply({ resources: [] });
      case "prompts/list":
        return reply({ prompts: [] });
      default:
        return m.method?.startsWith("notifications/") ? null : fail(-32601, `Method not found: ${m.method}`);
    }
  }

  if (Array.isArray(payload)) {
    const out = (await Promise.all(payload.map(handle))).filter(Boolean);
    return out.length ? NextResponse.json(out) : new NextResponse(null, { status: 202 });
  }
  const out = await handle(payload);
  return out ? NextResponse.json(out) : new NextResponse(null, { status: 202 });
}

export async function GET() {
  return new NextResponse("Method Not Allowed", { status: 405, headers: { Allow: "POST" } });
}

export async function DELETE() {
  return new NextResponse(null, { status: 200 });
}
