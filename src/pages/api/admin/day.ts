/**
 * GET /api/admin/day?date=YYYY-MM-DD[&except=QC-…] , how full each
 * window is on a day, and whether the shop offers it at all. For the
 * window picker when a booking is typed in or moved. `except` leaves
 * out the booking being moved, so its own place doesn't count.
 */

import type { APIRoute } from "astro";
import { json } from "../../../lib/server/env.ts";
import { dayWindows } from "../../../lib/server/diary.ts";
import { parseISO } from "../../../lib/dates.ts";
import { isBookingRef } from "../../../lib/codes.ts";

export const prerender = false;

export const GET: APIRoute = async ({ url }) => {
  const date = url.searchParams.get("date") ?? "";
  if (!parseISO(date)) return json({ error: "Pick a date." }, 400);
  const except = (url.searchParams.get("except") ?? "").toUpperCase();
  try {
    return json({ date, windows: await dayWindows(date, isBookingRef(except) ? except : "") });
  } catch (err) {
    console.error("day lookup failed", err);
    return json({ error: "Couldn't read the diary just now." }, 500);
  }
};
