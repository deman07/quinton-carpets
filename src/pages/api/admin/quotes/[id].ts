/**
 * POST /api/admin/quotes/:id , every change to a quotation: save,
 * submit, approve, return, reopen, delete. Who may do which is decided
 * in lib/server/quotes.ts.
 */

import type { APIRoute } from "astro";
import { json } from "../../../../lib/server/env.ts";
import { quoteAction, type QuoteAction } from "../../../../lib/server/quotes.ts";

export const prerender = false;

export const POST: APIRoute = async ({ params, request, locals }) => {
  const id = Number(params.id);
  if (!Number.isInteger(id) || id <= 0) return json({ error: "That isn't a quotation number." }, 400);
  let body: QuoteAction;
  try {
    body = (await request.json()) as QuoteAction;
  } catch {
    return json({ error: "Couldn't read that." }, 400);
  }
  try {
    const out = await quoteAction(id, body, locals.staff!);
    if (!out.ok) return json({ error: out.error }, out.status);
    return json({ ok: true, id: out.id, message: out.message });
  } catch (err) {
    console.error("quote change failed", err);
    return json({ error: "That didn't save. Try again in a moment." }, 500);
  }
};

export const ALL: APIRoute = () => json({ error: "Send a change with POST." }, 405, { allow: "POST" });
