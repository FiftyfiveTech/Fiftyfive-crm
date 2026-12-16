/**
 * Overload protection for Ask Claude (not a usage cap):
 * - one question at a time per user, so double clicks or several tabs can't pile up requests;
 * - at most ASSISTANT_MAX_CONCURRENT questions running at once on this server (default 10). Extra
 *   questions wait briefly for a free slot, then get a "busy" message instead of piling onto the
 *   database and the Anthropic account's rate limits.
 * State is in memory, per server process.
 */

const busyUsers = new Set<string>();
let running = 0;
const waiting: (() => void)[] = [];

export function maxConcurrent() {
  const n = Number(process.env.ASSISTANT_MAX_CONCURRENT);
  return Number.isInteger(n) && n > 0 ? n : 10;
}

export type Slot = { ok: true; release: () => void } | { ok: false; status: number; reason: string };

/** Waits at most 15 s, so waiting plus answering (≤ 100 s) stays inside the route's 120 s limit. */
export async function acquireSlot(userId: string, waitMs = 15_000): Promise<Slot> {
  if (busyUsers.has(userId)) {
    return { ok: false, status: 429, reason: "I'm still working on your previous question. Wait for it to finish, then ask again." };
  }
  busyUsers.add(userId);

  if (running < maxConcurrent()) {
    running++;
  } else {
    // A released slot is handed straight to the next waiter, so `running` stays the same.
    const gotSlot = await new Promise<boolean>((resolve) => {
      const wake = () => {
        clearTimeout(timer);
        resolve(true);
      };
      const timer = setTimeout(() => {
        const i = waiting.indexOf(wake);
        if (i >= 0) waiting.splice(i, 1);
        resolve(false);
      }, waitMs);
      waiting.push(wake);
    });
    if (!gotSlot) {
      busyUsers.delete(userId);
      return { ok: false, status: 503, reason: "Claude is busy with other questions right now. Try again in a moment." };
    }
  }

  let released = false;
  return {
    ok: true,
    release: () => {
      if (released) return;
      released = true;
      busyUsers.delete(userId);
      const next = waiting.shift();
      if (next) next();
      else running--;
    },
  };
}
