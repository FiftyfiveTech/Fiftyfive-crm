# FiftyFive CRM — rules for working on this repo

Read this before changing anything. These rules apply to Claude and to any other AI agent or developer.

**This repo deploys itself.** A push to `main` builds a Docker image (Kubeship workflow). When the image starts, it runs the database migrations against the **live database** and then serves https://fiftyfive-crm.kubeship.io. There is no staging. Every push to `main` is a production release.

---

## 1. Approval before anything leaves this machine

- **Never push, merge, force-push, tag or open a PR without explicit approval** from Abhishek Jangid (Sales Director, the owner) for that specific change.
  - First show what will go out: the files changed, a short summary and the test results.
  - Then ask, for example: "Push these 3 files to main?"
  - Approval for one change does not cover the next one.
- Work on a branch (`claude/<short-topic>`). Commit locally as much as you like. Only push after approval.
- Never use `--force`, never rewrite `main` history, never delete branches you didn't create.
- Never edit `.github/workflows/kubeship-*.yml` or `deploy/**`. Kubeship manages them, and `deploy/**` changes redeploy the cluster through ArgoCD. If one needs changing, explain why and ask.
- Never run anything against the **production database** (migrate, seed, SQL, `db:push`, test scripts). Production migrations happen only through a deploy.

## 2. Secrets and data

- Never commit `.env`, keys, tokens, passwords, connection strings, OAuth client secrets or customer/prospect exports.
  - `.env.example` holds placeholders only.
  - Real values live in Kubeship (repo Variables/Secrets `KSB_FIFTYFIVE_CRM__*` and runtime env).
- The repo may be public. Write every file as if anyone can read it.
- Use invented test data only (`rep.one@example.test`, "Acme Test Ltd"). No real prospect, client or colleague names, emails or phone numbers in code, tests, seeds, fixtures or commit messages.
- Never log email bodies, OAuth tokens, API keys or full request payloads.
- **Never change `ENCRYPTION_KEY` handling** in a way that makes existing data unreadable. It decrypts every connected mailbox (AES-256-GCM in `src/lib/crypto.ts`).

## 3. Database migrations (the riskiest part)

Migrations run automatically on deploy (`scripts/startup.ts`, under an advisory lock), before the new version serves traffic. A bad migration takes the site down or destroys data.

- Change the schema only in `src/db/schema.ts`, then run `npm run db:generate`. Commit the generated `drizzle/NNNN_*.sql` **and** `drizzle/meta/*`.
- **Never edit or delete a migration that is already on `main`.** Fix mistakes with a new migration.
- Migrations must be **additive and backward-compatible**:
  - add tables and columns: OK
  - new columns are nullable or have a default
  - no `DROP TABLE`, `DROP COLUMN`, renames, or type changes that lose data without explicit approval and a written backfill plan
- Renaming or removing an enum value: cast to text, `UPDATE` the existing rows to the new value, then recreate the enum. `0003_simplify_stages.sql` is the example.
- Test every migration both ways:
  - on a fresh empty database (`0000` → latest)
  - on a database that already has data from the previous version
- Call out any migration in the approval message: "This release includes migration 0005, which adds …".

## 4. Behaviour that must not be weakened

These protect the sales team, the email domain and Apollo credits. Don't remove or loosen them unless the owner explicitly asks, and say so in the summary.

**Email sending:**
- Respects each mailbox's daily cap, the send window, weekdays only (Mon–Fri), and review mode.
- Stops for a prospect on a reply, bounce or unsubscribe.
- Follow-ups stay in the same thread.

**Ask Claude chat** (`src/lib/assistant.ts`):
- Actions that send email, spend Apollo credits or convert prospects (the `GATED` tools) run only after the user's "yes" **answers Claude's own question**. A first-message "yes" never counts.
- The usage limits must stay in place: `ASSISTANT_DAILY_LIMIT`, `ASSISTANT_MONTHLY_BUDGET_USD` and `ASSISTANT_MAX_CONCURRENT`.

**Claude connector / MCP tools** (`src/lib/mcp/tools.ts`):
- Every write is audit-logged with actor CLAUDE and runs as the signed-in rep, never as admin.
- **No delete tools.** Don't add tools that delete data, change users or roles, export bulk contact data, or change settings.
- Validate tool inputs with zod, and return errors as `isError`, never as a crash.
- Keep the tool descriptions accurate; Claude decides what to call from them.

**Auth:**
- Every page and API needs a signed-in user, except what `src/middleware.ts` excludes: login, auth, cron, mcp, health, oauth, `.well-known`.
- Don't widen that list.
- `/api/cron` must keep requiring `CRON_SECRET`.
- MCP keeps OAuth 2.1 with PKCE.

**Security headers** in `next.config.mjs` stay on.

## 5. Before asking for approval — checks that must pass

```bash
npm ci
npm run typecheck
npm run build
# DISPOSABLE local database only — these truncate tables. In this order:
npm run test:engine        # engine: 4-step flow, spacing, Marketing list, workspaces, upload, delete, inbound
npm run test:send          # Send now, drafts, Send all queue, lead emails
npm run test:team          # invites, roles, deactivate, workspace checks in Claude's tools, Write/Build with Claude
SKIP_INBOUND=1 npm run test:engine && npm run test:assistant   # the assistant test needs this data
```

- Run the app locally and click through anything you changed: login, both workspaces, Today, ICP lists, prospects, Marketing list, leads, pipeline, dashboard, Team & access, settings and the Ask Claude chat.
- The production container is small: **128 MiB memory limit**, arm64. Avoid heavy dependencies, large in-memory loads and long work inside a web request. Long work belongs in the worker or cron (`src/lib/mail/worker.ts`).
- If a check fails or couldn't be run, say so plainly in the approval message. Don't push around it.

## 6. How to make changes

- Keep changes small and focused. One topic per branch and commit, with a clear commit message.
- Follow the existing structure:
  - business logic in `src/lib/services/*`
  - server actions in `src/lib/actions.ts` and `src/lib/inside-actions.ts`
  - Claude tools in `src/lib/mcp/tools.ts`, shared by the connector and the chat
  - UI in `src/app/(app)/*` and `src/components/*`
  - constants such as stages, regions and service lines in `src/lib/constants.ts`
- New environment variables go in `.env.example` (placeholder value) and `scripts/check-env.ts`, and must be listed in the approval message so they can be added in Kubeship **before** the deploy.
- Keep the current look: the left menu, the Inter / Space Grotesk fonts and the colours in `tailwind.config.ts`. UI changes should match the existing pages.
- Update `README.md` / `DEPLOY.md` when behaviour or setup changes.
- Don't add new paid services or third-party data sharing without approval.

## 7. If something goes wrong after a deploy

- Check `https://fiftyfive-crm.kubeship.io/api/health`. It should return `{"ok":true,"db":"up"}`.
- Roll back by redeploying the previous image in Kubeship, or by reverting the commit (with approval).
  - A migration that already ran is **not** undone by a rollback. This is why migrations must be backward-compatible.
- Tell the owner straight away what happened and what was affected.
