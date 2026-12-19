# FiftyFive CRM

Lead management for FiftyFive Technologies. It tracks prospects from first touch to a won deal, segmented by **region** (Middle East, USA, Nordics, Europe, India) and **service line** (staff augmentation, AI & data, custom development, Game Studio, 55talent).

## How it works

```
ICP list (Apollo filters + hiring signals, or described to Claude) ─▶ Prospects ─▶ 4 steps, each email + LinkedIn (day 0, 4, 9, 14)
      ▲ refills every weekday morning              │ emails sent from the rep's Gmail/Outlook
                                                   ▼
                       replies / bounces / unsubscribes detected automatically
                                                   ▼
             Interested / Meeting ─▶ Lead in pipeline (with full outreach history)
             No reply 5 days after the closing step ─▶ Marketing list (export or restart)
55talent.com enquiry emails ───────▶ Lead (service line 55talent) + reply-within-1h follow-up
Claude (connector + plugin) ───────▶ can do all of the above as the signed-in rep
```

## Features

**Inside sales**
- **ICP lists:** Apollo people search by decision-maker title, company location, size and industry, plus **hiring signals**: roles in the company's active job posts, where the jobs are, minimum open roles and posting date. On import, emails are revealed (Apollo credits) and each company's matching job post is stored as its signal. Lists refill automatically every weekday from 07:00, up to their daily limit, and skip anyone already in the CRM.
- **Two workspaces:** FiftyFive Software Engineering and FiftyFive Gaming, switched at the top of the menu. Each has its own ICP lists, prospects, leads, pipeline, ICP options and sequence wording (Gaming pitches FiftyFive Game Studio). Admins use both; team members use the ones they were given and see the whole team's data there.
- **Only qualified people:** ICP lists only add people with an Apollo-verified email and a LinkedIn profile (`linkedin.com/in/…`).
- **Build with Claude:** describe the ideal customer in words; Claude sets the Apollo filters and runs the search. The filters stay editable.
- **Sequence:** 4 steps: Intro (day 0), Follow-up 1 (day 4), Follow-up 2 (day 9), Closing (day 14). Each step is an email plus a LinkedIn action (connection request, then messages). The next step opens only when both parts are done and its day has come. The email part is ticked automatically when sent; LinkedIn is done by the rep on LinkedIn and marked done. No reply 5 days after the closing step moves the person to the **Marketing list** (export CSV, or restart outreach). Wording and days are editable per workspace in Settings; templates use `{{hiring_role}}`, `{{company}}`, regional client examples and the rep's signature.
- **Today's activities:** five tabs (Step 1–4 and the Marketing list) with only what is due today or overdue. Every email can be edited, written with Claude (3 suggestions based on the ICP, prospect and step, or a rewrite on instruction), saved as a draft and sent with **Send now**. **Send all** never sends a burst: the first email goes now (unless one went out in the last 7 minutes) and the rest are queued 7–10 minutes apart, within the daily cap; the queue can be cancelled or one email removed.
- **Upload and delete:** upload prospects from a CSV into an ICP list (each row needs an email and a LinkedIn profile; duplicates are skipped). Prospects and leads can be deleted one at a time or in bulk, by their owner or an admin.
- **Team & access** (admins): invite by email with role (Admin / Team member) and workspaces. The single-use link (7 days) is emailed from the admin's connected inbox; the invitee's email is their username and they set their name and password. Admins can change roles and workspaces, deactivate and reactivate people (their Claude access is revoked too), and resend or revoke invites. There's always at least one admin, and every change is in the audit log.
- **Email sending (Gmail + Outlook):** each rep connects their own Google Workspace or Microsoft 365 mailbox (OAuth; tokens AES-256 encrypted).
  - **Send now** sends at once from the rep's own inbox. Because a person chose to send it, it ignores the sending window, but it still respects the daily cap, only goes to prospects still in their sequence, never sends the same email twice, and is audit-logged.
  - **Auto-send** (optional) also sends due emails for the rep in the background, within a sending window, Mon–Fri, in the rep's time zone, with the same daily cap, one at a time and at least 7 minutes apart.
  - **Lead emails:** on a lead's page, **Email** sends a one-off email from the rep's inbox. It can reply in the original outreach thread, and it's logged in the lead's activity.
  - Follow-ups are sent as replies in the same thread (Gmail `threadId` + `In-Reply-To`; Outlook `createReply`).
- **Reply detection:** every run checks each prospect's thread. A reply stops the sequence and shows up for triage; "unsubscribe / remove me" auto-closes the prospect; bounces mark it bounced.
- **Reply outcomes:** Interested / Meeting booked convert the prospect into a lead (with all touches copied to the timeline and a "book discovery call" follow-up); Not now pauses for 60 days; Not interested, Wrong person and Unsubscribe close it.
- **Inbound leads from 55talent.com:** watches a connected inbox for 55talent notification emails, parses name, email, company, phone, role and interview time, creates a lead (service line 55talent) and a follow-up due within the response time. The same email is never imported twice. Owner can be fixed or round-robin.

**Sales**
- Leads list, lead page with activity log and follow-ups, drag-and-drop pipeline, lead follow-ups, CSV import.
- Dashboard: inside-sales metrics (touches, reply rate, prospects → leads, results per ICP list) plus pipeline metrics.

**Claude agent**
- **Ask Claude chat** (bottom-right on every page): real Claude via `ANTHROPIC_API_KEY` (official Anthropic SDK), using the same 22 CRM tools as the connector. Sending emails, spending Apollo credits and converting prospects only run after the user says yes; everything is audited.
  - Answers only CRM and sales questions. Prompt caching keeps repeated tool rounds cheap.
  - Usage is recorded per question (`ai_usage`) and shown to admins in Settings → Claude. Overload protection: one question at a time per user, at most `ASSISTANT_MAX_CONCURRENT` at once. Optional caps (off by default): `ASSISTANT_DAILY_LIMIT`, `ASSISTANT_MONTHLY_BUDGET_USD`.
- **Connector** at `{APP_URL}/api/mcp`: MCP (streamable HTTP) with OAuth 2.1 (dynamic client registration + PKCE). Each rep signs in, and Claude acts as that rep.
  - 22 tools: get_my_day, ICP lists, Apollo search, prospects, record_reply, email drafts and approval, leads, stages, activities, follow-ups, pipeline and outreach stats.
  - No delete tools. Every write is in the audit log (Settings → Claude connector).
- **Plugin** (FiftyFive Sales, kept outside this repository) with skills: `daily-prospecting`, `reply-triage`, `pipeline-review`, `build-icp-list`, `outreach-writing` (FiftyFive voice, regional proof points, UAE/Qatar no-link rule, 55talent.com link for US).

## Stack

Next.js 14 (App Router, server actions) · TypeScript · PostgreSQL · Drizzle ORM · NextAuth · Tailwind · Recharts · dnd-kit · Gmail API · Microsoft Graph · Apollo API · MCP

## Going live

See **[DEPLOY.md](DEPLOY.md)**: Vercel + Neon, or one VM with Docker (`docker-compose.prod.yml`). Run `npm run check:env` before launch.

## Run locally

```bash
cp .env.example .env          # then edit values
docker compose up -d          # starts Postgres on :5432 (or point DATABASE_URL at your own)
npm install
npm run db:migrate            # creates tables
npm run db:seed               # creates the admin from SEED_ADMIN_* (SEED_DEMO_DATA=true adds 10 sample leads)
npm run dev                   # http://localhost:3000
npm run worker                # background jobs every 5 min (or call /api/cron from a scheduler)
```

### Background jobs
`runWorker()` (every 5 minutes) does the following, in order:
1. Re-activates snoozed prospects.
2. Moves people with no reply 5 days after the closing step to the Marketing list.
3. Refills the ICP lists.
4. Prepares drafts.
5. Sends queued emails (Send all) at their time, and approved/auto-send emails one per mailbox per run, at least 7 minutes apart.
6. Detects replies and bounces.
7. Imports 55talent.com enquiries.

Run it with `npm run worker` on a server, or let Vercel Cron call `/api/cron` (`vercel.json` is included and sends `Authorization: Bearer $CRON_SECRET`). On Kubeship, add it as a cron job (see `DEPLOY.md`).

**Send now** doesn't depend on this job. The Send all queue, the Marketing list, reply and bounce detection, auto-send, ICP refills and 55talent imports do, so without a scheduler these don't happen.

### Connecting mailboxes
- **Google Workspace:** in Google Cloud, create an OAuth client (Web) and set the consent screen to **Internal**, so no Google verification is needed for fiftyfivetech.io accounts. Enable the Gmail API. Redirect: `{APP_URL}/api/mail/google/callback`.
- **Microsoft 365:** in Azure, add an app registration with the delegated permissions `Mail.Send`, `Mail.ReadWrite`, `User.Read` and `offline_access`. Grant admin consent. Redirect: `{APP_URL}/api/mail/microsoft/callback`.
- Each rep then opens **Settings → Your mailbox → Connect Gmail / Connect Outlook**.
- Cold-email hygiene: set up SPF, DKIM and DMARC, warm up new inboxes, keep the daily cap around 30–50 per inbox, and consider a separate sending domain.

### Connecting Claude
1. Deploy the CRM to a public HTTPS URL on the standard port.
2. **Team plan:** an Owner opens Organization settings → Connectors → Add → Custom → Web and enters `{APP_URL}/api/mcp`. Each rep clicks Connect and signs in to the CRM.
3. **Individual Pro/Max:** Settings → Connectors → Add custom connector, same URL.
4. Change the URL in the FiftyFive Sales plugin's `.mcp.json` and add the plugin for the skills.

### Tests
`npm run typecheck`, `npm run build`, then against a **disposable** database (they truncate tables), in this order: `npm run test:engine`, `npm run test:send`, `npm run test:team`, then `SKIP_INBOUND=1 npm run test:engine && npm run test:assistant` (the assistant test uses the engine test's data).
- `test:engine`: the whole engine with Apollo, Gmail and Outlook mocked: verified-only import + signals, refill, the 4-step email + LinkedIn flow, spacing, caps, windows, in-thread follow-ups, reply/bounce/unsubscribe, conversion, Marketing list, snooze, workspaces, CSV upload, delete and 55talent inbound.
- `test:send`: Send now, drafts, Send all queue (spacing, cap, cancel), lead emails.
- `test:team`: invites, roles, deactivate, workspace checks in Claude's tools, Write with Claude and Build with Claude (Claude API mocked).

Sign in with `SEED_ADMIN_EMAIL` / `SEED_ADMIN_PASSWORD`, then change the password in **Settings**.

### Apollo key

Apollo → Settings → Integrations → API → create a **master** API key → set `APOLLO_API_KEY` in `.env` and restart. Contacts search and people search are free. Revealing an email (`people/match`) uses Apollo credits.

## Deploy

Any Node host and managed Postgres will work. Examples are Vercel + Neon/Supabase, Railway, Render, or an EC2/VM with Docker.

1. Create a Postgres database and set `DATABASE_URL`.
2. Set `NEXTAUTH_SECRET` (`openssl rand -base64 32`), `NEXTAUTH_URL` (your public URL) and `APOLLO_API_KEY`.
3. `npm run build`, then run `npm run db:migrate && npm run db:seed` once against the production DB.
4. `npm start`.

## Schema changes

Edit `src/db/schema.ts`, then:

```bash
npm run db:generate -- --name describe_change   # writes SQL to ./drizzle
npm run db:migrate
```

## Project layout

```
src/
  app/(app)/          dashboard, leads, pipeline, follow-ups, import, settings
  app/login/          sign-in page
  components/         UI (pipeline board, forms, charts, import)
  db/schema.ts        tables: users, companies, leads, activities, tasks
  lib/actions.ts      all server actions (create/update/move/log/import)
  lib/queries.ts      read queries & dashboard aggregates
  lib/apollo.ts       Apollo REST client
  lib/constants.ts    stages + probabilities, regions, service lines, sources
scripts/              migrate, seed, container startup, background worker
drizzle/              SQL migrations
```

To change stage probabilities, regions or service lines, edit `src/lib/constants.ts`. Enum changes also need `src/db/schema.ts` plus a migration.

## Good next steps

- Gmail sync: log sent/received emails onto leads automatically.
- Daily digest email of overdue follow-ups per rep.
- Push won deals to Apollo/Sheets, or a webhook for website inbound forms → `INBOUND` leads.
- Google SSO restricted to `@fiftyfivetech.io` (NextAuth Google provider).
