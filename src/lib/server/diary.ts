/**
 * Changes staff make to a booking in the diary.
 *
 * Every change is written together with a line in booking_events ,
 * who, when, what , in one transaction, so the history on each
 * booking is never missing a step. Emails to the customer go after
 * the change is saved and never undo it.
 */

import { db, type Statement } from "./db.ts";
import { capacityFor } from "./availability.ts";
import { after } from "./env.ts";
import { getDiaryRules, getSettings } from "./catalogue.ts";
import {
  sendCancelled,
  sendConfirmation,
  sendRescheduled,
  sendThanks,
  type Sent,
} from "./email.ts";
import { longDate, parseISO, slotKey, slotLabel, todayISO, windowClosed, SLOTS, type SlotKey } from "../dates.ts";
import { mintBookingRef, mintReferralCode } from "../codes.ts";
import { seesAll, isOwner, type Staff } from "./auth.ts";
import type { BookingData } from "../email-templates.ts";

export const STATUSES = ["new", "called", "measured", "fitted", "cancelled"] as const;
export type Status = (typeof STATUSES)[number];
/** What the status dropdown offers. Cancelling is its own button. */
export const OPEN_STATUSES = ["new", "called", "measured", "fitted"] as const;

export interface BookingRow extends BookingData {
  status: Status;
  staff_notes: string | null;
  reward_earned: number | null;
  assigned_to: number | null;
}

export async function getBooking(ref: string): Promise<BookingRow | null> {
  return db
    .prepare(
      `SELECT b.ref, b.name, b.phone, b.email, b.address, b.postcode, b.date, b.slot, b.notes,
              b.estimate_code AS estimate, b.referred_by AS referral, b.status, b.staff_notes,
              b.assigned_to, r.code AS "referralCode",
              (SELECT reward_earned FROM referral_codes WHERE code = b.referred_by) AS reward_earned
         FROM bookings b LEFT JOIN referral_codes r ON r.owner_ref = b.ref
        WHERE b.ref = ?1`,
    )
    .bind(ref)
    .first<BookingRow>();
}

const event = (ref: string, actor: string, what: string, now: Date, kind: string | null = null) =>
  db
    .prepare(`INSERT INTO booking_events (ref, at, actor, what, kind) VALUES (?1, ?2, ?3, ?4, ?5)`)
    .bind(ref, now.toISOString(), actor, what, kind);

/** A line in a booking's history, written outside a transaction. */
export const logEvent = (ref: string, actor: string, what: string, kind: string | null = null) =>
  event(ref, actor, what, new Date(), kind).run();

const touch = (ref: string, now: Date) =>
  db.prepare(`UPDATE bookings SET updated_at = ?2 WHERE ref = ?1`).bind(ref, now.toISOString());

/** Logs an email going out, or not, against the booking. Never throws. */
export function logEmail(ref: string, actor: string, label: string, p: Promise<Sent>): void {
  after(
    p.then((r) =>
      event(ref, actor, r.sent ? `Emailed: ${label}` : `Email not sent (${label}): ${r.reason.slice(0, 160)}`, new Date()).run(),
    ),
  );
}

export type Action =
  | { action: "status"; status: string; notify?: boolean }
  | { action: "notes"; notes: string }
  | { action: "note"; text: string }
  | { action: "assign"; staffId: number | null }
  | { action: "edit"; name: string; phone: string; email: string; address: string; postcode: string; notes: string }
  | { action: "reschedule"; date: string; slot: string; notify?: boolean; overbook?: boolean }
  | { action: "cancel"; notify?: boolean; reason?: string }
  | { action: "reinstate"; overbook?: boolean }
  | { action: "reward"; earned: boolean }
  | { action: "resend" }
  | { action: "thanks" };

/** What somebody who is not an owner may do to a booking they can see. */
export const STAFF_ACTIONS = new Set(["status", "note"]);

export type Outcome =
  | { ok: true; booking: BookingRow; message: string }
  | { ok: false; status: number; error: string; full?: boolean };

const fail = (status: number, error: string, full = false): Outcome => ({ ok: false, status, error, full });

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/** "name, phone and email" */
const listOf = (xs: string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);

/**
 * Takes a place in a window, under the same lock the public booking
 * form uses, so a member of staff and a customer cannot both take the
 * last place. Returns the rows of the guarded UPDATE: empty means full.
 */
async function intoWindow(
  ref: string,
  date: string,
  slot: SlotKey,
  set: string,
  extra: unknown[],
  overbook: boolean,
  follow: Statement[],
): Promise<boolean> {
  const capacity = await capacityFor(slot);
  const rows = await db.batch([
    db.prepare(`SELECT pg_advisory_xact_lock(hashtext(?1))`).bind(`booking:${slotKey(date, slot)}`),
    db
      .prepare(
        `UPDATE bookings SET ${set}
          WHERE ref = ?1
            AND (?4::boolean OR (SELECT count(*) FROM bookings
                                  WHERE date = ?2 AND slot = ?3 AND status <> 'cancelled' AND ref <> ?1) < ?5)
        RETURNING ref`,
      )
      .bind(ref, date, slot, overbook, capacity, ...extra),
    // Only written if the update was, by checking it took effect.
    ...follow,
  ]);
  return (rows[1]?.length ?? 0) > 0;
}

export async function applyAction(ref: string, a: Action, staff: Staff, now = new Date()): Promise<Outcome> {
  const before = await getBooking(ref);
  if (!before) return fail(404, "There's no booking with that reference.");
  const who = staff.name;
  const iso = now.toISOString();

  switch (a.action) {
    case "status": {
      if (!(OPEN_STATUSES as readonly string[]).includes(a.status)) {
        return fail(400, `Status must be one of: ${OPEN_STATUSES.join(", ")}.`);
      }
      if (before.status === "cancelled") return fail(409, "Reinstate the booking before changing its status.");
      if (before.status === a.status) return { ok: true, booking: before, message: "No change." };
      await db.batch([
        db.prepare(`UPDATE bookings SET status = ?2, updated_at = ?3 WHERE ref = ?1`).bind(ref, a.status, iso),
        event(ref, who, `Status: ${before.status} → ${a.status}`, now),
      ]);
      const booking = (await getBooking(ref))!;
      if (a.status === "fitted" && a.notify) logEmail(ref, "site", "thank-you", sendThanks(booking));
      return { ok: true, booking, message: a.status === "fitted" && a.notify ? "Saved , thank-you email on its way." : "Saved." };
    }

    case "notes": {
      const notes = String(a.notes ?? "").trim().slice(0, 2000);
      if (notes === (before.staff_notes ?? "")) return { ok: true, booking: before, message: "No change." };
      await db.batch([
        db.prepare(`UPDATE bookings SET staff_notes = ?2, updated_at = ?3 WHERE ref = ?1`).bind(ref, notes || null, iso),
        event(ref, who, notes ? "Notes updated" : "Notes cleared", now),
      ]);
      return { ok: true, booking: (await getBooking(ref))!, message: "Notes saved." };
    }

    case "reschedule": {
      const date = String(a.date ?? "");
      const slot = String(a.slot ?? "") as SlotKey;
      if (!parseISO(date)) return fail(400, "Pick a date.");
      if (!SLOTS.some((s) => s.key === slot)) return fail(400, "Pick a window.");
      if (date < todayISO(now)) return fail(400, "That date has already gone.");
      const closed = windowClosed(date, slot, await getDiaryRules());
      if (closed && !a.overbook) return fail(400, `${closed}. Tick "Put it in anyway" to move it there regardless.`);
      if (before.status === "cancelled") return fail(409, "Reinstate the booking before moving it.");
      if (date === before.date && slot === before.slot) return fail(400, "That's when it already is.");

      const what = `Moved from ${longDate(before.date)} ${slotLabel(before.slot)} to ${longDate(date)} ${slotLabel(slot)}${a.overbook ? " (overbooked)" : ""}`;
      const moved = await intoWindow(
        ref,
        date,
        slot,
        `date = ?2, slot = ?3, updated_at = ?6, reminded_at = NULL`,
        [iso],
        Boolean(a.overbook),
        [
          db
            .prepare(
              `INSERT INTO booking_events (ref, at, actor, what)
               SELECT ?1, ?2, ?3, ?4 FROM bookings WHERE ref = ?1 AND date = ?5 AND slot = ?6`,
            )
            .bind(ref, iso, who, what, date, slot),
        ],
      );
      if (!moved) return fail(409, `${longDate(date)}, ${slotLabel(slot)} is full. Tick "Put it in anyway" to overbook it.`, true);

      const booking = (await getBooking(ref))!;
      if (a.notify) logEmail(ref, "site", "booking moved", sendRescheduled(booking, { date: before.date, slot: before.slot }));
      return { ok: true, booking, message: a.notify ? "Moved , the customer is being emailed." : "Moved." };
    }

    case "cancel": {
      if (before.status === "cancelled") return { ok: true, booking: before, message: "Already cancelled." };
      const reason = String(a.reason ?? "").trim().slice(0, 300);
      await db.batch([
        db.prepare(`UPDATE bookings SET status = 'cancelled', updated_at = ?2 WHERE ref = ?1`).bind(ref, iso),
        event(ref, who, `Cancelled (was ${before.status})${reason ? `: ${reason}` : ""}`, now),
      ]);
      const booking = (await getBooking(ref))!;
      if (a.notify) logEmail(ref, "site", "booking cancelled", sendCancelled(booking));
      return { ok: true, booking, message: a.notify ? "Cancelled , the customer is being emailed." : "Cancelled." };
    }

    case "reinstate": {
      if (before.status !== "cancelled") return fail(400, "It isn't cancelled.");
      const back = await intoWindow(
        ref,
        before.date,
        before.slot as SlotKey,
        `status = 'new', updated_at = ?6`,
        [iso],
        Boolean(a.overbook),
        [
          db
            .prepare(
              `INSERT INTO booking_events (ref, at, actor, what)
               SELECT ?1, ?2, ?3, ?4 FROM bookings WHERE ref = ?1 AND status = 'new'`,
            )
            .bind(ref, iso, who, `Reinstated${a.overbook ? " (overbooked)" : ""}`),
        ],
      );
      if (!back) return fail(409, `Its window has filled up since. Move it, or tick "Put it in anyway".`, true);
      return { ok: true, booking: (await getBooking(ref))!, message: "Reinstated." };
    }

    case "reward": {
      if (!before.referral) return fail(400, "Nobody referred this booking.");
      await db.batch([
        db.prepare(`UPDATE referral_codes SET reward_earned = ?2 WHERE code = ?1`).bind(before.referral, a.earned ? 1 : 0),
        touch(ref, now),
        event(ref, who, a.earned ? `Referral reward earned for ${before.referral}` : `Referral reward withdrawn for ${before.referral}`, now),
      ]);
      return { ok: true, booking: (await getBooking(ref))!, message: "Saved." };
    }

    case "resend": {
      if (before.status === "cancelled") return fail(409, "It's cancelled , reinstate it first.");
      // Only the customer's copy: the shop already has its own.
      logEmail(ref, "site", "confirmation (resent)", sendConfirmation(before));
      await event(ref, who, "Asked for the confirmation to be sent again", now).run();
      return { ok: true, booking: before, message: "Sending it again." };
    }

    case "thanks": {
      if (before.status !== "fitted") return fail(409, "Mark it as fitted first.");
      logEmail(ref, "site", "thank-you", sendThanks(before));
      await event(ref, who, "Asked for the thank-you email to be sent", now).run();
      return { ok: true, booking: before, message: "Thank-you email on its way." };
    }

    case "note": {
      const text = String(a.text ?? "").trim().slice(0, 2000);
      if (!text) return fail(400, "Write the note first.");
      await db.batch([touch(ref, now), event(ref, who, text, now, "note")]);
      return { ok: true, booking: before, message: "Note added to the history." };
    }

    case "assign": {
      const id = a.staffId === null || a.staffId === undefined || String(a.staffId) === "" ? null : Number(a.staffId);
      if ((before.assigned_to ?? null) === id) return { ok: true, booking: before, message: "No change." };
      let name = "nobody";
      if (id !== null) {
        const person = await db
          .prepare(`SELECT name FROM staff WHERE id = ?1 AND active`)
          .bind(id)
          .first<{ name: string }>();
        if (!person) return fail(400, "There's nobody active with that name.");
        name = person.name;
      }
      await db.batch([
        db.prepare(`UPDATE bookings SET assigned_to = ?2, updated_at = ?3 WHERE ref = ?1`).bind(ref, id, iso),
        event(ref, who, id === null ? "No longer given to anyone" : `Given to ${name}`, now),
      ]);
      return { ok: true, booking: (await getBooking(ref))!, message: id === null ? "Saved." : `Given to ${name}.` };
    }

    case "edit": {
      const next = {
        name: String(a.name ?? "").trim().slice(0, 120),
        phone: String(a.phone ?? "").trim().slice(0, 40),
        email: String(a.email ?? "").trim().slice(0, 160),
        address: String(a.address ?? "").trim().slice(0, 300),
        postcode: String(a.postcode ?? "").trim().toUpperCase().slice(0, 12),
        notes: String(a.notes ?? "").trim().slice(0, 1000),
      };
      if (!next.name) return fail(400, "They need a name.");
      if (next.phone.replace(/\D/g, "").length < 10) return fail(400, "That phone number looks too short.");
      if (next.email && !EMAIL.test(next.email)) return fail(400, "That doesn't look like an email address.");
      if (!next.address || !next.postcode) return fail(400, "The address and postcode are both needed.");
      const changed = (Object.keys(next) as Array<keyof typeof next>).filter(
        (k) => (next[k] || "") !== String((k === "notes" ? before.notes : before[k]) ?? ""),
      );
      if (!changed.length) return { ok: true, booking: before, message: "No change." };
      const NAMES: Record<string, string> = { name: "name", phone: "phone", email: "email", address: "address", postcode: "postcode", notes: "their note" };
      await db.batch([
        db
          .prepare(
            `UPDATE bookings SET name = ?2, phone = ?3, email = ?4, address = ?5, postcode = ?6, notes = ?7, updated_at = ?8 WHERE ref = ?1`,
          )
          .bind(ref, next.name, next.phone, next.email, next.address, next.postcode, next.notes || null, iso),
        event(ref, who, `Changed the ${listOf(changed.map((k) => NAMES[k]!))}`, now),
      ]);
      return { ok: true, booking: (await getBooking(ref))!, message: "Details saved." };
    }

    default:
      return fail(400, "Unknown action.");
  }
}

// ------------------------------------------------------------------
// Reading the diary
// ------------------------------------------------------------------

export type View = "day" | "week" | "upcoming" | "past";

export interface Filter {
  view: View;
  /** The day shown, or the first day of the week. */
  date: string;
  /** Free text: name, phone, email, postcode, address or reference. */
  q: string;
  /** A status, "open" (anything not cancelled or fitted), or "" for all but cancelled. */
  status: string;
  /** Who is going: a staff id, "none" for nobody yet, or "" for everyone. */
  who: string;
}

export interface DiaryRow {
  ref: string;
  name: string;
  phone: string;
  email: string;
  address: string;
  postcode: string;
  estimate_code: string | null;
  referred_by: string | null;
  date: string;
  slot: string;
  notes: string | null;
  staff_notes: string | null;
  status: Status;
  created_at: string;
  updated_at: string | null;
  reminded_at: string | null;
  source: string | null;
  created_by: string | null;
  assigned_to: number | null;
  assigned_name: string | null;
  quote_status: string | null;
  code: string | null;
  redemptions: number | null;
  reward_earned: number | null;
  est_input: unknown;
  est_result: unknown;
}

const addDays = (iso: string, n: number) => {
  const t = new Date(`${iso}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
};

export const LIMIT = 300;

/** The SQL that keeps somebody to the bookings they may see. */
function scope(staff: Staff | undefined, p: (v: unknown) => string): string | null {
  if (!staff || seesAll(staff)) return null;
  return `b.assigned_to = ${p(staff.id)}`;
}

const ROW_SQL = `SELECT b.*, r.code, r.redemptions, e.input AS est_input, e.result AS est_result,
              s.name AS assigned_name,
              (SELECT reward_earned FROM referral_codes WHERE code = b.referred_by) AS reward_earned,
              (SELECT status FROM quotes WHERE ref = b.ref ORDER BY id DESC LIMIT 1) AS quote_status
         FROM bookings b
         LEFT JOIN referral_codes r ON r.owner_ref = b.ref
         LEFT JOIN estimates e ON e.code = b.estimate_code
         LEFT JOIN staff s ON s.id = b.assigned_to`;

/** The bookings a filter picks out, in diary order, limited to what this person may see. */
export async function listBookings(f: Filter, today: string, staff?: Staff): Promise<DiaryRow[]> {
  const where: string[] = [];
  const params: unknown[] = [];
  const p = (v: unknown) => {
    params.push(v);
    return `?${params.length}`;
  };

  const mine = scope(staff, p);
  if (mine) where.push(mine);

  const q = f.q.trim();
  if (q) {
    // A search looks across every date; the view does not narrow it.
    // % and _ are LIKE's wildcards, so a typed one is escaped.
    const like = p(`%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
    const digits = q.replace(/\D/g, "");
    const parts = [
      `b.ref ILIKE ${like}`,
      `b.name ILIKE ${like}`,
      `b.email ILIKE ${like}`,
      `b.address ILIKE ${like}`,
      `replace(b.postcode, ' ', '') ILIKE ${p(`%${q.replace(/\s/g, "")}%`)}`,
    ];
    // The phone number as digits only, so "0785 555" finds "07855 555 599".
    if (digits.length >= 4) parts.push(`regexp_replace(b.phone, '\\D', '', 'g') LIKE ${p(`%${digits}%`)}`);
    where.push(`(${parts.join(" OR ")})`);
  } else if (f.view === "day") {
    where.push(`b.date = ${p(f.date)}`);
  } else if (f.view === "week") {
    where.push(`b.date >= ${p(f.date)} AND b.date <= ${p(addDays(f.date, 6))}`);
  } else if (f.view === "upcoming") {
    where.push(`b.date >= ${p(today)}`);
  } else {
    where.push(`b.date < ${p(today)}`);
  }

  if (f.status === "open") where.push(`b.status IN ('new','called','measured')`);
  else if ((STATUSES as readonly string[]).includes(f.status)) where.push(`b.status = ${p(f.status)}`);
  else if (!q) where.push(`b.status <> 'cancelled'`);

  if (f.who === "none") where.push(`b.assigned_to IS NULL`);
  else if (/^\d+$/.test(f.who)) where.push(`b.assigned_to = ${p(Number(f.who))}`);

  const order = f.view === "past" && !q ? "b.date DESC, b.slot DESC" : "b.date ASC, b.slot ASC, b.created_at ASC";

  const { results } = await db
    .prepare(`${ROW_SQL} WHERE ${where.join(" AND ")} ORDER BY ${order} LIMIT ${LIMIT}`)
    .bind(...params)
    .all<DiaryRow>();
  return results;
}

/** One booking with everything the booking page shows, or null. */
export async function getDiaryRow(ref: string): Promise<DiaryRow | null> {
  return db.prepare(`${ROW_SQL} WHERE b.ref = ?1`).bind(ref).first<DiaryRow>();
}

/** The numbers across the top of the Bookings tab, for what this person may see. */
export async function diaryCounts(today: string, staff: Staff) {
  const params: unknown[] = [today, addDays(today, 1)];
  const p = (v: unknown) => {
    params.push(v);
    return `?${params.length}`;
  };
  const mine = scope(staff, p);
  const row = await db
    .prepare(
      `SELECT
         count(*) FILTER (WHERE b.date = ?1)::int AS today,
         count(*) FILTER (WHERE b.date = ?2)::int AS tomorrow,
         count(*) FILTER (WHERE b.status = 'new')::int AS unrung,
         count(*) FILTER (WHERE b.assigned_to IS NULL)::int AS unassigned,
         count(*)::int AS ahead
         FROM bookings b
        WHERE b.date >= ?1 AND b.status <> 'cancelled'${mine ? ` AND ${mine}` : ""}`,
    )
    .bind(...params)
    .first<Record<string, number>>();
  return {
    today: Number(row?.today ?? 0),
    tomorrow: Number(row?.tomorrow ?? 0),
    unrung: Number(row?.unrung ?? 0),
    unassigned: Number(row?.unassigned ?? 0),
    ahead: Number(row?.ahead ?? 0),
  };
}

/** Everybody a booking can be given to. */
export async function activeStaff(): Promise<Array<{ id: number; name: string; role: string }>> {
  const { results } = await db
    .prepare(`SELECT id, name, role FROM staff WHERE active ORDER BY (role = 'owner') DESC, name`)
    .all<{ id: number; name: string; role: string }>();
  return results;
}

// ------------------------------------------------------------------
// A day's windows, for moving a booking or typing one in
// ------------------------------------------------------------------

export interface WindowState {
  key: SlotKey;
  title: string;
  when: string;
  taken: number;
  capacity: number;
  /** Why the shop doesn't offer it that day, or null. */
  closed: string | null;
}

/** How full each window is on a day, leaving one booking out (the one being moved). */
export async function dayWindows(date: string, except = ""): Promise<WindowState[]> {
  const [{ capacity }, rules] = await Promise.all([getSettings(), getDiaryRules()]);
  const { results } = await db
    .prepare(
      `SELECT slot, count(*)::int AS n FROM bookings
        WHERE date = ?1 AND status <> 'cancelled' AND ref <> ?2 GROUP BY slot`,
    )
    .bind(date, except)
    .all<{ slot: SlotKey; n: number }>();
  return SLOTS.map((s) => ({
    ...s,
    taken: Number(results.find((r) => r.slot === s.key)?.n ?? 0),
    capacity: capacity[s.key],
    closed: windowClosed(date, s.key, rules),
  }));
}

// ------------------------------------------------------------------
// A booking typed in by staff: rung in, or made at the counter
// ------------------------------------------------------------------

export interface NewBooking {
  name: string;
  phone: string;
  email: string;
  address: string;
  postcode: string;
  date: string;
  slot: string;
  notes: string;
  source: string;
  assignTo: number | string | null;
  notify: boolean;
  overbook: boolean;
}

export type Created =
  | { ok: true; ref: string; message: string }
  | { ok: false; status: number; error: string; field?: string };

const SOURCE_WORDS: Record<string, string> = { phone: "by phone", shop: "in the shop", staff: "by staff" };

/**
 * Puts a booking in the diary the way the website does, under the
 * same lock, with its own referral code, and says who typed it. The
 * email is optional, because people ring. An owner may overbook or
 * book a day the shop doesn't usually measure; staff may not.
 */
export async function createBooking(raw: Partial<NewBooking>, staff: Staff, now = new Date()): Promise<Created> {
  const s = (v: unknown, max: number) => String(v ?? "").trim().slice(0, max);
  const b = {
    name: s(raw.name, 120),
    phone: s(raw.phone, 40),
    email: s(raw.email, 160),
    address: s(raw.address, 300),
    postcode: s(raw.postcode, 12).toUpperCase(),
    date: s(raw.date, 10),
    slot: s(raw.slot, 3),
    notes: s(raw.notes, 1000),
    source: ["phone", "shop", "staff"].includes(String(raw.source)) ? String(raw.source) : "phone",
  };
  const bad = (error: string, field?: string): Created => ({ ok: false, status: 400, error, field });
  if (!b.name) return bad("Their name, please.", "name");
  if (b.phone.replace(/\D/g, "").length < 10) return bad("A phone number to ring them on.", "phone");
  if (b.email && !EMAIL.test(b.email)) return bad("That doesn't look like an email address.", "email");
  if (!b.address) return bad("The address to measure.", "address");
  if (!b.postcode) return bad("The postcode.", "postcode");
  if (!parseISO(b.date)) return bad("Pick a date.", "date");
  if (b.date < todayISO(now)) return bad("That date has already gone.", "date");
  if (!SLOTS.some((x) => x.key === b.slot)) return bad("Pick a window.", "slot");

  const owner = isOwner(staff);
  const overbook = owner && Boolean(raw.overbook);
  const closed = windowClosed(b.date, b.slot as SlotKey, await getDiaryRules());
  if (closed && !overbook) {
    return bad(owner ? `${closed}. Tick "Put it in anyway" to book it regardless.` : `${closed}. Pick another window.`, "slot");
  }

  // Somebody who only sees their own jobs gets this one, or they could
  // never open the booking they have just made.
  let assignTo = raw.assignTo === null || raw.assignTo === undefined || String(raw.assignTo) === "" ? null : Number(raw.assignTo);
  if (!seesAll(staff)) assignTo = staff.id;
  if (assignTo !== null) {
    const ok = await db.prepare(`SELECT 1 FROM staff WHERE id = ?1 AND active`).bind(assignTo).first();
    if (!ok) assignTo = null;
  }

  const capacity = await capacityFor(b.slot);
  const iso = now.toISOString();
  const what = `Booked ${SOURCE_WORDS[b.source]}${overbook ? " (put in regardless of the diary)" : ""}`;

  for (let attempt = 0; attempt < 5; attempt++) {
    const ref = mintBookingRef(now);
    const referralCode = mintReferralCode();
    let rows: Record<string, unknown>[][];
    try {
      rows = await db.batch([
        db.prepare(`SELECT pg_advisory_xact_lock(hashtext(?1))`).bind(`booking:${slotKey(b.date, b.slot)}`),
        db
          .prepare(
            `INSERT INTO bookings
               (ref, name, phone, email, address, postcode, date, slot, notes, created_at, status,
                source, created_by, assigned_to, updated_at)
             SELECT ?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,'new',?11,?12,?13,?10
              WHERE ?14::boolean OR (SELECT count(*) FROM bookings
                      WHERE date = ?7 AND slot = ?8 AND status <> 'cancelled') < ?15
             RETURNING ref`,
          )
          .bind(
            ref, b.name, b.phone, b.email, b.address, b.postcode, b.date, b.slot, b.notes || null, iso,
            b.source, staff.name, assignTo, overbook, capacity,
          ),
        // Written only if the booking above was.
        db
          .prepare(
            `INSERT INTO referral_codes (code, owner_ref, redemptions, created_at)
             SELECT ?1, ref, 0, ?3 FROM bookings WHERE ref = ?2`,
          )
          .bind(referralCode, ref, iso),
        db
          .prepare(
            `INSERT INTO booking_events (ref, at, actor, what)
             SELECT ?1, ?2, ?3, ?4 FROM bookings WHERE ref = ?1`,
          )
          .bind(ref, iso, staff.name, what),
      ]);
    } catch (err) {
      // A clash on the reference: mint another. Anything else, give up.
      if (attempt === 4) throw err;
      continue;
    }
    if (!rows[1]?.length) {
      return {
        ok: false,
        status: 409,
        error: owner
          ? `${longDate(b.date)}, ${slotLabel(b.slot)} is full. Tick "Put it in anyway" to overbook it.`
          : `${longDate(b.date)}, ${slotLabel(b.slot)} is full. Pick another window.`,
        field: "slot",
      };
    }

    const notify = Boolean(raw.notify) && Boolean(b.email);
    if (notify) logEmail(ref, "site", "booking confirmation", sendConfirmation({ ...b, ref, referralCode }));
    return { ok: true, ref, message: notify ? "Booked. Their confirmation is on its way." : "Booked." };
  }
  return { ok: false, status: 500, error: "That didn't save. Try again." };
}

export interface EventRow {
  ref: string;
  at: string;
  actor: string;
  what: string;
  /** "note" for a note somebody typed; null for what the diary wrote. */
  kind: string | null;
}

/** The history of each booking shown, oldest first. */
export async function eventsFor(refs: string[]): Promise<Map<string, EventRow[]>> {
  const out = new Map<string, EventRow[]>();
  if (!refs.length) return out;
  const { results } = await db
    .prepare(
      `SELECT ref, at, actor, what, kind FROM booking_events
        WHERE ref = ANY(string_to_array(?1::text, ','))
        ORDER BY id`,
    )
    // References never contain a comma. (A JSON string here would be
    // encoded a second time by the driver.)
    .bind(refs.join(","))
    .all<EventRow>();
  for (const e of results) {
    const list = out.get(e.ref) ?? [];
    list.push(e);
    out.set(e.ref, list);
  }
  return out;
}

/** How many places are taken in each window on one day. */
export async function takenOn(date: string): Promise<Record<SlotKey, number>> {
  const { results } = await db
    .prepare(
      `SELECT slot, count(*)::int AS n FROM bookings
        WHERE date = ?1 AND status <> 'cancelled' GROUP BY slot`,
    )
    .bind(date)
    .all<{ slot: SlotKey; n: number }>();
  const taken: Record<SlotKey, number> = { am: 0, pm: 0, eve: 0 };
  for (const r of results) taken[r.slot] = Number(r.n);
  return taken;
}

/** Reads a filter out of the diary's query string, with safe defaults. */
export function readFilter(url: URL, today: string): Filter {
  const v = url.searchParams.get("view");
  const view: View = v === "week" || v === "upcoming" || v === "past" ? v : "day";
  const d = url.searchParams.get("date") ?? "";
  return {
    view,
    date: parseISO(d) ? d : today,
    q: (url.searchParams.get("q") ?? "").slice(0, 80),
    status: (url.searchParams.get("status") ?? "").slice(0, 20),
    who: (url.searchParams.get("who") ?? "").slice(0, 10),
  };
}

export { addDays };
