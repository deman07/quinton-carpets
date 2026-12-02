/**
 * The ranges as the diary's Products tab edits them: every row, hidden
 * ones included, and the checks a range has to pass before it is saved.
 * The checks are the table's own (schema.sql), said in the shop's words,
 * so the owner sees a sentence rather than a database error.
 */

import { db } from "./db.ts";
import { ROOMS } from "../ranges.ts";

export const MATERIALS_ALL = ["Carpet", "Vinyl", "Laminate", "Underlay"] as const;
export const PILES = ["twist", "saxony", "loop", "stripe", "plank", "herring", "sheet", "foam"] as const;
export const PILE_LABEL: Record<string, string> = {
  twist: "Twist pile",
  saxony: "Saxony (deep pile)",
  loop: "Loop / berber",
  stripe: "Stripe",
  plank: "Wood plank",
  herring: "Herringbone",
  sheet: "Sheet vinyl",
  foam: "Underlay foam",
};

export interface RangeRecord {
  id: string;
  name: string;
  material: string;
  spec: string;
  price: number | null;
  grade: string;
  rooms: string[];
  widths: number[] | null;
  pile: string;
  colours: string[];
  photo_url: string | null;
  sort_order: number;
  showcase: number | null;
  description: string;
  active: boolean;
  brand: string | null;
  category: string | null;
  features: string[];
  colour_names: string[];
  colour_photos: string[];
  sample_url: string | null;
  price_from: boolean;
}

export async function allRanges(): Promise<RangeRecord[]> {
  const { results } = await db.prepare(`SELECT * FROM ranges ORDER BY material, sort_order, name`).all<RangeRecord>();
  return results.map(clean);
}

export async function rangeById(id: string): Promise<RangeRecord | null> {
  const r = await db.prepare(`SELECT * FROM ranges WHERE id = ?1`).bind(id).first<RangeRecord>();
  return r ? clean(r) : null;
}

const clean = (r: RangeRecord): RangeRecord => ({
  ...r,
  price: r.price === null ? null : Number(r.price),
  widths: r.widths ? r.widths.map(Number) : null,
  rooms: r.rooms ?? [],
  colours: r.colours ?? [],
  features: r.features ?? [],
  colour_names: r.colour_names ?? [],
  colour_photos: r.colour_photos ?? [],
  price_from: Boolean(r.price_from),
  active: Boolean(r.active),
});

/** "Hagley Twist 80/20" → "hagley-twist-80-20" */
export const slugify = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);

const HEX = /^#[0-9a-f]{6}$/i;
const PHOTO = /^(\/[\w./-]+|https:\/\/[^\s"'<>]+)$/;

/** Reads the range form. Answers with the row to save, or the first thing wrong with it. */
export function readRangeForm(form: FormData, isNew: boolean): { ok: true; value: RangeRecord } | { ok: false; error: string } {
  const str = (k: string, max = 300) => String(form.get(k) ?? "").trim().slice(0, max);
  const name = str("name", 80);
  if (!name) return { ok: false, error: "Give the range a name." };
  const id = isNew ? slugify(str("id", 60) || name) : str("id", 60);
  if (!/^[a-z0-9-]+$/.test(id)) return { ok: false, error: "The web address can only use small letters, numbers and dashes." };
  const material = str("material");
  if (!(MATERIALS_ALL as readonly string[]).includes(material)) return { ok: false, error: "Pick what it is: carpet, vinyl, laminate or underlay." };
  const priceRaw = str("price", 12);
  const price = priceRaw === "" ? null : Number(priceRaw);
  if (price !== null && !(price > 0 && price < 10000)) return { ok: false, error: "The price has to be more than £0, or left empty for \"coming soon\"." };
  const pile = str("pile");
  if (!(PILES as readonly string[]).includes(pile)) return { ok: false, error: "Pick the texture shown when there is no photo." };
  const rooms = form.getAll("rooms").map(String).filter((r) => (ROOMS as readonly string[]).includes(r));
  const widthsRaw = str("widths", 60);
  const widths = widthsRaw
    ? widthsRaw.split(/[,\s/]+/).filter(Boolean).map((w) => Number(w.replace(/m$/i, "")))
    : null;
  if (widths && widths.some((w) => !(w > 0 && w <= 10))) return { ok: false, error: "Roll widths are in metres, like 4, 5." };
  const colours = form.getAll("colours").map(String).filter((c) => HEX.test(c));
  const names = form.getAll("shade_name").map((s) => String(s).trim().slice(0, 60));
  const photos = form.getAll("shade_photo").map((s) => String(s).trim().slice(0, 400));
  // A shade needs a name; a shade with a photo but no name is dropped
  // rather than saved half done.
  const shades = names.map((n, i) => ({ n, p: photos[i] ?? "" })).filter((s) => s.n);
  if (shades.some((s) => s.p && !PHOTO.test(s.p))) return { ok: false, error: "A shade's photo address isn't right." };
  const photo = str("photo_url", 400);
  if (photo && !PHOTO.test(photo)) return { ok: false, error: "The photo has to be uploaded here, or be a path like /ranges/x.jpg or an https:// address." };
  const sample = str("sample_url", 400);
  if (sample && !/^https:\/\//.test(sample)) return { ok: false, error: "The free-sample link has to start with https://" };
  const showcaseRaw = str("showcase", 4);
  const showcase = showcaseRaw ? Math.round(Number(showcaseRaw)) : null;
  if (showcase !== null && !(showcase > 0)) return { ok: false, error: "The home banner position is 1 or more, or empty to leave it out." };
  const sortOrder = Math.round(Number(str("sort_order", 6) || "50"));

  return {
    ok: true,
    value: {
      id,
      name,
      material,
      spec: str("spec", 160),
      price,
      grade: str("grade", 80),
      rooms,
      widths: widths && widths.length ? widths : null,
      pile,
      colours: colours.length ? colours : ["#B8AE9C"],
      photo_url: photo || null,
      sort_order: Number.isFinite(sortOrder) ? sortOrder : 50,
      showcase,
      description: str("description", 2000),
      active: form.get("active") === "on",
      brand: str("brand", 60) || null,
      category: str("category", 60) || null,
      features: str("features", 2000)
        .split(/\r?\n/)
        .map((f) => f.trim())
        .filter(Boolean)
        .slice(0, 20),
      colour_names: shades.map((s) => s.n),
      // Keep the two lists the same length, as the range page expects.
      colour_photos: shades.some((s) => s.p) ? shades.map((s) => s.p) : [],
      sample_url: sample || null,
      price_from: form.get("price_from") === "on",
    },
  };
}

/** Writes a range, new or changed. */
export async function saveRange(r: RangeRecord, originalId: string | null): Promise<void> {
  const vals = [
    r.id, r.name, r.material, r.spec, r.price, r.grade, r.rooms, r.widths, r.pile, r.colours, r.photo_url,
    r.sort_order, r.showcase, r.description, r.active, r.brand, r.category, r.features, r.colour_names,
    r.colour_photos, r.sample_url, r.price_from,
  ];
  if (originalId === null) {
    await db
      .prepare(
        `INSERT INTO ranges (id, name, material, spec, price, grade, rooms, widths, pile, colours, photo_url,
           sort_order, showcase, description, active, brand, category, features, colour_names, colour_photos,
           sample_url, price_from)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7::text[], ?8::double precision[], ?9, ?10::text[], ?11, ?12, ?13, ?14, ?15,
           ?16, ?17, ?18::text[], ?19::text[], ?20::text[], ?21, ?22)`,
      )
      .bind(...vals)
      .run();
  } else {
    await db
      .prepare(
        `UPDATE ranges SET name = ?2, material = ?3, spec = ?4, price = ?5, grade = ?6, rooms = ?7::text[],
           widths = ?8::double precision[], pile = ?9, colours = ?10::text[], photo_url = ?11, sort_order = ?12,
           showcase = ?13, description = ?14, active = ?15, brand = ?16, category = ?17, features = ?18::text[],
           colour_names = ?19::text[], colour_photos = ?20::text[], sample_url = ?21, price_from = ?22
         WHERE id = ?1`,
      )
      .bind(...vals)
      .run();
  }
}
