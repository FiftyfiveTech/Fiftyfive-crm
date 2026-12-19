import type { LeadFilters } from "@/lib/queries";
import { schema } from "@/db";

type SP = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) || undefined;
const oneOf = <T extends string>(v: string | undefined, allowed: readonly T[]) =>
  v && (allowed as readonly string[]).includes(v) ? (v as T) : undefined;

export function filtersFromParams(sp: SP, meId: string, workspace: LeadFilters["workspace"]): LeadFilters {
  const stage = one(sp.stage);
  const owner = one(sp.owner);
  return {
    workspace,
    q: one(sp.q),
    stage: stage === "OPEN" ? "OPEN" : oneOf(stage, schema.stageEnum.enumValues),
    region: oneOf(one(sp.region), schema.regionEnum.enumValues),
    service: oneOf(one(sp.service), schema.serviceLineEnum.enumValues),
    source: oneOf(one(sp.source), schema.sourceEnum.enumValues),
    owner: owner === "me" ? meId : owner === "none" ? "none" : owner && /^[0-9a-f-]{36}$/.test(owner) ? owner : undefined,
  };
}
