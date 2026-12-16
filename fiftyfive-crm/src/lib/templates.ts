export type TemplateVars = Record<string, string | number | null | undefined>;

/** Replaces {{var}} placeholders. Unknown or empty vars use a fallback after "|", e.g. {{hiring_role|engineers}}. */
export function render(tpl: string, vars: TemplateVars): string {
  return tpl.replace(/{{\s*([a-z_]+)\s*(?:\|([^}]*))?}}/gi, (_, k: string, fb?: string) => {
    const v = vars[k.toLowerCase()];
    return v == null || v === "" ? (fb ?? "").trim() : String(v);
  });
}

export const TEMPLATE_VARS = [
  "first_name", "last_name", "company", "title", "hiring_role", "open_roles", "region",
  "sender_name", "sender_first_name", "signature",
];
