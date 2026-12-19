import {
  boolean,
  doublePrecision,
  jsonb,
  pgTable,
  pgEnum,
  text,
  integer,
  timestamp,
  uuid,
  index,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { relations, sql } from "drizzle-orm";

export const roleEnum = pgEnum("role", ["ADMIN", "REP"]);

/** Separate business areas with their own lists, prospects, leads, pipeline and sequence wording. */
export const workspaceEnum = pgEnum("workspace", ["SOFTWARE", "GAMING"]);
export const WORKSPACES = workspaceEnum.enumValues;

export const regionEnum = pgEnum("region", [
  "MIDDLE_EAST",
  "USA",
  "NORDICS",
  "EUROPE",
  "INDIA",
  "OTHER",
]);

export const serviceLineEnum = pgEnum("service_line", [
  "STAFF_AUGMENTATION",
  "AI_DATA",
  "CUSTOM_DEVELOPMENT",
  "GAME_STUDIO",
  "TALENT_55",
]);

export const stageEnum = pgEnum("stage", ["NEW", "ENGAGED", "MEETING", "PROPOSAL", "WON", "LOST"]);

export const sourceEnum = pgEnum("lead_source", [
  "ICP_OUTREACH",
  "APOLLO",
  "OUTBOUND",
  "INBOUND",
  "REFERRAL",
  "EVENT",
  "LINKEDIN",
  "CSV_IMPORT",
  "OTHER",
]);

export const activityTypeEnum = pgEnum("activity_type", [
  "NOTE",
  "CALL",
  "EMAIL",
  "MEETING",
  "STAGE_CHANGE",
  "TASK_DONE",
  "SYSTEM",
]);

const timestamps = {
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .defaultNow()
    .notNull()
    .$onUpdate(() => new Date()),
};

export const users = pgTable("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  passwordHash: text("password_hash").notNull(),
  role: roleEnum("role").notNull().default("REP"),
  /** Workspaces this person can use (admins: all) */
  workspaces: workspaceEnum("workspaces").array().notNull().default(sql`ARRAY['SOFTWARE']::workspace[]`),
  /** ACTIVE | DEACTIVATED — deactivated people can't sign in; their history stays */
  status: text("status").notNull().default("ACTIVE"),
  /** Appended to outreach emails as {{signature}} */
  signature: text("signature"),
  timezone: text("timezone").notNull().default("Asia/Dubai"),
  ...timestamps,
});

export const companies = pgTable(
  "companies",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    domain: text("domain"),
    industry: text("industry"),
    employeeCount: integer("employee_count"),
    country: text("country"),
    city: text("city"),
    linkedinUrl: text("linkedin_url"),
    apolloOrgId: text("apollo_org_id"),
    ...timestamps,
  },
  (t) => ({
    domainIdx: uniqueIndex("companies_domain_idx").on(t.domain),
    nameIdx: index("companies_name_idx").on(t.name),
  })
);

export const leads = pgTable(
  "leads",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspace: workspaceEnum("workspace").notNull().default("SOFTWARE"),
    firstName: text("first_name").notNull(),
    lastName: text("last_name"),
    title: text("title"),
    email: text("email"),
    phone: text("phone"),
    linkedinUrl: text("linkedin_url"),
    companyId: uuid("company_id").references(() => companies.id, { onDelete: "set null" }),
    region: regionEnum("region").notNull().default("OTHER"),
    serviceLine: serviceLineEnum("service_line").notNull().default("STAFF_AUGMENTATION"),
    stage: stageEnum("stage").notNull().default("NEW"),
    source: sourceEnum("source").notNull().default("OUTBOUND"),
    /** Estimated deal value in USD (whole dollars) */
    dealValue: integer("deal_value"),
    /** Roles / skills the prospect is hiring for, e.g. "Java, DevOps" */
    hiringFor: text("hiring_for"),
    ownerId: uuid("owner_id").references(() => users.id, { onDelete: "set null" }),
    lostReason: text("lost_reason"),
    apolloContactId: text("apollo_contact_id"),
    apolloPersonId: text("apollo_person_id"),
    icpListId: uuid("icp_list_id"),
    stageChangedAt: timestamp("stage_changed_at", { withTimezone: true }).defaultNow().notNull(),
    lastContactedAt: timestamp("last_contacted_at", { withTimezone: true }),
    ...timestamps,
  },
  (t) => ({
    stageIdx: index("leads_stage_idx").on(t.stage),
    wsIdx: index("leads_workspace_idx").on(t.workspace),
    ownerIdx: index("leads_owner_idx").on(t.ownerId),
    regionIdx: index("leads_region_idx").on(t.region),
    emailIdx: index("leads_email_idx").on(t.email),
    apolloContactIdx: uniqueIndex("leads_apollo_contact_idx").on(t.apolloContactId),
    apolloPersonIdx: uniqueIndex("leads_apollo_person_idx").on(t.apolloPersonId),
  })
);

export const activities = pgTable(
  "activities",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    leadId: uuid("lead_id")
      .notNull()
      .references(() => leads.id, { onDelete: "cascade" }),
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    type: activityTypeEnum("type").notNull(),
    body: text("body").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => ({ leadIdx: index("activities_lead_idx").on(t.leadId, t.createdAt) })
);

export const tasks = pgTable(
  "tasks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    leadId: uuid("lead_id")
      .notNull()
      .references(() => leads.id, { onDelete: "cascade" }),
    assigneeId: uuid("assignee_id").references(() => users.id, { onDelete: "set null" }),
    title: text("title").notNull(),
    dueAt: timestamp("due_at", { withTimezone: true }).notNull(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    ...timestamps,
  },
  (t) => ({
    dueIdx: index("tasks_due_idx").on(t.completedAt, t.dueAt),
    assigneeIdx: index("tasks_assignee_idx").on(t.assigneeId),
  })
);

export const usersRelations = relations(users, ({ many }) => ({
  leads: many(leads),
  tasks: many(tasks),
}));

export const companiesRelations = relations(companies, ({ many }) => ({
  leads: many(leads),
}));

export const leadsRelations = relations(leads, ({ one, many }) => ({
  company: one(companies, { fields: [leads.companyId], references: [companies.id] }),
  owner: one(users, { fields: [leads.ownerId], references: [users.id] }),
  activities: many(activities),
  tasks: many(tasks),
}));

export const activitiesRelations = relations(activities, ({ one }) => ({
  lead: one(leads, { fields: [activities.leadId], references: [leads.id] }),
  user: one(users, { fields: [activities.userId], references: [users.id] }),
}));

export const tasksRelations = relations(tasks, ({ one }) => ({
  lead: one(leads, { fields: [tasks.leadId], references: [leads.id] }),
  assignee: one(users, { fields: [tasks.assigneeId], references: [users.id] }),
}));

export type User = typeof users.$inferSelect;
export type Company = typeof companies.$inferSelect;
export type Lead = typeof leads.$inferSelect;
export type Activity = typeof activities.$inferSelect;
export type Task = typeof tasks.$inferSelect;
export type Region = (typeof regionEnum.enumValues)[number];
export type ServiceLine = (typeof serviceLineEnum.enumValues)[number];
export type Stage = (typeof stageEnum.enumValues)[number];
export type LeadSource = (typeof sourceEnum.enumValues)[number];
export type ActivityType = (typeof activityTypeEnum.enumValues)[number];

/* ======================= Inside sales: ICP → prospects → sequence ======================= */

export const channelEnum = pgEnum("channel", ["EMAIL", "LINKEDIN", "CALL"]);

export const prospectStatusEnum = pgEnum("prospect_status", [
  "ACTIVE", // in sequence
  "REPLIED", // replied, waiting for rep to triage
  "CONVERTED", // became a lead
  "SNOOZED", // "not now" — re-enters the sequence later
  "NOT_INTERESTED",
  "FINISHED", // all steps done; waiting a few days for a reply before the Marketing list
  "MARKETING", // no reply after the closing step: kept for future campaigns
  "BOUNCED",
  "UNSUBSCRIBED",
]);

export const touchKindEnum = pgEnum("touch_kind", ["SENT", "DONE", "SKIPPED", "REPLY", "BOUNCE", "NOTE", "SYSTEM"]);
export const actorEnum = pgEnum("actor", ["USER", "CLAUDE", "SYSTEM"]);
export const mailProviderEnum = pgEnum("mail_provider", ["GOOGLE", "MICROSOFT"]);
export const outboxStatusEnum = pgEnum("outbox_status", ["DRAFT", "APPROVED", "SENDING", "SENT", "FAILED", "CANCELLED"]);

export type IcpCriteria = {
  titles: string[]; // decision-maker titles to contact
  locations: string[]; // company HQ locations
  employeeRanges: string[]; // Apollo format "51,200"
  industries: string[]; // keyword tags
  keywords?: string;
  // Hiring signals (Apollo job postings)
  hiringRoles: string[];
  jobLocations: string[];
  minOpenJobs?: number;
  postedWithinDays?: number;
};

export type HiringSignal = { role: string; openJobs?: number; postedAt?: string; url?: string };

export const sequences = pgTable("sequences", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspace: workspaceEnum("workspace").notNull().default("SOFTWARE"),
  name: text("name").notNull(),
  isDefault: boolean("is_default").notNull().default(false),
  ...timestamps,
});

export const sequenceSteps = pgTable(
  "sequence_steps",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    sequenceId: uuid("sequence_id").notNull().references(() => sequences.id, { onDelete: "cascade" }),
    position: integer("position").notNull(),
    dayOffset: integer("day_offset").notNull(),
    channel: channelEnum("channel").notNull(),
    name: text("name").notNull(),
    subject: text("subject"),
    body: text("body").notNull(),
    /** Email follow-ups are sent as replies in the first email's thread */
    replyInThread: boolean("reply_in_thread").notNull().default(true),
    /** Each step pairs the email with a LinkedIn action (connect / message). Null = email only. */
    linkedinName: text("linkedin_name"),
    linkedinBody: text("linkedin_body"),
  },
  (t) => ({ seqPos: uniqueIndex("sequence_steps_pos_idx").on(t.sequenceId, t.position) })
);

export const icpLists = pgTable("icp_lists", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspace: workspaceEnum("workspace").notNull().default("SOFTWARE"),
  name: text("name").notNull(),
  ownerId: uuid("owner_id").references(() => users.id, { onDelete: "set null" }),
  region: regionEnum("region").notNull(),
  serviceLine: serviceLineEnum("service_line").notNull(),
  sequenceId: uuid("sequence_id").references(() => sequences.id, { onDelete: "set null" }),
  criteria: jsonb("criteria").$type<IcpCriteria>().notNull(),
  dailyLimit: integer("daily_limit").notNull().default(25),
  /** Reveal emails via Apollo people/match on import (uses credits) */
  revealEmails: boolean("reveal_emails").notNull().default(true),
  /** Daily automatic refill from Apollo */
  autoRefill: boolean("auto_refill").notNull().default(true),
  active: boolean("active").notNull().default(true),
  nextApolloPage: integer("next_apollo_page").notNull().default(1),
  lastRefillAt: timestamp("last_refill_at", { withTimezone: true }),
  ...timestamps,
});

export const prospects = pgTable(
  "prospects",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    icpListId: uuid("icp_list_id").notNull().references(() => icpLists.id, { onDelete: "cascade" }),
    workspace: workspaceEnum("workspace").notNull().default("SOFTWARE"),
    ownerId: uuid("owner_id").references(() => users.id, { onDelete: "set null" }),
    firstName: text("first_name").notNull(),
    lastName: text("last_name"),
    title: text("title"),
    email: text("email"),
    phone: text("phone"),
    linkedinUrl: text("linkedin_url"),
    city: text("city"),
    country: text("country"),
    companyId: uuid("company_id").references(() => companies.id, { onDelete: "set null" }),
    apolloPersonId: text("apollo_person_id"),
    hiringSignal: jsonb("hiring_signal").$type<HiringSignal>(),
    status: prospectStatusEnum("status").notNull().default("ACTIVE"),
    currentStep: integer("current_step").notNull().default(0),
    /** The current step's two parts: the email and the LinkedIn action */
    emailDoneAt: timestamp("email_done_at", { withTimezone: true }),
    linkedinDoneAt: timestamp("linkedin_done_at", { withTimezone: true }),
    /** When the previous step was completed (the next step can't be due before this) */
    stepDoneAt: timestamp("step_done_at", { withTimezone: true }),
    /** When the last step was completed; no reply after MARKETING_WAIT_DAYS → Marketing list */
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    startedAt: timestamp("started_at", { withTimezone: true }).defaultNow().notNull(),
    nextDueAt: timestamp("next_due_at", { withTimezone: true }),
    snoozeUntil: timestamp("snooze_until", { withTimezone: true }),
    /** Mail thread used for in-thread follow-ups and reply detection */
    mailboxId: uuid("mailbox_id"),
    threadId: text("thread_id"),
    lastMessageId: text("last_message_id"),
    lastSentAt: timestamp("last_sent_at", { withTimezone: true }),
    replySummary: text("reply_summary"),
    leadId: uuid("lead_id").references(() => leads.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => ({
    apolloIdx: uniqueIndex("prospects_apollo_idx").on(t.apolloPersonId),
    emailIdx: index("prospects_email_idx").on(t.email),
    dueIdx: index("prospects_due_idx").on(t.status, t.nextDueAt),
    ownerIdx: index("prospects_owner_idx").on(t.ownerId),
    listIdx: index("prospects_list_idx").on(t.icpListId),
    wsIdx: index("prospects_workspace_idx").on(t.workspace, t.status),
  })
);

export const touches = pgTable(
  "touches",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    prospectId: uuid("prospect_id").notNull().references(() => prospects.id, { onDelete: "cascade" }),
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    actor: actorEnum("actor").notNull().default("USER"),
    stepPosition: integer("step_position"),
    channel: channelEnum("channel"),
    kind: touchKindEnum("kind").notNull(),
    subject: text("subject"),
    body: text("body"),
    providerMessageId: text("provider_message_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => ({ prospectIdx: index("touches_prospect_idx").on(t.prospectId, t.createdAt) })
);

export const mailboxes = pgTable(
  "mailboxes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    provider: mailProviderEnum("provider").notNull(),
    email: text("email").notNull(),
    /** AES-256-GCM encrypted */
    accessToken: text("access_token").notNull(),
    refreshToken: text("refresh_token"),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    /** false = rep reviews drafts each morning; true = send automatically */
    autoSend: boolean("auto_send").notNull().default(false),
    dailyCap: integer("daily_cap").notNull().default(50),
    sendWindowStart: integer("send_window_start").notNull().default(9),
    sendWindowEnd: integer("send_window_end").notNull().default(17),
    timezone: text("timezone").notNull().default("Asia/Dubai"),
    perRunLimit: integer("per_run_limit").notNull().default(1),
    status: text("status").notNull().default("CONNECTED"),
    lastError: text("last_error"),
    lastSyncAt: timestamp("last_sync_at", { withTimezone: true }),
    ...timestamps,
  },
  (t) => ({ userIdx: uniqueIndex("mailboxes_user_email_idx").on(t.userId, t.email) })
);

export const outbox = pgTable(
  "outbox",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    prospectId: uuid("prospect_id").notNull().references(() => prospects.id, { onDelete: "cascade" }),
    mailboxId: uuid("mailbox_id").notNull().references(() => mailboxes.id, { onDelete: "cascade" }),
    stepPosition: integer("step_position").notNull(),
    toEmail: text("to_email").notNull(),
    subject: text("subject").notNull(),
    body: text("body").notNull(),
    status: outboxStatusEnum("status").notNull().default("DRAFT"),
    /** "Send all" queue: approved emails go out one at a time at these times (7–10 minutes apart) */
    scheduledFor: timestamp("scheduled_for", { withTimezone: true }),
    approvedBy: uuid("approved_by"),
    approvedVia: actorEnum("approved_via"),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    providerMessageId: text("provider_message_id"),
    error: text("error"),
    ...timestamps,
  },
  (t) => ({
    stepIdx: uniqueIndex("outbox_prospect_step_idx").on(t.prospectId, t.stepPosition),
    statusIdx: index("outbox_status_idx").on(t.status, t.mailboxId),
  })
);

export const auditLog = pgTable(
  "audit_log",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    actor: actorEnum("actor").notNull(),
    action: text("action").notNull(),
    entityType: text("entity_type"),
    entityId: text("entity_id"),
    details: jsonb("details"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => ({ createdIdx: index("audit_created_idx").on(t.createdAt) })
);

/** One row per question asked in the in-app Ask Claude chat: tokens and estimated cost, for limits and reporting. */
export const aiUsage = pgTable(
  "ai_usage",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    model: text("model").notNull(),
    /** Calls to the Claude API made while answering (one per tool round). */
    requests: integer("requests").notNull().default(0),
    inputTokens: integer("input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    cacheReadTokens: integer("cache_read_tokens").notNull().default(0),
    cacheWriteTokens: integer("cache_write_tokens").notNull().default(0),
    /** Estimate from token counts and list prices; the Anthropic Console is the billing source of truth. */
    costUsd: doublePrecision("cost_usd").notNull().default(0),
    /** ok | refusal | max_tokens | round_limit | timeout | error */
    outcome: text("outcome").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => ({
    userCreatedIdx: index("ai_usage_user_created_idx").on(t.userId, t.createdAt),
    createdIdx: index("ai_usage_created_idx").on(t.createdAt),
  })
);

/* ======================= Team invitations ======================= */

export const invites = pgTable(
  "invites",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    email: text("email").notNull(),
    role: roleEnum("role").notNull().default("REP"),
    workspaces: workspaceEnum("workspaces").array().notNull(),
    /** sha256 of the token in the link; the link works once */
    tokenHash: text("token_hash").notNull(),
    invitedBy: uuid("invited_by").references(() => users.id, { onDelete: "set null" }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    lastSentAt: timestamp("last_sent_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => ({ tokenIdx: uniqueIndex("invites_token_idx").on(t.tokenHash), emailIdx: index("invites_email_idx").on(t.email) })
);
export type Invite = typeof invites.$inferSelect;

/* ======================= OAuth server for the Claude connector ======================= */

export const oauthClients = pgTable("oauth_clients", {
  id: text("id").primaryKey(),
  name: text("name"),
  redirectUris: jsonb("redirect_uris").$type<string[]>().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export const oauthCodes = pgTable("oauth_codes", {
  codeHash: text("code_hash").primaryKey(),
  clientId: text("client_id").notNull(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  redirectUri: text("redirect_uri").notNull(),
  codeChallenge: text("code_challenge").notNull(),
  scope: text("scope"),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
});

export const oauthTokens = pgTable(
  "oauth_tokens",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    accessHash: text("access_hash").notNull(),
    refreshHash: text("refresh_hash").notNull(),
    clientId: text("client_id").notNull(),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    accessExpiresAt: timestamp("access_expires_at", { withTimezone: true }).notNull(),
    refreshExpiresAt: timestamp("refresh_expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => ({
    accessIdx: uniqueIndex("oauth_access_idx").on(t.accessHash),
    refreshIdx: uniqueIndex("oauth_refresh_idx").on(t.refreshHash),
  })
);

export const icpListsRelations = relations(icpLists, ({ one, many }) => ({
  owner: one(users, { fields: [icpLists.ownerId], references: [users.id] }),
  sequence: one(sequences, { fields: [icpLists.sequenceId], references: [sequences.id] }),
  prospects: many(prospects),
}));
export const sequencesRelations = relations(sequences, ({ many }) => ({ steps: many(sequenceSteps) }));
export const sequenceStepsRelations = relations(sequenceSteps, ({ one }) => ({
  sequence: one(sequences, { fields: [sequenceSteps.sequenceId], references: [sequences.id] }),
}));
export const prospectsRelations = relations(prospects, ({ one, many }) => ({
  icpList: one(icpLists, { fields: [prospects.icpListId], references: [icpLists.id] }),
  owner: one(users, { fields: [prospects.ownerId], references: [users.id] }),
  company: one(companies, { fields: [prospects.companyId], references: [companies.id] }),
  lead: one(leads, { fields: [prospects.leadId], references: [leads.id] }),
  touches: many(touches),
  outbox: many(outbox),
}));
export const touchesRelations = relations(touches, ({ one }) => ({
  prospect: one(prospects, { fields: [touches.prospectId], references: [prospects.id] }),
  user: one(users, { fields: [touches.userId], references: [users.id] }),
}));
export const outboxRelations = relations(outbox, ({ one }) => ({
  prospect: one(prospects, { fields: [outbox.prospectId], references: [prospects.id] }),
  mailbox: one(mailboxes, { fields: [outbox.mailboxId], references: [mailboxes.id] }),
}));
export const mailboxesRelations = relations(mailboxes, ({ one }) => ({
  user: one(users, { fields: [mailboxes.userId], references: [users.id] }),
}));

export type IcpList = typeof icpLists.$inferSelect;
export type Prospect = typeof prospects.$inferSelect;
export type SequenceStep = typeof sequenceSteps.$inferSelect;
export type Mailbox = typeof mailboxes.$inferSelect;
export type OutboxRow = typeof outbox.$inferSelect;
export type ProspectStatus = (typeof prospectStatusEnum.enumValues)[number];
export type Workspace = (typeof workspaceEnum.enumValues)[number];
export type Channel = (typeof channelEnum.enumValues)[number];
export type Actor = (typeof actorEnum.enumValues)[number];

/* ======================= Inbound leads from email (e.g. 55talent.com) ======================= */

export const inboundSources = pgTable("inbound_sources", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  /** Mailbox that receives the notification emails */
  mailboxId: uuid("mailbox_id").notNull().references(() => mailboxes.id, { onDelete: "cascade" }),
  /** Sender address or domain to match, e.g. "55talent.com" or "noreply@55talent.com" */
  matchFrom: text("match_from"),
  /** Text the subject must contain, e.g. "New interview request" */
  matchSubject: text("match_subject"),
  serviceLine: serviceLineEnum("service_line").notNull().default("TALENT_55"),
  region: regionEnum("region"),
  /** Fixed owner; empty = round-robin across reps */
  ownerId: uuid("owner_id").references(() => users.id, { onDelete: "set null" }),
  responseMinutes: integer("response_minutes").notNull().default(60),
  active: boolean("active").notNull().default(true),
  lastCheckedAt: timestamp("last_checked_at", { withTimezone: true }),
  ...timestamps,
});

export const inboundMessages = pgTable(
  "inbound_messages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    sourceId: uuid("source_id").notNull().references(() => inboundSources.id, { onDelete: "cascade" }),
    providerMessageId: text("provider_message_id").notNull(),
    subject: text("subject"),
    receivedAt: timestamp("received_at", { withTimezone: true }),
    leadId: uuid("lead_id").references(() => leads.id, { onDelete: "set null" }),
    status: text("status").notNull(), // CREATED | DUPLICATE | UNPARSED
    parsed: jsonb("parsed"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => ({ msgIdx: uniqueIndex("inbound_msg_idx").on(t.sourceId, t.providerMessageId) })
);

export type InboundSource = typeof inboundSources.$inferSelect;
