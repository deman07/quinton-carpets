/**
 * `npm start`: runs the built site as a Node server (what Railway runs),
 * and the daily job alongside it.
 *
 * Railway hands the server its port in PORT, which the adapter reads.
 * It must also listen on every interface, not just localhost, or
 * Railway's proxy cannot reach it, so HOST defaults to 0.0.0.0 here
 * rather than relying on someone remembering to set it.
 *
 * Run `npm run build` first.
 */
process.env.HOST ??= "0.0.0.0";
await import("../dist/server/entry.mjs");

/*
 * The daily job, /api/cron/daily: the day-before reminders and the
 * tidying up. The server is always on, so it calls itself once a day
 * at 15:00 UTC (4pm UK time in summer, 3pm in winter) instead of
 * needing a separate cron service. If the call fails (the database
 * having a bad moment, say) it tries again every ten minutes, up to
 * six times. Running it twice is harmless: each reminder is claimed
 * before it is sent.
 */
const port = process.env.PORT || "4321";
const secret = process.env.CRON_SECRET;
const DAILY_AT_UTC_HOUR = 15;
const RETRY_MS = 10 * 60_000;
const ATTEMPTS = 6;

function msUntilNext(hour, now = new Date()) {
  const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), hour));
  if (next <= now) next.setUTCDate(next.getUTCDate() + 1);
  return next.getTime() - now.getTime();
}

async function runDaily(attempt = 1) {
  let ok = false;
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/cron/daily`, {
      headers: { authorization: `Bearer ${secret}` },
      signal: AbortSignal.timeout(120_000),
    });
    ok = res.ok;
    console.log(`[daily] ${res.status} ${(await res.text()).slice(0, 300)}`);
  } catch (err) {
    console.error("[daily] failed:", err instanceof Error ? err.message : err);
  }
  if (!ok && attempt < ATTEMPTS) setTimeout(() => runDaily(attempt + 1), RETRY_MS);
}

function scheduleDaily() {
  setTimeout(() => {
    void runDaily();
    scheduleDaily();
  }, msUntilNext(DAILY_AT_UTC_HOUR));
}

if (secret) scheduleDaily();
else console.warn("[daily] CRON_SECRET is not set, so the daily reminders are off.");
