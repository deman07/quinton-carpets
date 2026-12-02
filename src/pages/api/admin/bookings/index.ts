/**
 * POST /api/admin/bookings , a booking typed in by staff: somebody who
 * rang, or came into the shop. The owner and anyone allowed to add
 * bookings (staff.can_book). See createBooking in lib/server/diary.ts.
 */

import type { APIRoute } from "astro";
import { json } from "../../../../lib/server/env.ts";
import { createBooking, type NewBooking } from "../../../../lib/server/diary.ts";
import { canBook } from "../../../../lib/server/auth.ts";

export const prerender = false;

export const POST: APIRoute = async ({ request, locals }) => {
  const staff = locals.staff!;
  if (!canBook(staff)) return json({ error: "Ask the owner to let you add bookings." }, 403);

  let body: Partial<NewBooking>;
  try {
    body = (await request.json()) as Partial<NewBooking>;
  } catch {
    return json({ error: "Couldn't read that." }, 400);
  }

  try {
    const out = await createBooking(body, staff);
    if (!out.ok) return json({ error: out.error, field: out.field }, out.status);
    return json({ ok: true, ref: out.ref, message: out.message });
  } catch (err) {
    console.error("manual booking failed", err);
    return json({ error: "That didn't save. Try again in a moment." }, 500);
  }
};

export const ALL: APIRoute = () => json({ error: "Send a booking with POST." }, 405, { allow: "POST" });
