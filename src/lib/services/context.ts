import { db, schema } from "@/db";
import type { Actor } from "@/db/schema";

export type Ctx = {
  user: { id: string; name: string; email: string; role: "ADMIN" | "REP" };
  actor: Actor;
};

export const systemCtx = (user: Ctx["user"]): Ctx => ({ user, actor: "SYSTEM" });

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
