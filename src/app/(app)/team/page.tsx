import { redirect } from "next/navigation";
import { asc } from "drizzle-orm";
import { db, schema } from "@/db";
import { requireUser } from "@/lib/auth";
import { pendingInvites, teamAudit, INVITE_DAYS } from "@/lib/services/team";
import { PageHeader } from "@/components/ui";
import { TeamClient } from "@/components/TeamClient";

export default async function TeamPage() {
  const me = await requireUser();
  if (me.role !== "ADMIN") redirect("/today");
  const [users, invites, log, mb] = await Promise.all([
    db.query.users.findMany({ columns: { id: true, name: true, email: true, role: true, workspaces: true, status: true, createdAt: true }, orderBy: asc(schema.users.name) }),
    pendingInvites(),
    teamAudit(12),
    db.query.mailboxes.findFirst({ where: (m, { eq }) => eq(m.userId, me.id), columns: { email: true, status: true } }),
  ]);
  return (
    <>
      <PageHeader
        title="Team & access"
        subtitle={`Invite people by email. They get a single-use link (valid ${INVITE_DAYS} days), set their name and password, and sign in with that email.`}
      />
      <TeamClient
        meId={me.id}
        users={users.map((u) => ({ ...u, createdAt: u.createdAt.toISOString() }))}
        invites={invites.map((i) => ({ ...i, expiresAt: i.expiresAt.toISOString(), lastSentAt: i.lastSentAt?.toISOString() ?? null }))}
        log={log.map((l) => ({ ...l, createdAt: l.createdAt.toISOString() }))}
        mailbox={mb?.status === "CONNECTED" ? mb.email : null}
      />
    </>
  );
}
