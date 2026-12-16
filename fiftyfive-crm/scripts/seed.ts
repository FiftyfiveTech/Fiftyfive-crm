import "dotenv/config";
import bcrypt from "bcryptjs";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "../src/db/schema";

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const db = drizzle(pool, { schema });

async function main() {
  const email = (process.env.SEED_ADMIN_EMAIL ?? "admin@fiftyfivetech.io").toLowerCase();
  const password = process.env.SEED_ADMIN_PASSWORD ?? "change-me-now";
  let admin = await db.query.users.findFirst({ where: eq(schema.users.email, email) });
  if (!admin) {
    [admin] = await db
      .insert(schema.users)
      .values({ name: process.env.SEED_ADMIN_NAME ?? "Admin", email, role: "ADMIN", passwordHash: await bcrypt.hash(password, 10) })
      .returning();
    console.log(`✔ Admin created: ${email}`);
  } else {
    console.log(`• Admin already exists: ${email}`);
  }

  if (process.env.SEED_DEMO_DATA !== "true") return;
  const existing = await db.select({ id: schema.leads.id }).from(schema.leads).limit(1);
  if (existing.length) return console.log("• Leads exist, skipping demo data");

  let rep = await db.query.users.findFirst({ where: eq(schema.users.email, "demo.rep@fiftyfivetech.io") });
  if (!rep) {
    [rep] = await db.insert(schema.users).values({ name: "Demo Rep", email: "demo.rep@fiftyfivetech.io", role: "REP", passwordHash: await bcrypt.hash("demo-password", 10) }).returning();
  }

  // Fictional demo companies — replace with real data via import.
  const demo: Array<[string, string, string, schema.Region, schema.ServiceLine, schema.Stage, schema.LeadSource, number, string, string, string]> = [
    ["Sahra", "Mansour", "CTO", "MIDDLE_EAST", "STAFF_AUGMENTATION", "MEETING", "APOLLO", 180000, "Desertline Logistics", "desertline.example", "United Arab Emirates"],
    ["Omar", "Haddad", "VP Engineering", "MIDDLE_EAST", "AI_DATA", "PROPOSAL", "OUTBOUND", 240000, "Pearlgate Fintech", "pearlgate.example", "Qatar"],
    ["Layla", "Farouk", "Head of Data", "MIDDLE_EAST", "AI_DATA", "NEW", "APOLLO", 90000, "Marina Analytics", "marina-analytics.example", "United Arab Emirates"],
    ["Daniel", "Brooks", "Director of Engineering", "USA", "STAFF_AUGMENTATION", "ENGAGED", "APOLLO", 150000, "Northbeam Health", "northbeam.example", "United States"],
    ["Priya", "Shah", "VP Platform", "USA", "TALENT_55", "NEW", "INBOUND", 60000, "Cobalt Cart", "cobaltcart.example", "United States"],
    ["Erik", "Lindqvist", "CTO", "NORDICS", "CUSTOM_DEVELOPMENT", "PROPOSAL", "REFERRAL", 320000, "Fjordline Energy", "fjordline.example", "Sweden"],
    ["Anna", "Berg", "Head of Games", "NORDICS", "GAME_STUDIO", "WON", "EVENT", 210000, "Polar Pixel Games", "polarpixel.example", "Sweden"],
    ["Marco", "Rossi", "Engineering Manager", "EUROPE", "STAFF_AUGMENTATION", "LOST", "OUTBOUND", 80000, "Vela Mobility", "vela.example", "Italy"],
    ["Hamad", "Al-Thani", "Digital Transformation Lead", "MIDDLE_EAST", "CUSTOM_DEVELOPMENT", "MEETING", "EVENT", 400000, "Gulfstone Construction", "gulfstone.example", "Qatar"],
    ["Rachel", "Kim", "CTO", "USA", "AI_DATA", "ENGAGED", "LINKEDIN", 120000, "Brightline SaaS", "brightline.example", "United States"],
  ];
  const owners = [admin!.id, rep!.id];
  for (const [i, d] of demo.entries()) {
    const [c] = await db.insert(schema.companies).values({ name: d[8], domain: d[9], country: d[10] }).returning();
    const created = new Date(Date.now() - (i * 6 + 2) * 86400000);
    const [l] = await db.insert(schema.leads).values({
      firstName: d[0], lastName: d[1], title: d[2], region: d[3], serviceLine: d[4], stage: d[5], source: d[6], dealValue: d[7],
      companyId: c.id, ownerId: owners[i % 2], email: `${d[0].toLowerCase()}@${d[9]}`, createdAt: created, stageChangedAt: created,
      lostReason: d[5] === "LOST" ? "Went with in-house hiring" : null,
    }).returning();
    await db.insert(schema.activities).values({ leadId: l.id, userId: owners[i % 2], type: "SYSTEM", body: "Lead created (demo data)", createdAt: created });
    if (!["WON", "LOST", "NEW"].includes(d[5])) {
      await db.insert(schema.activities).values({ leadId: l.id, userId: owners[i % 2], type: "EMAIL", body: "Sent intro email with relevant case studies." });
      if (i % 3 !== 0) {
        await db.insert(schema.tasks).values({ leadId: l.id, assigneeId: owners[i % 2], title: i % 2 ? "Send proposal" : "Follow-up call", dueAt: new Date(Date.now() + (i - 4) * 86400000) });
      }
    }
  }
  console.log(`✔ Demo data: ${demo.length} leads`);
}

main().then(() => pool.end()).catch(async (e) => { console.error(e); await pool.end(); process.exit(1); });
