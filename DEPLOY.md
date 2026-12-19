# Going live — FiftyFive CRM

Two tested ways to run it. Pick one.

| | **A. Vercel + Neon** (easiest) | **B. One VM with Docker** (full control) |
|---|---|---|
| App | Vercel (Next.js) | `docker compose -f docker-compose.prod.yml up -d` |
| Database | Neon / Supabase Postgres | Postgres container (or AWS RDS / Azure DB) |
| Background jobs | Vercel Cron → `/api/cron` every 5 min (`vercel.json` included) | `worker` container (runs every 5 min) |
| HTTPS | automatic | Caddy / nginx / cloud load balancer in front of :3000 |

The domain must be **HTTPS on the standard port 443**, e.g. `https://crm.fiftyfivetech.io`. The Claude connector and the Google/Microsoft sign-ins require it.

---

## 1. Create the accounts and keys (≈ 1 hour, one time)

1. **Domain:** pick the URL, e.g. `https://crm.fiftyfivetech.io`. This is `APP_URL` and `NEXTAUTH_URL`.
2. **Secrets:** run `openssl rand -base64 32` three times, for `NEXTAUTH_SECRET`, `ENCRYPTION_KEY` and `CRON_SECRET`.
   - Keep `ENCRYPTION_KEY` safe and never change it. It encrypts the mailbox tokens.
3. **Apollo:** go to Settings → Integrations → API, create a **master** key, and set it as `APOLLO_API_KEY`.
   - Job-posting filters need an Apollo plan that includes job postings data.
4. **Anthropic** (for the in-app *Ask Claude* chat): create an API key at console.anthropic.com and set it as `ANTHROPIC_API_KEY`.
   - Every question is billed to this key. Admins see usage and estimated cost per person under Settings → Claude.
   - Overload protection is always on: one question at a time per user, and at most `ASSISTANT_MAX_CONCURRENT` (default 10) running at once; Claude's own rate-limit and "overloaded" errors are retried automatically.
   - There are no usage caps by default. Optional: `ASSISTANT_DAILY_LIMIT` (questions per rep per day) and `ASSISTANT_MONTHLY_BUDGET_USD` (pause once the month's estimated spend reaches it). A monthly spend limit in the Anthropic Console is a good hard backstop.
5. **Google Workspace** (Gmail):
   1. In Google Cloud Console, create a project and enable the **Gmail API**.
   2. Set the OAuth consent screen's user type to **Internal**. Only fiftyfivetech.io accounts can then connect, and Google doesn't need to verify the app.
   3. Create an OAuth client of type **Web application** with the redirect URI `https://crm.fiftyfivetech.io/api/mail/google/callback`.
   4. Copy the client ID and secret into `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`.
6. **Microsoft 365** (Outlook):
   1. In Entra ID (Azure), open App registrations and create a new one, single tenant.
   2. Set the redirect URI (Web) to `https://crm.fiftyfivetech.io/api/mail/microsoft/callback`.
   3. Under API permissions, add the delegated permissions `Mail.Send`, `Mail.ReadWrite`, `User.Read` and `offline_access`, then click **Grant admin consent**.
   4. Under Certificates & secrets, create a new client secret.
   5. Set `MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET`, and `MICROSOFT_TENANT_ID` (your tenant ID).
7. **Email deliverability** (do this before sending cold email):
   - Set up SPF, DKIM and DMARC on the sending domain.
   - Warm up new inboxes for 2–3 weeks.
   - Keep each inbox around **30–50 new emails a day**. The default cap is 50, and you can change it in Settings.

Fill in `.env` from `.env.example`, then run:

```bash
npm run check:env     # must say "Ready for production."
```

## 2A. Deploy on Vercel + Neon

1. Create a Neon database and copy its connection string, then set it as `DATABASE_URL`.
2. Run the migrations and the first admin, once, from your laptop:
   ```bash
   DATABASE_URL=… SEED_ADMIN_EMAIL=you@fiftyfivetech.io SEED_ADMIN_PASSWORD='…' SEED_ADMIN_NAME='Abhishek Jangid' \
     npm run db:migrate && npm run db:seed
   ```
3. Import the repo into Vercel and add every variable from `.env` under Settings → Environment Variables.
4. Deploy. Vercel picks up `vercel.json` and calls `/api/cron` every 5 minutes, sending the `CRON_SECRET` header automatically.
   - Vercel Cron runs every 5 minutes only on **paid** plans. On the Hobby plan, use an external scheduler (cron-job.org, GitHub Actions) to call `GET https://crm…/api/cron` with the header `Authorization: Bearer <CRON_SECRET>`.
5. Point the domain at Vercel.

## 2B. Deploy on a VM (AWS / Azure / GCP / any Docker host)

```bash
cp .env.example .env              # fill it in; DATABASE_URL=postgres://crm:<POSTGRES_PASSWORD>@db:5432/fiftyfive_crm
export POSTGRES_PASSWORD=…        # same password as in DATABASE_URL
docker compose -f docker-compose.prod.yml up -d --build
```

This starts three services:
- `db`: Postgres
- `web`: the app, on port 3000. Each time it starts, it applies pending migrations and creates the admin from `SEED_ADMIN_*` (password at least 12 characters) if that user doesn't exist yet.
- `worker`: background jobs every 5 minutes

Put HTTPS in front of port 3000. With Caddy, that's one line: `crm.fiftyfivetech.io { reverse_proxy localhost:3000 }`. Back up the `pgdata` volume, or use a managed database.

## 2C. Deploy on Kubeship

Kubeship builds the `Dockerfile` at the repository root on every push to `main` and deploys it with ArgoCD. The workflow, `.github/workflows/kubeship-fiftyfive-crm.yml`, is managed by Kubeship: change settings in the portal, not in the file.

The image is the web app. When it starts, it applies migrations and creates the first admin, then listens on port 8080. Several replicas can start at once, because migrations run under a database lock.

Set these for the service in the Kubeship portal:

| Setting | Value |
|---|---|
| Dockerfile path | `Dockerfile` (the repository root). |
| Port | `8080`. To use another port, set the `PORT` env var to the same number. |
| Memory | Request `256Mi`, limit `512Mi`. The default limit of 128Mi is too small for Next.js under load. |
| Health probe | `tcp` (the default). `http` with `/api/health` also works, but it restarts the pod whenever the database is unreachable. |
| Host | `crm.fiftyfivetech.io` |
| Env vars | Every variable from section 1. For the first start, also `SEED_ADMIN_EMAIL`, `SEED_ADMIN_PASSWORD` (at least 12 characters) and `SEED_ADMIN_NAME`. |
| Cron job | Every 5 minutes (`*/5 * * * *`): `sh -c 'wget -qO- --header "Authorization: Bearer $CRON_SECRET" "$APP_URL/api/cron"'`. If the cron job doesn't receive the service's env vars, put the URL and secret in the command, or call the same URL from any external scheduler. |

The database must be Postgres 13 or later, reachable from the cluster. If it requires SSL, add `?sslmode=require` to `DATABASE_URL`. That works when the server's certificate is publicly trusted, as on Azure Database for PostgreSQL. AWS RDS also needs its CA bundle.

## 3. After the first deploy (15 minutes)

1. Open the site and sign in as the admin. **Change the password** under Settings.
2. Go to **Settings → Team** and add Sagar and the other reps, each with a temporary password.
3. Each rep connects their inbox under **Settings → Your mailbox**, then sends from **Today's activities** with **Send now**. Leave auto-send off at first.
4. Set the email signature, then read through the **sequence wording** in Settings.
5. If you want 55talent.com enquiries captured: under **Settings → Inbound leads**, add the inbox that receives the 55talent emails. Then send one test enquiry and check that it appears under Leads.
6. Create the first ICP list (**ICP lists → New ICP list**). Start with a daily limit of 10–25.
7. Check **`https://crm…/api/health`**. It should return `{"ok":true,"db":"up"}`. Point an uptime monitor at it.
8. **Connect Claude:**
   - On the Team plan, an Owner goes to Organization settings → Connectors → Add → Custom → Web and enters `https://crm.fiftyfivetech.io/api/mcp`. Each rep then clicks Connect.
   - On individual plans, each person adds it under Settings → Connectors.
   - Set the same URL in the FiftyFive Sales plugin's `.mcp.json` (kept outside this repository), and share the plugin.

## 4. Before each update

```bash
npm ci && npm run typecheck && npm run build
# against a DISPOSABLE database (they truncate tables), in this order:
npm run test:engine && npm run test:send && npm run test:team
SKIP_INBOUND=1 npm run test:engine && npm run test:assistant
npm run db:migrate                                 # Vercel only: Docker and Kubeship images migrate on start
```

Back up the production database before deploying a change that adds a migration.

## Security notes
- Mailbox tokens are AES-256-GCM encrypted at rest with `ENCRYPTION_KEY`.
- The Claude connector uses OAuth 2.1 with PKCE, and each rep signs in as themselves. There are no delete tools.
- Every action Claude takes is in the audit log (Settings → Claude).
- In the in-app chat, sending emails, spending Apollo credits and converting prospects only run after the user explicitly confirms.
- `/api/cron` requires `CRON_SECRET`. All other pages and APIs need a signed-in user, except the health check, OAuth and connector endpoints (the connector needs its own bearer token).
- Security headers are set: HSTS, nosniff, frame-deny and referrer policy.
