/**
 * Dates, in the shop's timezone.
 *
 * The site is served from edge machines running on UTC. The shop is
 * in Birmingham, which is an hour ahead for half the year , so
 * "today" is worked out in Europe/London, not wherever the request
 * happened to land. Getting this wrong offers someone a slot in the
 * past at half eleven at night in July.
 */

export const TZ = "Europe/London";

/** How far ahead the diary is open, unless the shop has said otherwise. */
export const HORIZON_DAYS = 60;

export type SlotKey = "am" | "pm" | "eve";

export const SLOTS: ReadonlyArray<{ key: SlotKey; title: string; when: string }> = [
  { key: "am", title: "Morning", when: "10am – 1pm" },
  { key: "pm", title: "Afternoon", when: "1pm – 4pm" },
  { key: "eve", title: "Late", when: "4pm – 6pm" },
];

/** Start and end of each window, London time, "HH:MM". */
export const SLOT_TIMES: Record<SlotKey, readonly [string, string]> = {
  am: ["10:00", "13:00"],
  pm: ["13:00", "16:00"],
  eve: ["16:00", "18:00"],
};

const ymdFmt = new Intl.DateTimeFormat("en-CA", {
  timeZone: TZ,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** "2026-09-08" for a moment in time, in the shop's timezone. */
export function todayISO(now: Date = new Date()): string {
  return ymdFmt.format(now);
}

/** Parse "2026-09-08" into its parts without touching local time. */
export function parseISO(iso: string): { y: number; m: number; d: number } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso.trim());
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  // Round-trip through UTC to reject 31 February and friends.
  const probe = new Date(Date.UTC(y, mo - 1, d));
  if (probe.getUTCFullYear() !== y || probe.getUTCMonth() !== mo - 1 || probe.getUTCDate() !== d) {
    return null;
  }
  return { y, m: mo, d };
}

export const toISO = (y: number, m: number, d: number) =>
  `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;

/** Day of week, 0 = Sunday, for a plain date string. */
export function dayOfWeek(iso: string): number {
  const p = parseISO(iso);
  if (!p) return -1;
  return new Date(Date.UTC(p.y, p.m - 1, p.d)).getUTCDay();
}

export const addDaysISO = (iso: string, days: number): string => {
  const p = parseISO(iso)!;
  const t = new Date(Date.UTC(p.y, p.m - 1, p.d) + days * 86400000);
  return toISO(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
};

// ------------------------------------------------------------------
// The shop's week and its holidays
//
// The owner sets these on the diary's Opening hours page; they live in
// the settings and closures tables. The browser is handed the same
// rules the server uses (data-rules on the calendar), so the two can't
// disagree about which windows exist.
// ------------------------------------------------------------------

/** One day of the week: whether the shop opens, its hours, and which measure windows it offers. */
export interface DayHours {
  open: boolean;
  /** "10:00" */
  opens: string;
  /** "18:00" */
  closes: string;
  slots: SlotKey[];
}

/** A holiday: closed all day, or open shorter hours (opens and closes set). Dates inclusive. */
export interface Closure {
  id?: number;
  label: string;
  from: string;
  to: string;
  opens: string | null;
  closes: string | null;
  /** How many days before it starts the site shows the notice. */
  noticeDays: number;
  /** An extra line for the notice, if the shop wants one. */
  message?: string | null;
}

export interface DiaryRules {
  /** Seven days, Sunday first, as getUTCDay() counts. */
  week: DayHours[];
  closures: Closure[];
  /** How many days ahead a customer can book. */
  horizonDays: number;
}

const WEEKDAY: DayHours = { open: true, opens: "10:00", closes: "18:00", slots: ["am", "pm", "eve"] };

/** Mon to Sat 10 till 6 with all three windows; Sunday 10 till 4, so no Late window. */
export const DEFAULT_WEEK: DayHours[] = [
  { open: true, opens: "10:00", closes: "16:00", slots: ["am", "pm"] },
  WEEKDAY,
  WEEKDAY,
  WEEKDAY,
  WEEKDAY,
  WEEKDAY,
  WEEKDAY,
];

export const DEFAULT_RULES: DiaryRules = { week: DEFAULT_WEEK, closures: [], horizonDays: HORIZON_DAYS };

export const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;

/** The holiday covering a date, if any. */
export function closureOn(iso: string, closures: readonly Closure[]): Closure | null {
  return closures.find((c) => iso >= c.from && iso <= c.to) ?? null;
}

/** Does a window fit inside these hours? */
export const slotFits = (slot: SlotKey, opens: string, closes: string) =>
  SLOT_TIMES[slot][0] >= opens && SLOT_TIMES[slot][1] <= closes;

/** Why a window is not on offer that day, or null when it is. Ignores how full it is. */
export function windowClosed(iso: string, slot: SlotKey, rules: DiaryRules = DEFAULT_RULES): string | null {
  const dow = dayOfWeek(iso);
  const day = rules.week[dow] ?? DEFAULT_WEEK[dow]!;
  const holiday = closureOn(iso, rules.closures);
  if (holiday) {
    if (!holiday.opens || !holiday.closes) return `Closed for ${holiday.label}`;
    if (!slotFits(slot, holiday.opens, holiday.closes) || !day.slots.includes(slot)) {
      return `Shorter hours for ${holiday.label}`;
    }
    return null;
  }
  if (!day.open) return `Closed on ${DAY_NAMES[dow]}s`;
  if (!day.slots.includes(slot)) return `Not on ${DAY_NAMES[dow]}s`;
  return null;
}

/** Is this date one we can actually send a fitter out on? */
export function isBookableDate(iso: string, now: Date = new Date(), rules: DiaryRules = DEFAULT_RULES): boolean {
  if (!parseISO(iso)) return false;
  const today = todayISO(now);
  return iso >= today && iso <= addDaysISO(today, rules.horizonDays);
}

// How many measures each window takes lives in the settings table
// (capacity_am, capacity_pm, capacity_eve), read on the server. The
// browser is only ever told which windows are already full.

/** "2026-09-08|am" , how a full window is named, on both sides of the wire. */
export const slotKey = (iso: string, slot: string) => `${iso}|${slot}`;

/** The windows that are already full, as slotKey()s. */
export type FullSlots = ReadonlySet<string>;

const NONE: FullSlots = new Set();

/**
 * The three windows on a day. A window the shop does not offer that
 * day (Sunday's Late window, a holiday) is closed, and one that is
 * already full (see lib/server/availability.ts) is not offered either.
 * Never offer a slot that cannot happen.
 */
export function slotsFor(
  iso: string,
  full: FullSlots = NONE,
  rules: DiaryRules = DEFAULT_RULES,
): ReadonlyArray<{ key: SlotKey; title: string; when: string; available: boolean; full: boolean; closed: string | null }> {
  return SLOTS.map((s) => {
    const closed = windowClosed(iso, s.key, rules);
    const booked = !closed && full.has(slotKey(iso, s.key));
    return { ...s, available: !closed && !booked, full: booked, closed };
  });
}

/** Every window that day is either closed or full, and at least one is full. */
export const isDayFull = (iso: string, full: FullSlots = NONE, rules: DiaryRules = DEFAULT_RULES): boolean => {
  const slots = slotsFor(iso, full, rules);
  return slots.some((s) => s.full) && slots.every((s) => !s.available);
};

/** The shop offers no window at all that day: closed, or a holiday. */
export const isDayClosed = (iso: string, rules: DiaryRules = DEFAULT_RULES): boolean =>
  SLOTS.every((s) => windowClosed(iso, s.key, rules) !== null);

/** "4pm", "10am", "12:30pm" */
export function timeLabel(hhmm: string): string {
  const [h, m] = hhmm.split(":").map(Number) as [number, number];
  const suffix = h >= 12 ? "pm" : "am";
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return m ? `${h12}:${String(m).padStart(2, "0")}${suffix}` : `${h12}${suffix}`;
}

/** The line under the time windows, once a day is chosen. */
export function slotHint(iso: string, full: FullSlots = NONE, rules: DiaryRules = DEFAULT_RULES): string {
  const slots = slotsFor(iso, full, rules);
  const holiday = closureOn(iso, rules.closures);
  if (holiday) {
    return holiday.opens && holiday.closes
      ? `${shortDate(iso)} , ${holiday.label}, so we're only open ${timeLabel(holiday.opens)} to ${timeLabel(holiday.closes)}.`
      : `${shortDate(iso)} , we're closed for ${holiday.label}.`;
  }
  if (slots.some((s) => s.full)) return `${shortDate(iso)} , some windows are already booked.`;
  const day = rules.week[dayOfWeek(iso)]!;
  if (slots.some((s) => s.closed)) {
    const firstMissing = SLOTS.find((s) => !day.slots.includes(s.key))!;
    return day.closes <= SLOT_TIMES[firstMissing.key][0]
      ? `${shortDate(iso)} , ${DAY_NAMES[dayOfWeek(iso)]}, so we finish at ${timeLabel(day.closes)}.`
      : `${shortDate(iso)} , no ${firstMissing.title.toLowerCase()} measures on a ${DAY_NAMES[dayOfWeek(iso)]}.`;
  }
  return `${shortDate(iso)} , pick a window that suits you.`;
}

export function isBookableSlot(
  iso: string,
  slot: string,
  now: Date = new Date(),
  rules: DiaryRules = DEFAULT_RULES,
): boolean {
  if (!isBookableDate(iso, now, rules)) return false;
  const found = slotsFor(iso, NONE, rules).find((s) => s.key === slot);
  return !!found?.available;
}

const MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

export const monthName = (m: number) => MONTHS[m - 1]!;

/** The grid for one month: leading blanks, then every day with its state. */
export function monthGrid(
  year: number,
  month: number,
  now: Date = new Date(),
  full: FullSlots = NONE,
  rules: DiaryRules = DEFAULT_RULES,
) {
  const first = new Date(Date.UTC(year, month - 1, 1));
  // Monday-first, the way a British calendar reads.
  const lead = (first.getUTCDay() + 6) % 7;
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();

  const days = [];
  for (let d = 1; d <= daysInMonth; d++) {
    const iso = toISO(year, month, d);
    const open = isBookableDate(iso, now, rules);
    const closed = open && isDayClosed(iso, rules);
    const dayFull = open && !closed && isDayFull(iso, full, rules);
    const holiday = open ? closureOn(iso, rules.closures) : null;
    days.push({
      day: d,
      iso,
      bookable: open && !closed && !dayFull,
      full: dayFull,
      closed: closed ? (holiday ? `closed for ${holiday.label}` : "closed") : null,
    });
  }
  return { lead, days };
}

/** "Tuesday 8 September 2026" */
export function longDate(iso: string): string {
  const p = parseISO(iso);
  if (!p) return iso;
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "UTC",
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
  }).format(new Date(Date.UTC(p.y, p.m - 1, p.d)));
}

/** "Tuesday 8 September" , no year, for the picker hint. */
export function shortDate(iso: string): string {
  const p = parseISO(iso);
  if (!p) return iso;
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "UTC",
    weekday: "long",
    day: "numeric",
    month: "long",
  }).format(new Date(Date.UTC(p.y, p.m - 1, p.d)));
}

export const slotLabel = (key: string): string => {
  const s = SLOTS.find((x) => x.key === key);
  return s ? `${s.title} (${s.when})` : key;
};
