/**
 * The quotation sheet's maths, and the checks on what is typed into it.
 *
 * The same functions run in the browser, so the totals move as the
 * fitter types, and on the server, which works every figure out again
 * before saving: the total on a quote is never taken from the browser.
 * Pure: no DOM, no database, no clock.
 *
 * Unlike the instant estimate this is a quote, written after a real
 * measure, so the sheet takes the fitter's figures as given. It only
 * suggests: square metres from the sizes, and the price per m² from the
 * range picked.
 */

/** A room or area, as the paper sheet's "Area & sizes". */
export interface QuoteArea {
  room: string;
  /** Metres. */
  width: number | null;
  length: number | null;
  /** The m² charged. Empty means width × length. */
  m2: number | null;
  product: string;
  colour: string;
  /** £ per m². */
  priceM2: number | null;
}

/** An ancillary: underlay, gripper, fitting, door bars, a discount. */
export interface QuoteExtra {
  label: string;
  qty: number | null;
  /** "m²", "m", "each", "step", "job" */
  unit: string;
  /** £ each. A discount is a negative price. */
  price: number | null;
}

export interface QuoteBody {
  salesperson: string;
  measureDate: string | null;
  fittingDate: string | null;
  areas: QuoteArea[];
  extras: QuoteExtra[];
  instructions: string;
  internalNote: string;
  deposit: number;
}

export const MAX_LINES = 40;

/** "£1,234.50", and a discount as "−£20.00" rather than "£-20.00". */
export function gbp(n: number): string {
  const s = Math.abs(n).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return n < 0 ? `−£${s}` : `£${s}`;
}
export const UNITS = ["m²", "m", "each", "step", "job"] as const;

/**
 * To the penny, halves away from zero. The nudge is there because 9.5 × 18.99
 * is 180.40499999999997 in floating point, and a half penny should round up.
 */
export const round2 = (n: number) => Math.round((n + Math.sign(n) * 1e-9) * 100) / 100;

/** The m² charged for an area: as typed, or width × length. */
export function areaM2(a: Pick<QuoteArea, "width" | "length" | "m2">): number {
  if (a.m2 !== null && a.m2 > 0) return a.m2;
  if (a.width && a.length && a.width > 0 && a.length > 0) return round2(a.width * a.length);
  return 0;
}

export const areaAmount = (a: QuoteArea) => round2(areaM2(a) * (a.priceM2 ?? 0));
export const extraAmount = (e: QuoteExtra) => round2((e.qty ?? 0) * (e.price ?? 0));

export interface QuoteTotals {
  areas: number;
  extras: number;
  total: number;
  deposit: number;
  balance: number;
  /** Floor area, for the fitting and underlay lines. */
  floorM2: number;
}

export function quoteTotals(q: Pick<QuoteBody, "areas" | "extras" | "deposit">): QuoteTotals {
  const areas = round2(q.areas.reduce((s, a) => s + areaAmount(a), 0));
  const extras = round2(q.extras.reduce((s, e) => s + extraAmount(e), 0));
  const total = Math.max(0, round2(areas + extras));
  const deposit = Math.min(Math.max(0, round2(q.deposit || 0)), total);
  return {
    areas,
    extras,
    total,
    deposit,
    balance: round2(total - deposit),
    floorM2: round2(q.areas.reduce((s, a) => s + (a.width && a.length ? a.width * a.length : areaM2(a)), 0)),
  };
}

const text = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const num = (v: unknown, lo: number, hi: number): number | null => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  return Number.isFinite(n) && n >= lo && n <= hi ? round2(n) : null;
};
const date = (v: unknown) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);

/**
 * Whatever the browser sent, made safe to save: sizes and prices in
 * sensible ranges, text cut to length, empty lines dropped.
 */
export function normaliseQuote(raw: unknown): QuoteBody {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const areas = (Array.isArray(r.areas) ? r.areas : [])
    .slice(0, MAX_LINES)
    .map((x): QuoteArea => {
      const a = (x ?? {}) as Record<string, unknown>;
      return {
        room: text(a.room, 60),
        width: num(a.width, 0, 100),
        length: num(a.length, 0, 100),
        m2: num(a.m2, 0, 5000),
        product: text(a.product, 120),
        colour: text(a.colour, 60),
        priceM2: num(a.priceM2, 0, 10000),
      };
    })
    .filter((a) => a.room || a.product || a.width || a.length || a.m2);
  const extras = (Array.isArray(r.extras) ? r.extras : [])
    .slice(0, MAX_LINES)
    .map((x): QuoteExtra => {
      const e = (x ?? {}) as Record<string, unknown>;
      const unit = text(e.unit, 10);
      return {
        label: text(e.label, 120),
        qty: num(e.qty, 0, 100000),
        unit: (UNITS as readonly string[]).includes(unit) ? unit : "each",
        price: num(e.price, -100000, 100000),
      };
    })
    .filter((e) => e.label || e.qty || e.price);
  return {
    salesperson: text(r.salesperson, 60),
    measureDate: date(r.measureDate),
    fittingDate: date(r.fittingDate),
    areas,
    extras,
    instructions: text(r.instructions, 3000),
    internalNote: text(r.internalNote, 2000),
    deposit: num(r.deposit, 0, 1000000) ?? 0,
  };
}

/** Anything a quote needs before it can go to the owner. Null when it's ready. */
export function notReady(q: QuoteBody): string | null {
  if (!q.areas.length && !q.extras.length) return "Add at least one area or item first.";
  const unpriced = q.areas.find((a) => areaM2(a) > 0 && !a.priceM2);
  if (unpriced) return `${unpriced.room || "An area"} has no price per m².`;
  if (quoteTotals(q).total <= 0) return "The total is £0. Check the prices.";
  return null;
}

/** "Lounge · 4.2 × 4.6m · 19.32 m²" */
export function sizeLine(a: QuoteArea): string {
  const bits = [];
  if (a.width && a.length) bits.push(`${a.width} × ${a.length}m`);
  bits.push(`${areaM2(a).toFixed(2)} m²`);
  return bits.join(" · ");
}
