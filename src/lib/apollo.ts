/**
 * Minimal Apollo.io REST client (server-side only).
 * Docs: https://docs.apollo.io/reference
 *
 * - searchContacts: contacts already saved in your Apollo account (includes emails, no credits).
 * - searchPeople:   Apollo's people database (no emails; free, no credits).
 * - enrichPerson:   reveals email/phone for one person (consumes Apollo credits).
 */
const BASE = "https://api.apollo.io/api/v1";

export type ApolloProspect = {
  kind: "contact" | "person";
  apolloId: string;
  firstName: string;
  lastName: string | null;
  title: string | null;
  email: string | null;
  /** Apollo's email status: "verified", "unverified", "extrapolated", "unavailable"… (null when unknown). */
  emailStatus: string | null;
  phone: string | null;
  linkedinUrl: string | null;
  city: string | null;
  country: string | null;
  company: {
    name: string | null;
    domain: string | null;
    industry: string | null;
    employeeCount: number | null;
    linkedinUrl: string | null;
    apolloOrgId: string | null;
    country: string | null;
  };
};

export type ApolloSearchResult = {
  prospects: ApolloProspect[];
  page: number;
  totalPages: number;
  totalEntries: number;
};

export class ApolloError extends Error {
  constructor(message: string, public status?: number) {
    super(message);
  }
}

function apiKey() {
  const key = process.env.APOLLO_API_KEY;
  if (!key) throw new ApolloError("APOLLO_API_KEY is not set. Add it to your .env file.");
  return key;
}

async function call<T>(path: string, body: Record<string, unknown>): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-cache",
      "x-api-key": apiKey(),
    },
    body: JSON.stringify(body),
    cache: "no-store",
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new ApolloError(`Apollo ${path} failed (${res.status}): ${text.slice(0, 300)}`, res.status);
  }
  return res.json() as Promise<T>;
}

/* eslint-disable @typescript-eslint/no-explicit-any */
function domainFrom(org: any): string | null {
  const d = org?.primary_domain || org?.website_url || null;
  if (!d) return null;
  return String(d).replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, "").toLowerCase() || null;
}

function mapProspect(p: any, kind: "contact" | "person"): ApolloProspect {
  const org = p.organization ?? p.account ?? {};
  const phone =
    p.sanitized_phone ||
    p.phone_numbers?.[0]?.sanitized_number ||
    p.phone_numbers?.[0]?.raw_number ||
    null;
  const email = p.email && !String(p.email).includes("email_not_unlocked") ? p.email : null;
  return {
    kind,
    apolloId: p.id,
    firstName: p.first_name || p.name?.split(" ")[0] || "Unknown",
    lastName: p.last_name || p.last_name_obfuscated || null,
    title: p.title ?? null,
    email,
    emailStatus: email ? (p.email_status ?? p.contact_email_status ?? null) : null,
    phone,
    linkedinUrl: p.linkedin_url ?? null,
    city: p.city ?? null,
    country: p.country ?? org.country ?? null,
    company: {
      name: p.organization_name || org.name || null,
      domain: domainFrom(org),
      industry: org.industry ?? null,
      employeeCount: org.estimated_num_employees ?? null,
      linkedinUrl: org.linkedin_url ?? null,
      apolloOrgId: org.id ?? p.organization_id ?? null,
      country: org.country ?? null,
    },
  };
}

export async function searchContacts(opts: { keywords?: string; page?: number; perPage?: number }): Promise<ApolloSearchResult> {
  const data = await call<any>("/contacts/search", {
    q_keywords: opts.keywords || undefined,
    page: opts.page ?? 1,
    per_page: opts.perPage ?? 25,
    sort_by_field: "contact_last_activity_date",
    sort_ascending: false,
  });
  return {
    prospects: (data.contacts ?? []).map((c: any) => mapProspect(c, "contact")),
    page: data.pagination?.page ?? 1,
    totalPages: data.pagination?.total_pages ?? 1,
    totalEntries: data.pagination?.total_entries ?? 0,
  } satisfies ApolloSearchResult;
}

export async function searchPeople(opts: {
  titles?: string[];
  locations?: string[];
  employeeRanges?: string[];
  keywords?: string;
  /** Hiring signals: roles in the company's active job postings, e.g. ["Java Developer"] */
  hiringRoles?: string[];
  /** Where those jobs are, e.g. ["United Arab Emirates", "Remote"] */
  jobLocations?: string[];
  /** Minimum number of active job postings at the company */
  minOpenJobs?: number;
  /** Only jobs posted within the last N days */
  postedWithinDays?: number;
  /** Only people whose email Apollo has verified */
  verifiedEmailOnly?: boolean;
  page?: number;
  perPage?: number;
}): Promise<ApolloSearchResult> {
  const since = opts.postedWithinDays
    ? new Date(Date.now() - opts.postedWithinDays * 86400000).toISOString().slice(0, 10)
    : undefined;
  const data = await call<any>("/mixed_people/api_search", {
    person_titles: opts.titles?.length ? opts.titles : undefined,
    organization_locations: opts.locations?.length ? opts.locations : undefined,
    organization_num_employees_ranges: opts.employeeRanges?.length ? opts.employeeRanges : undefined,
    q_keywords: opts.keywords || undefined,
    q_organization_job_titles: opts.hiringRoles?.length ? opts.hiringRoles : undefined,
    organization_job_locations: opts.jobLocations?.length ? opts.jobLocations : undefined,
    organization_num_jobs_range: opts.minOpenJobs ? { min: opts.minOpenJobs } : undefined,
    organization_job_posted_at_range: since ? { min: since } : undefined,
    contact_email_status: opts.verifiedEmailOnly ? ["verified"] : undefined,
    page: opts.page ?? 1,
    per_page: opts.perPage ?? 25,
  });
  const total = data.total_entries ?? data.pagination?.total_entries ?? 0;
  const perPage = opts.perPage ?? 25;
  return {
    prospects: (data.people ?? []).map((p: any) => mapProspect(p, "person")),
    page: opts.page ?? 1,
    totalPages: data.pagination?.total_pages ?? Math.max(1, Math.ceil(total / perPage)),
    totalEntries: total,
  } satisfies ApolloSearchResult;
}

/** Reveals work email for a person. Consumes Apollo credits. */
export async function enrichPerson(apolloPersonId: string) {
  const data = await call<any>("/people/match", {
    id: apolloPersonId,
    reveal_personal_emails: false,
  });
  if (!data.person) throw new ApolloError("Apollo returned no match for this person.");
  return mapProspect(data.person, "person");
}
/* eslint-enable @typescript-eslint/no-explicit-any */

export type JobPosting = { title: string; postedAt: string | null; url: string | null; location: string | null };

/** Active job postings for a company (Apollo organization job postings). */
export async function fetchJobPostings(apolloOrgId: string): Promise<JobPosting[]> {
  const res = await fetch(`${BASE}/organizations/${encodeURIComponent(apolloOrgId)}/job_postings?per_page=50`, {
    headers: { "x-api-key": apiKey(), "Cache-Control": "no-cache" },
    cache: "no-store",
  });
  if (!res.ok) throw new ApolloError(`Apollo job postings failed (${res.status})`, res.status);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const data: any = await res.json();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (data.organization_job_postings ?? data.job_postings ?? []).map((j: any) => ({
    title: j.title ?? "",
    postedAt: j.posted_at ?? j.last_seen_at ?? null,
    url: j.url ?? null,
    location: [j.city, j.state, j.country].filter(Boolean).join(", ") || null,
  }));
}

/** Picks the posting that best matches the ICP's hiring roles. */
export function matchHiringSignal(postings: JobPosting[], roles: string[]) {
  const words = roles.map((r) => r.toLowerCase().replace(/developer|engineer/g, "").replace(/[^a-z0-9.+#/ ]/g, "").trim()).filter(Boolean);
  const matches = postings.filter((p) => {
    const t = p.title.toLowerCase();
    return words.length === 0 || words.some((w) => w.split(/[ /]/).filter(Boolean).every((part) => t.includes(part)));
  });
  matches.sort((a, b) => (b.postedAt ?? "").localeCompare(a.postedAt ?? ""));
  const top = matches[0];
  if (!top) return null;
  return { role: top.title, openJobs: postings.length, postedAt: top.postedAt ?? undefined, url: top.url ?? undefined };
}
