import { describe, it, expect } from "vitest";
import {
  DEFAULT_RULES,
  DEFAULT_WEEK,
  isBookableDate,
  isBookableSlot,
  isDayClosed,
  monthGrid,
  slotHint,
  slotsFor,
  windowClosed,
  type Closure,
  type DiaryRules,
} from "../src/lib/dates.ts";
import {
  activeNotices,
  closureDates,
  closureNotice,
  easterSunday,
  hoursLine,
  hoursLong,
  hoursRows,
  hoursSentence,
  measureSentence,
  normaliseWeek,
  openingHoursSpec,
  ukBankHolidays,
} from "../src/lib/hours.ts";

const NOW = new Date("2026-12-02T09:00:00Z");
const christmas: Closure = { label: "Christmas", from: "2026-12-25", to: "2026-12-26", opens: null, closes: null, noticeDays: 14 };
const xmasEve: Closure = { label: "Christmas Eve", from: "2026-12-24", to: "2026-12-24", opens: "10:00", closes: "14:00", noticeDays: 14 };
const rules: DiaryRules = { ...DEFAULT_RULES, closures: [christmas, xmasEve] };

describe("the shop's hours, in words", () => {
  it("reads the built-in week the way the footer always did", () => {
    expect(hoursLine(DEFAULT_WEEK)).toBe("Mon–Sat 10–6 · Sun 10–4");
    expect(hoursLong(DEFAULT_WEEK)).toBe("Mon – Sat 10am – 6pm · Sunday 10am – 4pm");
    expect(hoursSentence(DEFAULT_WEEK)).toBe("Monday to Saturday 10am till 6pm and Sunday 10am till 4pm");
    expect(hoursRows(DEFAULT_WEEK)).toEqual([["Mon – Sat", "10:00 – 18:00"], ["Sunday", "10:00 – 16:00"]]);
    expect(measureSentence(DEFAULT_WEEK)).toBe("We measure Monday to Saturday, and Sundays until 4pm.");
  });

  it("says closed for a day the shop shuts", () => {
    const week = DEFAULT_WEEK.map((d, i) => (i === 3 ? { ...d, open: false, slots: [] } : d));
    expect(hoursLine(week)).toBe("Mon–Tue 10–6 · Wed closed · Thu–Sat 10–6 · Sun 10–4");
    expect(openingHoursSpec(week).map((s) => s.dayOfWeek)).toEqual([["Mo", "Tu"], ["Th", "Fr", "Sa"], ["Su"]]);
  });

  it("never lets a bad row close the shop by accident", () => {
    expect(normaliseWeek(null)).toEqual(DEFAULT_WEEK);
    expect(normaliseWeek("[]")).toEqual(DEFAULT_WEEK);
    const odd = normaliseWeek([{ open: true, opens: "25:00", closes: "09:00", slots: ["am", "midnight"] }]);
    expect(odd[0]).toEqual({ open: true, opens: "10:00", closes: "16:00", slots: ["am"] });
  });
});

describe("which windows a day offers", () => {
  it("closes a day the owner has shut, and a window they've unticked", () => {
    const week = DEFAULT_WEEK.map((d, i) => (i === 1 ? { ...d, open: false, slots: [] } : i === 2 ? { ...d, slots: ["am" as const] } : d));
    const r = { ...DEFAULT_RULES, week };
    expect(isDayClosed("2026-12-07", r)).toBe(true); // a Monday
    expect(windowClosed("2026-12-08", "pm", r)).toBe("Not on Tuesdays");
    expect(isBookableSlot("2026-12-08", "am", NOW, r)).toBe(true);
    expect(isBookableSlot("2026-12-08", "pm", NOW, r)).toBe(false);
  });

  it("offers nothing on a holiday, and says why", () => {
    expect(isDayClosed("2026-12-25", rules)).toBe(true);
    expect(slotsFor("2026-12-25", undefined, rules).every((s) => s.closed === "Closed for Christmas")).toBe(true);
    expect(slotHint("2026-12-26", undefined, rules)).toContain("closed for Christmas");
    const day = monthGrid(2026, 12, NOW, undefined, rules).days.find((d) => d.iso === "2026-12-25");
    expect(day).toMatchObject({ bookable: false, full: false, closed: "closed for Christmas" });
  });

  it("keeps the windows that fit inside shorter hours", () => {
    const slots = slotsFor("2026-12-24", undefined, rules);
    expect(slots.find((s) => s.key === "am")?.available).toBe(true);
    expect(slots.find((s) => s.key === "pm")?.closed).toBe("Shorter hours for Christmas Eve");
    expect(slotHint("2026-12-24", undefined, rules)).toContain("only open 10am to 2pm");
  });

  it("follows how far ahead the owner lets people book", () => {
    const r = { ...DEFAULT_RULES, horizonDays: 14 };
    expect(isBookableDate("2026-12-16", NOW, r)).toBe(true);
    expect(isBookableDate("2026-12-17", NOW, r)).toBe(false);
  });
});

describe("the holiday notice", () => {
  it("goes up a fortnight before and comes down after the last day", () => {
    expect(activeNotices([christmas], "2026-12-10")).toHaveLength(0);
    expect(activeNotices([christmas], "2026-12-11")).toHaveLength(1);
    expect(activeNotices([christmas], "2026-12-26")).toHaveLength(1);
    expect(activeNotices([christmas], "2026-12-27")).toHaveLength(0);
  });

  it("reads like the shop wrote it", () => {
    expect(closureDates(christmas)).toBe("Friday 25 and Saturday 26 December");
    expect(closureNotice(christmas)).toBe(
      "Christmas: we're closed Friday 25 and Saturday 26 December. Back as normal on Sunday 27 December.",
    );
    expect(closureNotice(xmasEve)).toBe("Christmas Eve: we're open 10am to 2pm on Thursday 24 December.");
    expect(closureDates({ from: "2026-12-31", to: "2027-01-02" })).toBe("Thursday 31 December to Saturday 2 January");
  });
});

describe("UK bank holidays", () => {
  it("finds Easter", () => {
    expect(easterSunday(2026)).toBe("2026-04-05");
    expect(easterSunday(2027)).toBe("2027-03-28");
  });

  it("matches the government's list for 2026 and 2027", () => {
    expect(ukBankHolidays(2026).map((h) => h.date)).toEqual([
      "2026-01-01", "2026-04-03", "2026-04-06", "2026-05-04", "2026-05-25", "2026-08-31", "2026-12-25", "2026-12-28",
    ]);
    expect(ukBankHolidays(2027).map((h) => h.date)).toEqual([
      "2027-01-01", "2027-03-26", "2027-03-29", "2027-05-03", "2027-05-31", "2027-08-30", "2027-12-27", "2027-12-28",
    ]);
  });

  it("moves Christmas on a Sunday to the Tuesday, after Boxing Day", () => {
    // 25 December 2022 was a Sunday.
    const xmas = ukBankHolidays(2022).slice(-2);
    expect(xmas).toEqual([
      { label: "Boxing Day", date: "2022-12-26" },
      { label: "Christmas Day (substitute day)", date: "2022-12-27" },
    ]);
  });
});
