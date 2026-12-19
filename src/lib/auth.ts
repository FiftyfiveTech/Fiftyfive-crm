import type { NextAuthOptions } from "next-auth";
import CredentialsProvider from "next-auth/providers/credentials";
import { getServerSession } from "next-auth";
import { redirect } from "next/navigation";
import { cookies } from "next/headers";
import type { Workspace } from "@/db/schema";
import { isWorkspace } from "@/lib/constants";
import bcrypt from "bcryptjs";
import { eq } from "drizzle-orm";
import { db, schema } from "@/db";

export const authOptions: NextAuthOptions = {
  session: { strategy: "jwt", maxAge: 60 * 60 * 24 * 14 },
  pages: { signIn: "/login" },
  providers: [
    CredentialsProvider({
      name: "Email",
      credentials: { email: { label: "Email", type: "email" }, password: { label: "Password", type: "password" } },
      async authorize(creds) {
        const email = creds?.email?.toLowerCase().trim();
        if (!email || !creds?.password) return null;
        const user = await db.query.users.findFirst({ where: eq(schema.users.email, email) });
        if (!user || user.status !== "ACTIVE") return null;
        const ok = await bcrypt.compare(creds.password, user.passwordHash);
        if (!ok) return null;
        return { id: user.id, name: user.name, email: user.email, role: user.role };
      },
    }),
  ],
  callbacks: {
    async jwt({ token, user }) {
      if (user) {
        token.id = (user as { id: string }).id;
        token.role = (user as unknown as { role: "ADMIN" | "REP" }).role;
      }
      return token;
    },
    async session({ session, token }) {
      if (session.user) {
        session.user.id = token.id as string;
        session.user.role = token.role as "ADMIN" | "REP";
      }
      return session;
    },
  },
};

export type SessionUser = { id: string; name: string; email: string; role: "ADMIN" | "REP"; workspaces: Workspace[]; workspace: Workspace };

export const WS_COOKIE = "ws";

/** The workspace to use: the one chosen (cookie) if this person may use it, otherwise their first. */
export function pickWorkspace(allowed: Workspace[], wanted?: string | null): Workspace {
  if (wanted && isWorkspace(wanted) && allowed.includes(wanted)) return wanted;
  return allowed[0] ?? "SOFTWARE";
}

/**
 * Use in server components/actions. Redirects to /login when signed out or deactivated.
 * Reads the person fresh from the database, so role and workspace changes apply straight away.
 */
export async function requireUser(): Promise<SessionUser> {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) redirect("/login");
  const u = await db.query.users.findFirst({
    where: eq(schema.users.id, session.user.id),
    columns: { id: true, name: true, email: true, role: true, workspaces: true, status: true },
  });
  if (!u || u.status !== "ACTIVE") redirect("/login?deactivated=1");
  const allowed = u.role === "ADMIN" ? (["SOFTWARE", "GAMING"] as Workspace[]) : u.workspaces;
  return { id: u.id, name: u.name, email: u.email, role: u.role, workspaces: allowed, workspace: pickWorkspace(allowed, cookies().get(WS_COOKIE)?.value) };
}

/** Like requireUser, but returns null instead of redirecting (for API routes). */
export async function currentUser(): Promise<SessionUser | null> {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return null;
  const u = await db.query.users.findFirst({
    where: eq(schema.users.id, session.user.id),
    columns: { id: true, name: true, email: true, role: true, workspaces: true, status: true },
  });
  if (!u || u.status !== "ACTIVE") return null;
  const allowed = u.role === "ADMIN" ? (["SOFTWARE", "GAMING"] as Workspace[]) : u.workspaces;
  return { id: u.id, name: u.name, email: u.email, role: u.role, workspaces: allowed, workspace: pickWorkspace(allowed, cookies().get(WS_COOKIE)?.value) };
}

export async function requireAdmin(): Promise<SessionUser> {
  const user = await requireUser();
  if (user.role !== "ADMIN") throw new Error("Admins only");
  return user;
}
