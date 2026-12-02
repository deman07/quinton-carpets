/**
 * The shop's opening hours and holidays, in words.
 *
 * The rules themselves (which day opens, which measure windows it
 * offers) are in lib/dates.ts, because the booking calendar needs them
 * in the browser. This file turns them into what people read: the
 * footer's short line, the visit page's table, the holiday notice
 * across the top of the site, and the UK bank holidays the owner can
 * add with one click. Pure: no database, no clock unless one is given.
 */

import {
  DAY_NAMES,
  DEFAULT_WEEK,
  SLOTS,
  addDaysISO,
  dayOfWeek,
  parseISO,
  timeLabel,
  toISO,
  type Closure,
  type DayHours,
  type SlotKey,
} from "./dates.ts";

const SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

/** Monday first, the way the shop reads its week. Values are getUTCDay() numbers. */
export const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0] as const;

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
export const isTime = (v: unknown): v is string => typeof v === "string" && HHMM.test(v);

/**
 * A week read back from the database, checked. Anything missing or
 * malformed falls back to the built-in hours for that day, so a bad
 * row can never close the shop by accident.
 */
export function normaliseWeek(raw: unknown): DayHours[] {
  const list = Array.isArray(raw) ? raw : [];
  return DEFAULT_WEEK.map((fallback, i) => {
    const d = list[i] as Partial<DayHours> | undefined;
    if (!d || typeof d !== "object") return fallback;
    const opens = isTime(d.opens) ? d.opens : fallback.opens;
    const closes = isTime(d.closes) && d.closes > opens ? d.closes : fallback.closes;
    const slots = Array.isArray(d.slots)
      ? SLOTS.map((s) => s.key).filter((k) => (d.slots as unknown[]).includes(k))
      : fallback.slots;
    const open = typeof d.open === "boolean" ? d.open : fallback.open;
    return { open, opens, closes, slots: open ? slots : [] };
  });
}

const sameHours = (a: DayHours, b: DayHours) =>
  a.open === b.open && (!a.open || (a.opens === b.opens && a.closes === b.closes));

/** Runs of days with the same hours, Monday first: [[1,2,3,4,5,6],[0]]. */
function runs(week: DayHours[]): number[][] {
  const out: number[][] = [];
  for (const d of WEEK_ORDER) {
    const last = out[out.length - 1];
    if (last && sameHours(week[last[last.length - 1]!]!, week[d]!)) last.push(d);
    else out.push([d]);
  }
  return out;
}

const span = (days: number[], names: readonly string[], joiner: string) =>
  days.length === 1 ? names[days[0]!]! : `${names[days[0]!]}${joiner}${names[days[days.length - 1]!]}`;

/** "10" for 10:00, "5:30" for 17:30: the footer's tight style. */
const tight = (hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number) as [number, number];
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return m ? `${h12}:${String(m).padStart(2, "0")}` : String(h12);
};

/** "Mon–Sat 10–6 · Sun 10–4", for the footer and the ticker. */
export function hoursLine(week: DayHours[]): string {
  return runs(week)
    .map((r) => {
      const d = week[r[0]!]!;
      return `${span(r, SHORT, "–")} ${d.open ? `${tight(d.opens)}–${tight(d.closes)}` : "closed"}`;
    })
    .join(" · ");
}

/** "Mon – Sat 10am – 6pm · Sunday 10am – 4pm", for the emails. */
export function hoursLong(week: DayHours[]): string {
  return runs(week)
    .map((r) => {
      const d = week[r[0]!]!;
      const label = r.length === 1 ? DAY_NAMES[r[0]!] : span(r, SHORT, " – ");
      return `${label} ${d.open ? `${timeLabel(d.opens)} – ${timeLabel(d.closes)}` : "closed"}`;
    })
    .join(" · ");
}

/** Rows for a table: [["Mon – Sat", "10:00 – 18:00"], ["Sunday", "10:00 – 16:00"]]. */
export function hoursRows(week: DayHours[]): Array<[string, string]> {
  return runs(week).map((r) => {
    const d = week[r[0]!]!;
    const label = r.length === 1 ? DAY_NAMES[r[0]!]! : span(r, SHORT, " – ");
    return [label, d.open ? `${d.opens} – ${d.closes}` : "Closed"];
  });
}

/** "Monday to Saturday 10am till 6pm and Sunday 10am till 4pm" */
export function hoursSentence(week: DayHours[]): string {
  const open = runs(week).filter((r) => week[r[0]!]!.open);
  if (!open.length) return "closed at the moment";
  const parts = open.map((r) => {
    const d = week[r[0]!]!;
    return `${span(r, DAY_NAMES, " to ")} ${timeLabel(d.opens)} till ${timeLabel(d.closes)}`;
  });
  return parts.length === 1 ? parts[0]! : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}

/** "We measure Monday to Saturday, and Sundays until 4pm." */
export function measureSentence(week: DayHours[]): string {
  const full = (d: DayHours) => d.open && SLOTS.every((s) => d.slots.includes(s.key));
  const some = (d: DayHours) => d.open && d.slots.length > 0;
  const fullRuns = runs(week.map((d) => ({ ...d, opens: "", closes: "", open: full(d) }))).filter(
    (r) => full(week[r[0]!]!),
  );
  const partial = WEEK_ORDER.filter((d) => some(week[d]!) && !full(week[d]!));
  const bits = fullRuns.map((r) => span(r, DAY_NAMES, " to "));
  for (const d of partial) {
    const day = week[d]!;
    const last = SLOTS.filter((s) => day.slots.includes(s.key)).pop()!;
    const ends = { am: "1pm", pm: "4pm", eve: "6pm" }[last.key as SlotKey];
    bits.push(`${DAY_NAMES[d]}s until ${ends}`);
  }
  if (!bits.length) return "We're not booking measures at the moment.";
  const list = bits.length === 1 ? bits[0] : `${bits.slice(0, -1).join(", ")}, and ${bits[bits.length - 1]}`;
  return `We measure ${list}.`;
}

/** As it goes into the LocalBusiness structured data. */
export function openingHoursSpec(week: DayHours[]) {
  const SCHEMA = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"];
  return runs(week)
    .filter((r) => week[r[0]!]!.open)
    .map((r) => ({
      "@type": "OpeningHoursSpecification",
      dayOfWeek: r.map((d) => SCHEMA[d]),
      opens: week[r[0]!]!.opens,
      closes: week[r[0]!]!.closes,
    }));
}

// ------------------------------------------------------------------
// Holidays
// ------------------------------------------------------------------

const dayMonth = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "long", day: "numeric", month: "long" });
const at = (iso: string) => {
  const p = parseISO(iso)!;
  return new Date(Date.UTC(p.y, p.m - 1, p.d));
};
/** "Thursday 25 December" */
export const dayLabel = (iso: string) => dayMonth.format(at(iso)).replace(",", "");

/** "Thursday 25 December", "Thursday 25 and Friday 26 December", "Wednesday 24 December to Thursday 1 January" */
export function closureDates(c: Pick<Closure, "from" | "to">): string {
  if (c.from === c.to) return dayLabel(c.from);
  if (addDaysISO(c.from, 1) === c.to && c.from.slice(0, 7) === c.to.slice(0, 7)) {
    const [a, b] = [dayLabel(c.from), dayLabel(c.to)];
    // "Thursday 25 December" + "Friday 26 December" → "Thursday 25 and Friday 26 December"
    return `${a.replace(/ \S+$/, "")} and ${b}`;
  }
  return `${dayLabel(c.from)} to ${dayLabel(c.to)}`;
}

/** The notice across the top of the site: "Christmas: we're closed Thursday 25 and Friday 26 December." */
export function closureNotice(c: Closure): string {
  const when = closureDates(c);
  const what =
    c.opens && c.closes
      ? `we're open ${timeLabel(c.opens)} to ${timeLabel(c.closes)} on ${when}`
      : `we're closed ${when}`;
  const back = c.opens ? "" : ` Back as normal on ${dayLabel(addDaysISO(c.to, 1))}.`;
  return `${c.label}: ${what}.${back}${c.message ? ` ${c.message}` : ""}`;
}

/** The holidays whose notice is up today: from noticeDays before they start until they end. */
export const activeNotices = (closures: readonly Closure[], today: string) =>
  closures.filter((c) => today <= c.to && today >= addDaysISO(c.from, -Math.max(0, c.noticeDays)));

/** Holidays still to come or under way, soonest first. */
export const upcomingClosures = (closures: readonly Closure[], today: string) =>
  closures.filter((c) => c.to >= today).sort((a, b) => a.from.localeCompare(b.from));

// ------------------------------------------------------------------
// UK bank holidays (England and Wales), for the one-click list
// ------------------------------------------------------------------

/** Easter Sunday, by the anonymous Gregorian algorithm. */
export function easterSunday(year: number): string {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return toISO(year, month, day);
}

/** The first `weekday` (0 = Sunday) of a month, or the last one when `last` is set. */
function nthWeekday(year: number, month: number, weekday: number, last = false): string {
  if (last) {
    const end = new Date(Date.UTC(year, month, 0)).getUTCDate();
    for (let d = end; ; d--) if (dayOfWeek(toISO(year, month, d)) === weekday) return toISO(year, month, d);
  }
  for (let d = 1; ; d++) if (dayOfWeek(toISO(year, month, d)) === weekday) return toISO(year, month, d);
}

/**
 * The standard England and Wales bank holidays for a year. A one-off
 * extra (a coronation, say) is not here; the owner can add those by hand.
 */
export function ukBankHolidays(year: number): Array<{ label: string; date: string }> {
  const easter = easterSunday(year);
  const sub = " (substitute day)";

  // A holiday on a weekend is taken on the next weekday.
  const ny = toISO(year, 1, 1);
  const nyDow = dayOfWeek(ny);
  const newYear =
    nyDow === 6 || nyDow === 0
      ? { label: `New Year's Day${sub}`, date: addDaysISO(ny, nyDow === 6 ? 2 : 1) }
      : { label: "New Year's Day", date: ny };

  // Christmas and Boxing Day move together, so they never land on the same day.
  const xmas = toISO(year, 12, 25);
  const box = toISO(year, 12, 26);
  const christmas = (() => {
    switch (dayOfWeek(xmas)) {
      case 5: // Friday: Boxing Day is a Saturday, taken on Monday
        return [{ label: "Christmas Day", date: xmas }, { label: `Boxing Day${sub}`, date: toISO(year, 12, 28) }];
      case 6: // Saturday: both move to Monday and Tuesday
        return [
          { label: `Christmas Day${sub}`, date: toISO(year, 12, 27) },
          { label: `Boxing Day${sub}`, date: toISO(year, 12, 28) },
        ];
      case 0: // Sunday: Boxing Day stays on Monday, Christmas moves to Tuesday
        return [{ label: "Boxing Day", date: box }, { label: `Christmas Day${sub}`, date: toISO(year, 12, 27) }];
      default:
        return [{ label: "Christmas Day", date: xmas }, { label: "Boxing Day", date: box }];
    }
  })();

  return [
    newYear,
    { label: "Good Friday", date: addDaysISO(easter, -2) },
    { label: "Easter Monday", date: addDaysISO(easter, 1) },
    { label: "Early May bank holiday", date: nthWeekday(year, 5, 1) },
    { label: "Spring bank holiday", date: nthWeekday(year, 5, 1, true) },
    { label: "Summer bank holiday", date: nthWeekday(year, 8, 1, true) },
    ...christmas,
  ];
}

/** Bank holidays in the next `days` days from `today`, soonest first. */
export function upcomingBankHolidays(today: string, days = 400): Array<{ label: string; date: string }> {
  const year = Number(today.slice(0, 4));
  const end = addDaysISO(today, days);
  return [...ukBankHolidays(year), ...ukBankHolidays(year + 1)]
    .filter((h) => h.date >= today && h.date <= end)
    .sort((a, b) => a.date.localeCompare(b.date));
}
