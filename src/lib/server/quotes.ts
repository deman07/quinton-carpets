/**
 * Quotations: written at the measure, approved by the owner, then
 * emailed to the customer.
 *
 *   draft      the fitter is filling it in (it saves as they go)
 *   submitted  sent to the owner, who is emailed about it
 *   returned   the owner sent it back with a note; the fitter fixes it
 *   approved   the owner approved it; the customer is emailed the quote
 *
 * The owner can also write one and approve it straight away, and can
 * reopen an approved one to change it and send it again. Every step
 * goes into the booking's history. The figures are worked out again
 * here on every save (lib/quote.ts), never taken from the browser.
 */

import { db } from "./db.ts";
import { canSee, isOwner, type Staff } from "./auth.ts";
import { getBooking, logEmail, logEvent } from "./diary.ts";
import { getSettings } from "./catalogue.ts";
import { sendQuote, sendQuoteWaiting } from "./email.ts";
import { notReady, normaliseQuote, quoteTotals, type QuoteArea, type QuoteBody } from "../quote.ts";
import { addDaysISO, todayISO } from "../dates.ts";
import { quoteNumber } from "../admin.ts";
import { money, type RoomInput } from "../pricing.ts";
import type { QuoteData } from "../email-templates.ts";

export type QuoteStatus = "draft" | "submitted" | "returned" | "approved";

export interface QuoteRow {
  id: number;
  ref: string;
  status: QuoteStatus;
  author_id: number | null;
  author_name: string | null;
  salesperson: string;
  measure_date: string | null;
  fitting_date: string | null;
  areas: QuoteBody["areas"];
  extras: QuoteBody["extras"];
  instructions: string;
  internal_note: string;
  owner_note: string;
  total: number;
  deposit: number;
  created_at: string;
  updated_at: string;
  submitted_at: string | null;
  approved_at: string | null;
  approved_by: string | null;
  emailed_at: string | null;
  // The booking it belongs to.
  name: string;
  phone: string;
  email: string;
  address: string;
  postcode: string;
  date: string;
  slot: string;
  booking_status: string;
  assigned_to: number | null;
}

const SELECT = `SELECT q.*, s.name AS author_name,
                       b.name, b.phone, b.email, b.address, b.postcode, b.date, b.slot,
                       b.status AS booking_status, b.assigned_to
                  FROM quotes q
                  JOIN bookings b ON b.ref = q.ref
                  LEFT JOIN staff s ON s.id = q.author_id`;

export async function getQuote(id: number): Promise<QuoteRow | null> {
  if (!Number.isInteger(id) || id <= 0) return null;
  return db.prepare(`${SELECT} WHERE q.id = ?1`).bind(id).first<QuoteRow>();
}

export const bodyOf = (q: QuoteRow): QuoteBody => ({
  salesperson: q.salesperson,
  measureDate: q.measure_date,
  fittingDate: q.fitting_date,
  areas: q.areas ?? [],
  extras: q.extras ?? [],
  instructions: q.instructions,
  internalNote: q.internal_note,
  deposit: Number(q.deposit),
});

/** May this person open the quote? Owners always; anybody else if they can see its booking. */
export const canOpen = (staff: Staff, q: Pick<QuoteRow, "assigned_to">) => isOwner(staff) || canSee(staff, q);

/** May they change it now? Staff while it's theirs to write; the owner until it's approved. */
export function canEdit(staff: Staff, q: Pick<QuoteRow, "status" | "assigned_to">): boolean {
  if (!canOpen(staff, q)) return false;
  if (isOwner(staff)) return q.status !== "approved";
  return q.status === "draft" || q.status === "returned";
}

/** What the emails need. */
export async function quoteData(q: QuoteRow): Promise<QuoteData> {
  const { quoteValidDays } = await getSettings();
  const from = (q.approved_at ?? new Date().toISOString()).slice(0, 10);
  return { ...bodyOf(q), number: quoteNumber(q.id), validUntil: addDaysISO(from, quoteValidDays) };
}

export type QuoteOutcome = { ok: true; id: number; message: string } | { ok: false; status: number; error: string };
const fail = (status: number, error: string): QuoteOutcome => ({ ok: false, status, error });

/**
 * Starts the quotation for a booking, or opens the one already being
 * written. When the customer used the instant estimate first, its rooms
 * and floor are copied in to start from.
 */
export async function startQuote(ref: string, staff: Staff): Promise<QuoteOutcome> {
  const booking = await getBooking(ref);
  if (!booking || !canSee(staff, booking)) return fail(404, "There's no booking with that reference.");
  if (booking.status === "cancelled") return fail(409, "That booking is cancelled.");

  const open = await db
    .prepare(`SELECT id FROM quotes WHERE ref = ?1 AND status <> 'approved' ORDER BY id DESC LIMIT 1`)
    .bind(ref)
    .first<{ id: number }>();
  if (open) return { ok: true, id: open.id, message: "Opened the quotation already started." };

  let areas: QuoteArea[] = [];
  if (booking.estimate) {
    const est = await db
      .prepare(`SELECT input FROM estimates WHERE code = ?1`)
      .bind(booking.estimate)
      .first<{ input: { floor?: { name?: string; pricePerSqm?: number }; rooms?: RoomInput[] } }>();
    const floor = est?.input?.floor;
    areas = (est?.input?.rooms ?? [])
      .filter((r) => r.kind === "room")
      .map((r) => {
        const room = r as Extract<RoomInput, { kind: "room" }>;
        return {
          room: room.name,
          width: room.width,
          length: room.length,
          m2: null,
          product: floor?.name ?? "",
          colour: "",
          priceM2: typeof floor?.pricePerSqm === "number" ? floor.pricePerSqm : null,
        };
      });
  }

  const now = new Date().toISOString();
  const row = await db
    .prepare(
      `INSERT INTO quotes (ref, status, author_id, salesperson, measure_date, areas, extras, created_at, updated_at)
       VALUES (?1, 'draft', ?2, ?3, ?4, ?5::text::jsonb, '[]'::jsonb, ?6, ?6) RETURNING id`,
    )
    .bind(ref, staff.id, staff.name, todayISO(), JSON.stringify(areas), now)
    .first<{ id: number }>();
  await logEvent(ref, staff.name, `Started quotation ${quoteNumber(row!.id)}${areas.length ? " (from their online estimate)" : ""}`);
  return { ok: true, id: row!.id, message: "Quotation started." };
}

/**
 * The lines go in as JSON text, cast by Postgres (::text::jsonb). Handed
 * a string for a jsonb parameter the driver would encode it a second
 * time, and handed an array it might send a Postgres array instead.
 */
async function write(id: number, body: QuoteBody, extra = "", params: unknown[] = []): Promise<void> {
  const t = quoteTotals(body);
  await db
    .prepare(
      `UPDATE quotes SET salesperson = ?2, measure_date = ?3, fitting_date = ?4, areas = ?5::text::jsonb, extras = ?6::text::jsonb,
              instructions = ?7, internal_note = ?8, total = ?9, deposit = ?10, updated_at = ?11${extra}
        WHERE id = ?1`,
    )
    .bind(
      id, body.salesperson, body.measureDate, body.fittingDate, JSON.stringify(body.areas), JSON.stringify(body.extras),
      body.instructions, body.internalNote, t.total, t.deposit, new Date().toISOString(), ...params,
    )
    .run();
}

export type QuoteAction =
  | { action: "save"; quote: unknown }
  | { action: "submit"; quote?: unknown }
  | { action: "approve"; quote?: unknown; notify?: boolean }
  | { action: "return"; note: string }
  | { action: "reopen" }
  | { action: "delete" };

export async function quoteAction(id: number, a: QuoteAction, staff: Staff): Promise<QuoteOutcome> {
  const q = await getQuote(id);
  if (!q || !canOpen(staff, q)) return fail(404, "There's no quotation with that number.");
  const owner = isOwner(staff);
  const no = quoteNumber(q.id);
  // A save can ride along with submit and approve, so nothing typed is lost.
  const incoming = "quote" in a && a.quote !== undefined ? normaliseQuote(a.quote) : null;

  switch (a.action) {
    case "save": {
      if (!canEdit(staff, q)) return fail(409, q.status === "submitted" ? "It's with the owner now. Ask them to send it back to change it." : "It can't be changed now.");
      await write(id, incoming ?? bodyOf(q));
      return { ok: true, id, message: "Saved." };
    }

    case "submit": {
      if (!canEdit(staff, q) || !(q.status === "draft" || q.status === "returned")) return fail(409, "It has already been sent.");
      const body = incoming ?? bodyOf(q);
      const why = notReady(body);
      if (why) return fail(400, why);
      await write(id, body, `, status = 'submitted', submitted_at = ?12, owner_note = ''`, [new Date().toISOString()]);
      const t = quoteTotals(body);
      await logEvent(q.ref, staff.name, `Sent quotation ${no} for approval (${money(t.total)})`);
      // The measure has happened, so the booking moves on too.
      if (q.booking_status === "new" || q.booking_status === "called") {
        await db.prepare(`UPDATE bookings SET status = 'measured', updated_at = ?2 WHERE ref = ?1`).bind(q.ref, new Date().toISOString()).run();
        await logEvent(q.ref, staff.name, `Status: ${q.booking_status} → measured`);
      }
      const fresh = (await getQuote(id))!;
      if (!owner) logEmail(q.ref, "site", "quote waiting for approval (to the shop)", sendQuoteWaiting(fresh, await quoteData(fresh), id));
      return { ok: true, id, message: owner ? "Ready to approve." : "Sent to the owner for approval." };
    }

    case "approve": {
      if (!owner) return fail(403, "Only the owner can approve a quotation.");
      if (q.status === "approved") return fail(409, "It's already approved.");
      const body = incoming ?? bodyOf(q);
      const why = notReady(body);
      if (why) return fail(400, why);
      const now = new Date().toISOString();
      await write(id, body, `, status = 'approved', approved_at = ?12, approved_by = ?13, submitted_at = coalesce(submitted_at, ?12)`, [now, staff.name]);
      const fresh = (await getQuote(id))!;
      const t = quoteTotals(body);
      await logEvent(q.ref, staff.name, `Approved quotation ${no} (${money(t.total)})`);
      if (q.booking_status === "new" || q.booking_status === "called") {
        await db.prepare(`UPDATE bookings SET status = 'measured', updated_at = ?2 WHERE ref = ?1`).bind(q.ref, now).run();
        await logEvent(q.ref, staff.name, `Status: ${q.booking_status} → measured`);
      }
      const notify = a.notify !== false && Boolean(fresh.email);
      if (notify) {
        const data = await quoteData(fresh);
        logEmail(
          q.ref,
          "site",
          `quotation ${no}`,
          sendQuote(fresh, data).then(async (r) => {
            if (r.sent) await db.prepare(`UPDATE quotes SET emailed_at = ?2 WHERE id = ?1`).bind(id, new Date().toISOString()).run();
            return r;
          }),
        );
      }
      return {
        ok: true,
        id,
        message: notify ? "Approved. The quotation is on its way to the customer." : fresh.email ? "Approved. Not emailed." : "Approved. They have no email, so print it or ring them.",
      };
    }

    case "return": {
      if (!owner) return fail(403, "Only the owner can send a quotation back.");
      if (q.status !== "submitted") return fail(409, "Only a quotation waiting for approval can be sent back.");
      const note = String(a.note ?? "").trim().slice(0, 1000);
      if (!note) return fail(400, "Say what needs changing.");
      await db
        .prepare(`UPDATE quotes SET status = 'returned', owner_note = ?2, updated_at = ?3 WHERE id = ?1`)
        .bind(id, note, new Date().toISOString())
        .run();
      await logEvent(q.ref, staff.name, `Sent quotation ${no} back to ${q.author_name ?? q.salesperson ?? "the fitter"}: ${note}`);
      return { ok: true, id, message: `Sent back to ${q.author_name ?? "them"}.` };
    }

    case "reopen": {
      if (!owner) return fail(403, "Only the owner can reopen a quotation.");
      if (q.status !== "approved") return fail(409, "It isn't approved.");
      await db.prepare(`UPDATE quotes SET status = 'submitted', updated_at = ?2 WHERE id = ?1`).bind(id, new Date().toISOString()).run();
      await logEvent(q.ref, staff.name, `Reopened quotation ${no} to change it`);
      return { ok: true, id, message: "Reopened. Approve it again to send the customer the new version." };
    }

    case "delete": {
      if (q.status === "approved") return fail(409, "An approved quotation is kept. Reopen it to change it.");
      if (!owner && !(q.author_id === staff.id && (q.status === "draft" || q.status === "returned"))) {
        return fail(403, "Only the owner, or whoever started it, can delete it.");
      }
      await db.prepare(`DELETE FROM quotes WHERE id = ?1`).bind(id).run();
      await logEvent(q.ref, staff.name, `Deleted quotation ${no}`);
      return { ok: true, id, message: "Deleted." };
    }

    default:
      return fail(400, "Unknown action.");
  }
}

/** The Quotes tab: what each person should see. */
export async function listQuotes(staff: Staff, status: string): Promise<QuoteRow[]> {
  const params: unknown[] = [];
  const where: string[] = [];
  if (!isOwner(staff)) {
    params.push(staff.id);
    where.push(`(q.author_id = ?1 OR b.assigned_to = ?1)`);
  }
  if (status === "open") where.push(`q.status IN ('draft','returned')`);
  else if (["draft", "submitted", "returned", "approved"].includes(status)) {
    params.push(status);
    where.push(`q.status = ?${params.length}`);
  }
  const order = status === "approved" ? "q.approved_at DESC" : "q.updated_at DESC";
  const { results } = await db
    .prepare(`${SELECT} ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY ${order} LIMIT 200`)
    .bind(...params)
    .all<QuoteRow>();
  return results;
}
