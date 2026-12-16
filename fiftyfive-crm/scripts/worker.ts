import "dotenv/config";
import { runWorker } from "../src/lib/mail/worker";

const EVERY = Number(process.env.WORKER_INTERVAL_SECONDS ?? 300) * 1000;

async function tick() {
  try {
    const r = await runWorker();
    console.log(JSON.stringify(r));
  } catch (e) {
    console.error("worker error", e);
  }
}

if (process.argv.includes("--once")) {
  tick().then(() => process.exit(0));
} else {
  tick();
  setInterval(tick, EVERY);
}
