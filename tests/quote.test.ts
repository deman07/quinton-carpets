import { describe, it, expect } from "vitest";
import { areaM2, gbp, normaliseQuote, notReady, quoteTotals, round2 } from "../src/lib/quote.ts";

const base = {
  salesperson: "Aman",
  measureDate: "2026-12-09",
  fittingDate: null,
  instructions: "",
  internalNote: "",
};

describe("the quotation's maths", () => {
  it("charges width × length unless the fitter says otherwise", () => {
    expect(areaM2({ width: 4.2, length: 4.6, m2: null })).toBe(19.32);
    expect(areaM2({ width: 4.2, length: 4.6, m2: 23.5 })).toBe(23.5);
    expect(areaM2({ width: null, length: null, m2: 9.5 })).toBe(9.5);
  });

  it("rounds a half penny up, as the till does", () => {
    // 9.5 × 18.99 is 180.40499999999997 in floating point.
    expect(round2(9.5 * 18.99)).toBe(180.41);
    expect(round2(-0.005)).toBe(-0.01);
  });

  it("adds up areas and ancillaries, with a discount and a deposit", () => {
    const t = quoteTotals({
      areas: [
        { room: "Lounge", width: 4.2, length: 4.6, m2: null, product: "Hagley Twist", colour: "", priceM2: 24.99 },
        { room: "Stairs", width: null, length: null, m2: 9.5, product: "Hagley Twist", colour: "", priceM2: 24.99 },
      ],
      extras: [
        { label: "Fitting", qty: 19.32, unit: "m²", price: 3.75 },
        { label: "Discount", qty: 1, unit: "job", price: -20 },
      ],
      deposit: 100,
    });
    expect(t.areas).toBe(482.81 + 237.41);
    expect(t.extras).toBe(72.45 - 20);
    expect(t.total).toBe(772.67);
    expect(t.balance).toBe(672.67);
  });

  it("never asks for a deposit bigger than the total", () => {
    const t = quoteTotals({ areas: [], extras: [{ label: "Door bar", qty: 1, unit: "each", price: 7 }], deposit: 50 });
    expect(t.deposit).toBe(7);
    expect(t.balance).toBe(0);
  });

  it("writes a discount as minus pounds", () => {
    expect(gbp(-20)).toBe("−£20.00");
    expect(gbp(1234.5)).toBe("£1,234.50");
  });
});

describe("what the server keeps", () => {
  it("drops empty lines, bad numbers and unknown units", () => {
    const q = normaliseQuote({
      ...base,
      areas: [{ room: "Hall", width: "3.2", length: "1.1", priceM2: "x" }, {}],
      extras: [{ label: "Gripper", qty: 9, unit: "furlong", price: 0.99 }, { label: "" }],
      deposit: -5,
      total: 1_000_000,
    });
    expect(q.areas).toEqual([{ room: "Hall", width: 3.2, length: 1.1, m2: null, product: "", colour: "", priceM2: null }]);
    expect(q.extras).toEqual([{ label: "Gripper", qty: 9, unit: "each", price: 0.99 }]);
    expect(q.deposit).toBe(0);
    expect("total" in q).toBe(false);
  });

  it("won't send an empty or unpriced quote to the owner", () => {
    expect(notReady(normaliseQuote({ ...base, areas: [], extras: [] }))).toMatch(/at least one/);
    expect(notReady(normaliseQuote({ ...base, areas: [{ room: "Hall", m2: 4 }] }))).toMatch(/Hall has no price/);
    expect(notReady(normaliseQuote({ ...base, areas: [{ room: "Hall", m2: 4, priceM2: 20 }] }))).toBeNull();
  });
});
