/**
 * The quotation sheet in the browser.
 *
 * Draws the area and ancillary lines from the saved quote, keeps the
 * totals moving as the fitter types, suggests the m² off the roll
 * when a carpet is picked, adds ancillaries at the shop's own prices
 * with one tap, and saves a couple of seconds after each change, so a
 * dropped signal in somebody's front room loses nothing that was
 * already saved. The server works every figure out again.
 */

import { reloadWith, say, send, showFlash } from "./admin.ts";
import { areaAmount, areaM2, extraAmount, gbp as money, quoteTotals, round2, type QuoteArea, type QuoteBody, type QuoteExtra } from "../lib/quote.ts";
import { bestRoll, type RateCard } from "../lib/pricing.ts";

type Pick = { name: string; price: number; widths: number[] | null; material: string; shades: string[] };
type Boot = {
  id: number;
  status: string;
  owner: boolean;
  quote: QuoteBody;
  ranges: Pick[];
  rates: RateCard | null;
  units: string[];
  email: boolean;
};

const esc = (s: unknown) =>
  String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const numOrNull = (v: string) => (v.trim() === "" || !Number.isFinite(Number(v)) ? null : Number(v));
const val = (n: number | null | undefined) => (n === null || n === undefined ? "" : String(n));

export function initQuote(): void {
  showFlash();
  const root = document.querySelector<HTMLElement>("[data-quote]");
  const bootEl = document.getElementById("qboot");
  if (!root || !bootEl) return;
  const parsed = JSON.parse(bootEl.textContent || "null") as Boot | null;
  if (!parsed) return;
  const boot: Boot = parsed;
  const url = `/api/admin/quotes/${boot.id}`;
  const stateMsg = root.querySelector("[data-savestate]");

  // Actions that work whether or not the sheet can be edited.
  const act = async (body: Record<string, unknown>, after: (m: string) => void) => {
    say(stateMsg, "Working…");
    try {
      const out = await send(url, body);
      after(out.message ?? "Done.");
    } catch (e) {
      say(stateMsg, (e as Error).message, "err");
    }
  };
  root.querySelector("[data-act=reopen]")?.addEventListener("click", () =>
    act({ action: "reopen" }, (m) => reloadWith(m)),
  );
  root.querySelector("[data-act=delete]")?.addEventListener("click", () => {
    if (!confirm("Delete this quotation for good?")) return;
    const booking = root.querySelector<HTMLAnchorElement>(".crumb")?.href ?? "/admin/quotes/";
    void act({ action: "delete" }, (m) => reloadWith(m, booking));
  });

  const form = root.querySelector<HTMLFormElement>("#quoteform");
  if (!form) return;

  const q = boot.quote;
  const field = (name: string) => form.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[name="${name}"]`)!;
  field("measureDate").value = q.measureDate ?? "";
  field("fittingDate").value = q.fittingDate ?? "";
  field("salesperson").value = q.salesperson ?? "";
  field("instructions").value = q.instructions ?? "";
  field("internalNote").value = q.internalNote ?? "";
  field("deposit").value = q.deposit ? String(q.deposit) : "";

  const areasBox = form.querySelector<HTMLElement>("[data-areas]")!;
  const extrasBox = form.querySelector<HTMLElement>("[data-extras]")!;

  // Products to pick from, and each one's shades.
  const list = document.createElement("datalist");
  list.id = "qranges";
  list.innerHTML = boot.ranges.map((r) => `<option value="${esc(r.name)}">${esc(r.material)} · ${money(r.price)}/m²</option>`).join("");
  form.append(list);
  const byName = (n: string) => boot.ranges.find((r) => r.name.toLowerCase() === n.trim().toLowerCase());

  /* ---------------- area lines ---------------- */

  function areaRow(a: Partial<QuoteArea> = {}): HTMLElement {
    const row = document.createElement("div");
    row.className = "qline qarea";
    const uid = Math.random().toString(36).slice(2, 8);
    row.innerHTML = `
      <div class="field f-room"><label for="r${uid}">Room</label><input id="r${uid}" data-k="room" maxlength="60" placeholder="Lounge" value="${esc(a.room)}" /></div>
      <div class="field f-w"><label for="w${uid}">Width m</label><input id="w${uid}" data-k="width" type="number" step="0.01" min="0" inputmode="decimal" value="${val(a.width)}" /></div>
      <div class="field f-l"><label for="l${uid}">Length m</label><input id="l${uid}" data-k="length" type="number" step="0.01" min="0" inputmode="decimal" value="${val(a.length)}" /></div>
      <div class="field f-m"><label for="m${uid}">m² charged</label><input id="m${uid}" data-k="m2" type="number" step="0.01" min="0" inputmode="decimal" value="${val(a.m2)}" /></div>
      <div class="field f-prod"><label for="p${uid}">Product</label><input id="p${uid}" data-k="product" list="qranges" maxlength="120" placeholder="Pick or type" value="${esc(a.product)}" /></div>
      <div class="field f-col"><label for="c${uid}">Colour</label><input id="c${uid}" data-k="colour" list="qs${uid}" maxlength="60" value="${esc(a.colour)}" /><datalist id="qs${uid}"></datalist></div>
      <div class="field f-pr"><label for="x${uid}">£ per m²</label><input id="x${uid}" data-k="priceM2" type="number" step="0.01" min="0" inputmode="decimal" value="${val(a.priceM2)}" /></div>
      <div class="amt f-amt"><span class="hint">Amount</span><b data-amount>£0.00</b></div>
      <button class="iconb x f-x" type="button" data-del aria-label="Remove this area">✕</button>
      <p class="f-roll hint" data-roll hidden></p>`;
    return row;
  }

  function readArea(row: HTMLElement): QuoteArea {
    const g = (k: string) => row.querySelector<HTMLInputElement>(`[data-k="${k}"]`)!.value;
    return {
      room: g("room").trim(),
      width: numOrNull(g("width")),
      length: numOrNull(g("length")),
      m2: numOrNull(g("m2")),
      product: g("product").trim(),
      colour: g("colour").trim(),
      priceM2: numOrNull(g("priceM2")),
    };
  }

  function drawArea(row: HTMLElement) {
    const a = readArea(row);
    const m2 = row.querySelector<HTMLInputElement>('[data-k="m2"]')!;
    m2.placeholder = a.width && a.length ? round2(a.width * a.length).toFixed(2) : "";
    row.querySelector("[data-amount]")!.textContent = money(areaAmount(a));
    // Off the roll: what a fitter actually buys for this room.
    const range = byName(a.product);
    const roll = row.querySelector<HTMLElement>("[data-roll]")!;
    if (range?.widths?.length && a.width && a.length && boot.rates) {
      const best = bestRoll(a.width, a.length, range.widths, boot.rates);
      const use = round2(best.usage);
      roll.hidden = Math.abs(use - areaM2(a)) < 0.01;
      roll.innerHTML = `Off a ${best.rollWidth}m roll that's <b>${use.toFixed(2)} m²</b>. <button type="button" class="linkbtn" data-useroll="${use}">Charge that</button>`;
    } else roll.hidden = true;
    // The range's shades, to pick the colour from.
    const shades = row.querySelector<HTMLDataListElement>("datalist")!;
    shades.innerHTML = (range?.shades ?? []).map((s) => `<option value="${esc(s)}"></option>`).join("");
  }

  areasBox.addEventListener("input", (ev) => {
    const input = ev.target as HTMLInputElement;
    const row = input.closest<HTMLElement>(".qarea");
    if (!row) return;
    // Picking a range fills in its guide price, unless one is typed already.
    if (input.dataset.k === "product") {
      const range = byName(input.value);
      const price = row.querySelector<HTMLInputElement>('[data-k="priceM2"]')!;
      if (range && !price.value) price.value = String(range.price);
    }
    drawArea(row);
  });
  areasBox.addEventListener("click", (ev) => {
    const t = ev.target as HTMLElement;
    const row = t.closest<HTMLElement>(".qarea");
    if (!row) return;
    if (t.closest("[data-del]")) {
      row.remove();
      changed();
    } else if (t.dataset.useroll) {
      row.querySelector<HTMLInputElement>('[data-k="m2"]')!.value = t.dataset.useroll;
      drawArea(row);
      changed();
    }
  });

  /* ---------------- ancillary lines ---------------- */

  function extraRow(e: Partial<QuoteExtra> = {}): HTMLElement {
    const row = document.createElement("div");
    row.className = "qline qextra";
    const uid = Math.random().toString(36).slice(2, 8);
    row.innerHTML = `
      <div class="field f-item"><label for="i${uid}">Item</label><input id="i${uid}" data-k="label" maxlength="120" value="${esc(e.label)}" /></div>
      <div class="field f-qty"><label for="q${uid}">Qty</label><input id="q${uid}" data-k="qty" type="number" step="0.01" min="0" inputmode="decimal" value="${val(e.qty)}" /></div>
      <div class="field f-unit"><label for="u${uid}">Per</label><select id="u${uid}" data-k="unit">${boot.units
        .map((u) => `<option${u === (e.unit ?? "each") ? " selected" : ""}>${u}</option>`)
        .join("")}</select></div>
      <div class="field f-ea"><label for="e${uid}">£ each</label><input id="e${uid}" data-k="price" type="number" step="0.01" inputmode="decimal" value="${val(e.price)}" /></div>
      <div class="amt f-amt"><span class="hint">Amount</span><b data-amount>£0.00</b></div>
      <button class="iconb x f-x" type="button" data-del aria-label="Remove this item">✕</button>`;
    return row;
  }

  function readExtra(row: HTMLElement): QuoteExtra {
    const g = (k: string) => row.querySelector<HTMLInputElement>(`[data-k="${k}"]`)!.value;
    return { label: g("label").trim(), qty: numOrNull(g("qty")), unit: g("unit"), price: numOrNull(g("price")) };
  }
  const drawExtra = (row: HTMLElement) => (row.querySelector("[data-amount]")!.textContent = money(extraAmount(readExtra(row))));

  extrasBox.addEventListener("input", (ev) => {
    const row = (ev.target as HTMLElement).closest<HTMLElement>(".qextra");
    if (row) drawExtra(row);
  });
  extrasBox.addEventListener("click", (ev) => {
    if ((ev.target as HTMLElement).closest("[data-del]")) {
      (ev.target as HTMLElement).closest(".qextra")?.remove();
      changed();
    }
  });

  // One tap adds an ancillary at the shop's price, with a sensible quantity.
  const read = (): QuoteBody => ({
    salesperson: field("salesperson").value.trim(),
    measureDate: field("measureDate").value || null,
    fittingDate: field("fittingDate").value || null,
    areas: [...areasBox.querySelectorAll<HTMLElement>(".qarea")].map(readArea),
    extras: [...extrasBox.querySelectorAll<HTMLElement>(".qextra")].map(readExtra),
    instructions: field("instructions").value,
    internalNote: field("internalNote").value,
    deposit: Number(field("deposit").value) || 0,
  });
  const floor = () => quoteTotals(read()).floorM2;
  const perimeter = () =>
    round2(read().areas.reduce((s, a) => s + (a.width && a.length ? 2 * (a.width + a.length) : 0), 0));
  const rates = boot.rates;
  const underlay = boot.ranges.find((r) => r.material === "Underlay");
  const QUICK: Array<{ label: string; make: () => Partial<QuoteExtra> }> = [
    ...(underlay
      ? [{ label: "Underlay", make: () => ({ label: `${underlay.name} underlay`, qty: round2(floor() * (rates?.underlayAllowance ?? 1)), unit: "m²", price: underlay.price }) }]
      : []),
    { label: "Fitting", make: () => ({ label: "Fitting", qty: floor(), unit: "m²", price: rates?.fitCarpet ?? null }) },
    { label: "Fitting hard floor", make: () => ({ label: "Fitting laminate / LVT", qty: floor(), unit: "m²", price: rates?.fitHard ?? null }) },
    { label: "Stairs", make: () => ({ label: "Stairs fitted", qty: 13, unit: "step", price: rates?.fitStair ?? null }) },
    { label: "Gripper", make: () => ({ label: "Gripper", qty: perimeter() || null, unit: "m", price: rates?.gripper ?? null }) },
    { label: "Door bars", make: () => ({ label: "Door bars", qty: Math.max(1, read().areas.length), unit: "each", price: rates?.doorbar ?? null }) },
    { label: "Take up old floor", make: () => ({ label: "Take up and take away the old floor", qty: floor(), unit: "m²", price: rates?.uplift ?? null }) },
    { label: "Move furniture", make: () => ({ label: "Moving furniture", qty: 1, unit: "job", price: rates?.furniture ?? null }) },
    { label: "Discount", make: () => ({ label: "Discount", qty: 1, unit: "job", price: null }) },
  ];
  const quick = form.querySelector<HTMLElement>("[data-quickadd]")!;
  quick.innerHTML = QUICK.map((x, i) => `<button type="button" class="chipbtn" data-q="${i}">+ ${esc(x.label)}</button>`).join("");
  quick.addEventListener("click", (ev) => {
    const b = (ev.target as HTMLElement).closest<HTMLButtonElement>("[data-q]");
    if (!b) return;
    const row = extraRow(QUICK[Number(b.dataset.q)]!.make());
    extrasBox.append(row);
    drawExtra(row);
    changed();
    const focus = row.querySelector<HTMLInputElement>(b.textContent?.includes("Discount") ? '[data-k="price"]' : '[data-k="qty"]');
    focus?.focus();
    focus?.select();
  });

  /* ---------------- totals and saving ---------------- */

  const totalEl = form.querySelector("[data-total]")!;
  const balanceEl = form.querySelector("[data-balance]")!;
  function drawTotals() {
    const t = quoteTotals(read());
    totalEl.textContent = money(t.total);
    balanceEl.textContent = money(t.balance);
  }

  let timer: number | undefined;
  let saving: Promise<unknown> | null = null;
  let dirty = false;
  async function save(): Promise<boolean> {
    window.clearTimeout(timer);
    if (saving) await saving;
    if (!dirty) return true;
    dirty = false;
    say(stateMsg, "Saving…");
    saving = send(url, { action: "save", quote: read() });
    try {
      await saving;
      say(stateMsg, `Saved ${new Date().toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}`, "ok");
      return true;
    } catch (e) {
      dirty = true;
      say(stateMsg, `Not saved: ${(e as Error).message}`, "err");
      return false;
    } finally {
      saving = null;
    }
  }
  function changed() {
    dirty = true;
    drawTotals();
    say(stateMsg, "Not saved yet");
    window.clearTimeout(timer);
    timer = window.setTimeout(() => void save(), 2000);
  }
  form.addEventListener("input", changed);
  form.addEventListener("change", changed);
  window.addEventListener("beforeunload", (e) => {
    if (dirty) e.preventDefault();
  });

  // Draw what was saved.
  for (const a of q.areas.length ? q.areas : [{}]) {
    const row = areaRow(a);
    areasBox.append(row);
    drawArea(row);
  }
  for (const e of q.extras) {
    const row = extraRow(e);
    extrasBox.append(row);
    drawExtra(row);
  }
  drawTotals();
  dirty = false;

  form.querySelector("[data-addarea]")!.addEventListener("click", () => {
    const row = areaRow();
    areasBox.append(row);
    row.querySelector<HTMLInputElement>('[data-k="room"]')!.focus();
  });
  form.querySelector("[data-addextra]")!.addEventListener("click", () => {
    const row = extraRow();
    extrasBox.append(row);
    row.querySelector<HTMLInputElement>('[data-k="label"]')!.focus();
  });

  // Print the saved sheet: save, reload, and print once it's drawn.
  root.querySelector<HTMLButtonElement>(".pagehead [onclick]")?.removeAttribute("onclick");
  root.querySelector<HTMLButtonElement>(".pagehead button")?.addEventListener("click", async () => {
    dirty = true;
    if (await save()) {
      location.hash = "print";
      location.reload();
    }
  });
  if (location.hash === "#print") {
    history.replaceState(null, "", location.pathname + location.search);
    window.addEventListener("load", () => window.print(), { once: true });
  }

  form.querySelectorAll<HTMLButtonElement>("[data-act]").forEach((b) =>
    b.addEventListener("click", async () => {
      const what = b.dataset.act!;
      if (what === "save") {
        dirty = true;
        await save();
        return;
      }
      window.clearTimeout(timer);
      let body: Record<string, unknown>;
      if (what === "return") {
        const note = prompt("What needs changing? They'll see this.");
        if (!note) return;
        await save();
        body = { action: "return", note };
      } else if (what === "approve") {
        const total = money(quoteTotals(read()).total);
        if (!confirm(boot.email ? `Approve ${total} and email it to the customer?` : `Approve ${total}?`)) return;
        body = { action: "approve", quote: read(), notify: true };
      } else {
        if (!confirm("Send it to the owner? You can't change it while they check it.")) return;
        body = { action: "submit", quote: read() };
      }
      b.disabled = true;
      say(stateMsg, "Sending…");
      try {
        const out = await send(url, body);
        dirty = false;
        reloadWith(out.message ?? "Done.");
      } catch (e) {
        say(stateMsg, (e as Error).message, "err");
        b.disabled = false;
      }
    }),
  );
}
