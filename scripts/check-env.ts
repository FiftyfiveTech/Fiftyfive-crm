/** Run before going live: `npm run check:env`. Exits non-zero if something required is missing or unsafe. */
import "dotenv/config";

const req = ["DATABASE_URL", "APP_URL", "NEXTAUTH_URL", "NEXTAUTH_SECRET", "ENCRYPTION_KEY", "CRON_SECRET"];
const opt: Record<string, string> = {
  APOLLO_API_KEY: "ICP lists, hiring signals and email reveal",
  GOOGLE_CLIENT_ID: "Gmail sending + reply detection",
  GOOGLE_CLIENT_SECRET: "Gmail sending + reply detection",
  MICROSOFT_CLIENT_ID: "Outlook sending + reply detection",
  MICROSOFT_CLIENT_SECRET: "Outlook sending + reply detection",
  ANTHROPIC_API_KEY: "the in-app Ask Claude chat",
};
let bad = 0;
for (const k of req) {
  const v = process.env[k];
  if (!v) { console.log(`✗ ${k} is missing`); bad++; continue; }
  if (/change-me|local-dev|^test/i.test(v)) { console.log(`✗ ${k} still has a placeholder value`); bad++; continue; }
  if ((k === "NEXTAUTH_SECRET" || k === "ENCRYPTION_KEY" || k === "CRON_SECRET") && v.length < 24) { console.log(`✗ ${k} is too short (use: openssl rand -base64 32)`); bad++; continue; }
  console.log(`✓ ${k}`);
}
for (const k of ["APP_URL", "NEXTAUTH_URL"]) {
  const v = process.env[k];
  if (v && !v.startsWith("https://")) { console.log(`✗ ${k} must be https:// in production (Claude connector + OAuth need it)`); bad++; }
}
if (process.env.APP_URL && process.env.NEXTAUTH_URL && process.env.APP_URL !== process.env.NEXTAUTH_URL) { console.log("✗ APP_URL and NEXTAUTH_URL should be the same"); bad++; }
for (const [k, why] of Object.entries(opt)) console.log(process.env[k] ? `✓ ${k}` : `• ${k} not set — needed for ${why}`);
console.log(bad ? `\n${bad} problem(s) to fix before going live.` : "\nReady for production.");
process.exit(bad ? 1 : 0);
