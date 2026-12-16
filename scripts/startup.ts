/**
 * Runs in the container before the web server starts (see Dockerfile CMD):
 *  1. applies pending database migrations, holding a Postgres advisory lock so that
 *     several replicas starting at once don't run them concurrently;
 *  2. creates the first admin when SEED_ADMIN_EMAIL and SEED_ADMIN_PASSWORD are set
 *     and no user with that email exists yet.
 * `npm run build:startup` bundles it into dist/startup.cjs, so the slim runtime image
 * needs neither tsx nor the dev dependencies.
 */
import bcrypt from "bcryptjs";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Pool, type PoolClient } from "pg";

const MIGRATION_LOCK = 5_505_505; // any app-wide constant

async function ensureAdmin(client: PoolClient) {
  const email = process.env.SEED_ADMIN_EMAIL?.trim().toLowerCase();
  const password = process.env.SEED_ADMIN_PASSWORD ?? "";
  if (!email || !password) return;
  // The site is on the public internet: never create an admin with a guessable password.
  if (password.length < 12 || /change-me/i.test(password)) {
    console.warn("• First admin not created: SEED_ADMIN_PASSWORD must be at least 12 characters and not a placeholder");
    return;
  }
  const r = await client.query(
    `insert into users (name, email, role, password_hash) values ($1, $2, 'ADMIN', $3) on conflict (email) do nothing`,
    [process.env.SEED_ADMIN_NAME?.trim() || "Admin", email, await bcrypt.hash(password, 10)],
  );
  console.log(r.rowCount ? `✔ Admin created: ${email}` : `• Admin already exists: ${email}`);
}

async function main() {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set");
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
  const client = await pool.connect();
  try {
    await client.query("select pg_advisory_lock($1)", [MIGRATION_LOCK]);
    await migrate(drizzle(client), { migrationsFolder: "./drizzle" });
    console.log("✔ Database migrated");
    await ensureAdmin(client);
  } finally {
    await client.query("select pg_advisory_unlock($1)", [MIGRATION_LOCK]).catch(() => {});
    client.release();
    await pool.end();
  }
}

main().catch((e) => {
  console.error("Startup failed:", e);
  process.exit(1);
});
