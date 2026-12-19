import type { Region, ServiceLine, Stage, LeadSource, ActivityType, Workspace } from "@/db/schema";

export const WORKSPACE_INFO: Record<Workspace, { name: string; full: string; color: string; desc: string; defaultService: ServiceLine }> = {
  SOFTWARE: { name: "Software Engineering", full: "FiftyFive Software Engineering", color: "#3B5BFD", desc: "Engineering teams: staff augmentation, AI & data, custom development", defaultService: "STAFF_AUGMENTATION" },
  GAMING: { name: "Gaming", full: "FiftyFive Gaming", color: "#7C3AED", desc: "Game development for game and animation studios: developers, MVPs, art", defaultService: "GAME_STUDIO" },
};
export const WORKSPACE_LIST: Workspace[] = ["SOFTWARE", "GAMING"];
export const isWorkspace = (v: unknown): v is Workspace => v === "SOFTWARE" || v === "GAMING";

/** Days to wait for a reply after the closing step before a prospect moves to the Marketing list */
/** How a step's day is shown: day 0 is the start, then days after the start (0, 4, 9, 14). */
export const dayLabel = (offset: number) => (offset === 0 ? "Day 0 · start" : `Day ${offset}`);

export const MARKETING_WAIT_DAYS = 5;

export const STAGES: { value: Stage; label: string; probability: number }[] = [
  { value: "NEW", label: "New", probability: 0.05 },
  { value: "ENGAGED", label: "Engaged", probability: 0.2 },
  { value: "MEETING", label: "Meeting", probability: 0.35 },
  { value: "PROPOSAL", label: "Proposal", probability: 0.5 },
  { value: "WON", label: "Won", probability: 1 },
  { value: "LOST", label: "Lost", probability: 0 },
];
export const OPEN_STAGES: Stage[] = ["NEW", "ENGAGED", "MEETING", "PROPOSAL"];

export const REGIONS: { value: Region; label: string }[] = [
  { value: "MIDDLE_EAST", label: "Middle East (UAE / Qatar / KSA)" },
  { value: "USA", label: "USA" },
  { value: "NORDICS", label: "Nordics (Sweden etc.)" },
  { value: "EUROPE", label: "Europe" },
  { value: "INDIA", label: "India" },
  { value: "OTHER", label: "Other" },
];

export const SERVICE_LINES: { value: ServiceLine; label: string }[] = [
  { value: "STAFF_AUGMENTATION", label: "Staff augmentation" },
  { value: "AI_DATA", label: "AI & data projects" },
  { value: "CUSTOM_DEVELOPMENT", label: "Custom development" },
  { value: "GAME_STUDIO", label: "FiftyFive Game Studio" },
  { value: "TALENT_55", label: "55talent" },
];

export const SOURCES: { value: LeadSource; label: string }[] = [
  { value: "ICP_OUTREACH", label: "ICP outreach" },
  { value: "APOLLO", label: "Apollo" },
  { value: "OUTBOUND", label: "Outbound email" },
  { value: "INBOUND", label: "Inbound / website" },
  { value: "REFERRAL", label: "Referral" },
  { value: "EVENT", label: "Event" },
  { value: "LINKEDIN", label: "LinkedIn" },
  { value: "CSV_IMPORT", label: "CSV import" },
  { value: "OTHER", label: "Other" },
];

export const ACTIVITY_TYPES: { value: ActivityType; label: string }[] = [
  { value: "NOTE", label: "Note" },
  { value: "CALL", label: "Call" },
  { value: "EMAIL", label: "Email" },
  { value: "MEETING", label: "Meeting" },
];

const label = <T extends string>(list: { value: T; label: string }[], v: T | null | undefined) =>
  list.find((x) => x.value === v)?.label ?? v ?? "—";

export const stageLabel = (v?: Stage | null) => label(STAGES, v);
export const regionLabel = (v?: Region | null) => label(REGIONS, v);
export const serviceLabel = (v?: ServiceLine | null) => label(SERVICE_LINES, v);
export const sourceLabel = (v?: LeadSource | null) => label(SOURCES, v);
export const stageProbability = (v: Stage) => STAGES.find((s) => s.value === v)?.probability ?? 0;

const ME = ["united arab emirates", "uae", "qatar", "saudi arabia", "ksa", "bahrain", "kuwait", "oman", "dubai", "abu dhabi", "doha", "riyadh"];
const NORDICS = ["sweden", "norway", "denmark", "finland", "iceland"];
const EUROPE = ["germany", "france", "netherlands", "united kingdom", "uk", "england", "ireland", "spain", "italy", "poland", "switzerland", "austria", "belgium", "portugal", "estonia", "lithuania", "latvia", "czech republic", "czechia"];

/** Best-effort region from a country (or city) string. */
export function inferRegion(country?: string | null): Region {
  const c = (country ?? "").trim().toLowerCase();
  if (!c) return "OTHER";
  if (ME.includes(c)) return "MIDDLE_EAST";
  if (["united states", "usa", "us", "united states of america"].includes(c)) return "USA";
  if (NORDICS.includes(c)) return "NORDICS";
  if (EUROPE.includes(c)) return "EUROPE";
  if (c === "india") return "INDIA";
  return "OTHER";
}

export const formatUSD = (n: number | null | undefined) =>
  n == null
    ? "—"
    : new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(n);

export const fullName = (l: { firstName: string; lastName: string | null }) =>
  [l.firstName, l.lastName].filter(Boolean).join(" ");

export const PROSPECT_STATUSES = [
  { value: "ACTIVE", label: "In sequence" },
  { value: "REPLIED", label: "Replied – needs triage" },
  { value: "CONVERTED", label: "Converted to lead" },
  { value: "SNOOZED", label: "Snoozed" },
  { value: "NOT_INTERESTED", label: "Not interested" },
  { value: "FINISHED", label: "Waiting for reply" },
  { value: "MARKETING", label: "Marketing list" },
  { value: "BOUNCED", label: "Bounced" },
  { value: "UNSUBSCRIBED", label: "Unsubscribed" },
] as const;
export const prospectStatusLabel = (v: string) => PROSPECT_STATUSES.find((s) => s.value === v)?.label ?? v;

export const HIRING_ROLES = [
  "Java Developer", "DevOps Engineer", "Data Engineer", "AI/ML Engineer", "React Developer", "Node.js Developer",
  ".NET Developer", "Full-stack Developer", "QA Engineer", "Flutter Developer", "Python Developer", "Unity Developer",
];
export const DECISION_TITLES = [
  "CTO", "VP Engineering", "Head of Engineering", "Engineering Manager", "CIO", "Head of Data", "Head of AI",
  "Digital Transformation Lead", "Founder",
];
export const LOCATIONS = ["United Arab Emirates", "Qatar", "Saudi Arabia", "United States", "Sweden", "United Kingdom", "India"];
export const JOB_LOCATIONS = [...LOCATIONS, "Remote"];
export const EMPLOYEE_RANGES = [
  { value: "1,50", label: "1–50" }, { value: "51,200", label: "51–200" }, { value: "201,500", label: "201–500" },
  { value: "501,1000", label: "501–1000" }, { value: "1001,5000", label: "1001–5000" }, { value: "5001,10000", label: "5001+" },
];
export const INDUSTRIES = ["SaaS", "Fintech", "Healthtech", "E-commerce", "Logistics", "Construction", "Energy", "Gaming"];

/** ICP builder choices per workspace (Gaming targets game & animation studios). */
export const ICP_OPTIONS: Record<Workspace, { roles: string[]; titles: string[]; locations: string[]; jobLocations: string[]; industries: string[] }> = {
  SOFTWARE: { roles: HIRING_ROLES, titles: DECISION_TITLES, locations: LOCATIONS, jobLocations: JOB_LOCATIONS, industries: INDUSTRIES },
  GAMING: {
    roles: ["Unity Developer", "Unreal Engineer", "Game Programmer", "Gameplay Engineer", "Game Artist", "2D Artist", "3D Artist", "Animator", "Technical Artist", "Game Designer", "QA Tester", "Sound Designer"],
    titles: ["Studio Head", "CEO", "Founder", "Head of Production", "Executive Producer", "Producer", "Creative Director", "Technical Director", "Head of Art", "Animation Director"],
    locations: ["United States", "Sweden", "Finland", "United Kingdom", "Germany", "Netherlands", "Poland", "Canada", "France"],
    jobLocations: ["United States", "Sweden", "Finland", "United Kingdom", "Germany", "Remote"],
    industries: ["Game development", "Mobile games", "Casual games", "PC & console games", "Game publishing", "Animation studio", "VFX & animation"],
  },
};

export type ReplyOutcome = "INTERESTED" | "MEETING" | "NOT_NOW" | "NOT_INTERESTED" | "WRONG_PERSON" | "UNSUBSCRIBE";
export const REPLY_OUTCOMES: { value: ReplyOutcome; label: string; hint: string }[] = [
  { value: "INTERESTED", label: "Interested", hint: "Convert to lead at Engaged" },
  { value: "MEETING", label: "Meeting booked", hint: "Convert to lead at Meeting" },
  { value: "NOT_NOW", label: "Not now", hint: "Pause 60 days, then resume" },
  { value: "NOT_INTERESTED", label: "Not interested", hint: "Close the prospect" },
  { value: "WRONG_PERSON", label: "Wrong person", hint: "Close; note who to contact instead" },
  { value: "UNSUBSCRIBE", label: "Unsubscribe", hint: "Never email again" },
];
