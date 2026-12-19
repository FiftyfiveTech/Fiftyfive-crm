import { db, schema } from "@/db";
import type { Actor, Workspace } from "@/db/schema";

export type Ctx = {
  user: { id: string; name: string; email: string; role: "ADMIN" | "REP" };
  actor: Actor;
  /** The workspace the request works in (Software Engineering or Gaming) */
  workspace: Workspace;
  /** Workspaces this person may switch to (for Claude tools that take a workspace) */
  allowedWorkspaces?: Workspace[];
};

export const systemCtx = (user: Ctx["user"], workspace: Workspace = "SOFTWARE"): Ctx => ({ user, actor: "SYSTEM", workspace });

export async function audit(ctx: Ctx, action: string, entityType?: string, entityId?: string, details?: unknown) {
  await db.insert(schema.auditLog).values({
    userId: ctx.user.id,
    actor: ctx.actor,
    action,
    entityType,
    entityId,
    details: details as object | undefined,
  });
}

export class ServiceError extends Error {}
