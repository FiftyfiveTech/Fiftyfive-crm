import { withAuth } from "next-auth/middleware";

export default withAuth({ pages: { signIn: "/login" } });

export const config = {
  matcher: ["/((?!login|api/auth|api/cron|api/mcp|api/health|oauth/token|oauth/register|\\.well-known|_next/static|_next/image|favicon.ico).*)"],
};
