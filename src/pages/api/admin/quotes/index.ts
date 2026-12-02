/**
 * POST /api/admin/quotes { ref } , starts the quotation for a booking,
 * or answers with the one already being written. Anybody who can see
 * the booking. See lib/server/quotes.ts.
 */

import type { APIRoute } from "astro";
import { json } from "../../../../lib/server/env.ts";
import { startQuote } from "../../../../lib/server/quotes.ts";
import { isBookingRef } from "../../../../lib/codes.ts";

export const prerender = false;

export const POST: APIRoute = async ({ request, locals }) => {
  let ref = "";
  try {
    ref = String(((await request.json()) as { ref?: string }).ref ?? "").toUpperCase();
  } catch {
    return json({ error: "Couldn't read that." }, 400);
  }
  if (!isBookingRef(ref)) return json({ error: "That isn't a booking reference." }, 400);
  try {
    const out = await startQuote(ref, locals.staff!);
    if (!out.ok) return json({ error: out.error }, out.status);
    return json({ ok: true, id: out.id, message: out.message });
  } catch (err) {
    console.error("quote start failed", err);
    return json({ error: "That didn't work. Try again in a moment." }, 500);
  }
};

export const ALL: APIRoute = () => json({ error: "Send it with POST." }, 405, { allow: "POST" });
