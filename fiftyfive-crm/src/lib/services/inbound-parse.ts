/** Parses form-notification emails (e.g. 55talent.com) into lead fields. Works with "Label: value" lines and label/value on separate lines. */
export type ParsedInbound = {
  name?: string;
  firstName?: string;
  lastName?: string;
  email?: string;
  phone?: string;
  company?: string;
  title?: string;
  role?: string;
  country?: string;
  interviewAt?: string;
  message?: string;
};

const FIELDS: [keyof ParsedInbound, RegExp][] = [
  ["firstName", /^(first\s*name)$/],
  ["lastName", /^(last\s*name|surname)$/],
  ["name", /^(name|full\s*name|your\s*name|contact(\s*name)?|client(\s*name)?|requested\s*by|booked\s*by)$/],
  ["email", /^(e-?mail|work\s*e-?mail|business\s*e-?mail|e-?mail\s*address|your\s*e-?mail)$/],
  ["phone", /^(phone|phone\s*number|mobile|whatsapp|contact\s*number|tel(ephone)?)$/],
  ["company", /^(company|company\s*name|organi[sz]ation|business|employer)$/],
  ["title", /^(job\s*title|title|designation|your\s*role)$/],
  ["role", /^(role|position|engineer|developer|talent|candidate|profile|skills?|tech\s*stack|looking\s*for|requirement|hiring\s*for|interview\s*(with|for)|engineer\s*requested|resource)$/],
  ["country", /^(country|location|city)$/],
  ["interviewAt", /^(interview\s*(date|time|slot)|date|time|slot|preferred\s*time|meeting\s*time)$/],
  ["message", /^(message|notes?|comments?|details|additional\s*(info|information|details)|requirements?)$/],
];

const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
const norm = (s: string) => s.toLowerCase().replace(/[*_]/g, "").replace(/\s+/g, " ").trim();

function fieldFor(label: string): keyof ParsedInbound | null {
  const l = norm(label);
  for (const [k, re] of FIELDS) if (re.test(l)) return k;
  return null;
}

export function parseInbound(text: string, meta: { subject?: string; replyTo?: string | null; fromAddress?: string } = {}): ParsedInbound {
  const out: ParsedInbound = {};
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const m = line.match(/^([A-Za-z][A-Za-z \-/*_]{1,40}?)\s*[:：]\s*(.*)$/);
    if (m) {
      const key = fieldFor(m[1]);
      if (!key) continue;
      let val = m[2].trim();
      if (!val && lines[i + 1] && !lines[i + 1].includes(":")) val = lines[++i];
      if (key === "message") {
        const rest = [val];
        while (lines[i + 1] && !/^[A-Za-z][A-Za-z \-/]{1,40}:\s/.test(lines[i + 1])) rest.push(lines[++i]);
        val = rest.filter(Boolean).join("\n");
      }
      if (val && !out[key]) out[key] = val.replace(/^mailto:/i, "");
      continue;
    }
    // Label on its own line, value on the next
    const key = fieldFor(line);
    if (key && lines[i + 1] && !fieldFor(lines[i + 1]) && !out[key]) out[key] = lines[++i];
  }
  if (out.email) out.email = out.email.match(EMAIL_RE)?.[0]?.toLowerCase();
  if (!out.email) {
    const reply = meta.replyTo && !/no-?reply/i.test(meta.replyTo) ? meta.replyTo : null;
    const candidates = [reply, ...(text.match(new RegExp(EMAIL_RE, "gi")) ?? [])].filter(Boolean) as string[];
    const notifierDomain = meta.fromAddress?.split("@")[1]?.toLowerCase();
    out.email = candidates.map((c) => c.toLowerCase()).find((c) => !notifierDomain || !c.endsWith("@" + notifierDomain));
  }
  if (!out.firstName && out.name) {
    const parts = out.name.split(/\s+/);
    out.firstName = parts[0];
    out.lastName = out.lastName ?? (parts.slice(1).join(" ") || undefined);
  }
  if (!out.firstName && out.email) {
    const local = out.email.split("@")[0].split(/[._-]/)[0];
    out.firstName = local.charAt(0).toUpperCase() + local.slice(1);
  }
  if (!out.company && out.email) {
    const dom = out.email.split("@")[1];
    if (dom && !/^(gmail|yahoo|hotmail|outlook|live|icloud|proton(mail)?)\./i.test(dom)) {
      const base = dom.split(".")[0];
      out.company = base.charAt(0).toUpperCase() + base.slice(1);
    }
  }
  if (!out.role && meta.subject) {
    const m = meta.subject.match(/(?:for|with|:)\s+(?:an?\s+)?([A-Z][\w.+#/ -]*(?:developer|engineer|designer|architect|analyst|tester|lead|manager))/i);
    if (m) out.role = m[1].trim();
  }
  return out;
}
