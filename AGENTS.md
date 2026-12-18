# AGENTS.md

All rules for AI agents and developers working on this repo are in **[CLAUDE.md](./CLAUDE.md)**. Read it in full before making changes.

The short version:

1. **Pushing to `main` deploys to production** (https://fiftyfive-crm.kubeship.io) and runs database migrations on the live database. There is no staging.
2. **Nothing is pushed, merged or tagged without explicit approval** from the owner (Abhishek Jangid), given for that specific change.
3. **Never commit secrets** or real prospect/client data. The repo may be public.
4. **Migrations are additive and backward-compatible.** Never edit a migration that is already on `main`.
5. **Don't weaken the guardrails:**
   - email caps, the send window and review mode
   - the chat's confirmation gate and usage limits
   - the audit log, and no delete tools for Claude
   - auth, the cron secret and the security headers
6. **Before asking for approval**, typecheck, build and the tests must pass. Run the tests against a disposable database only.
7. **Never touch** `deploy/**` or `.github/workflows/kubeship-*.yml`. Kubeship manages them.
