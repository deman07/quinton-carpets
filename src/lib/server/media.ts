/**
 * Photos uploaded in the diary: range photos, shade swatches, and the
 * home page's pictures.
 *
 * They are kept in the database (the media table), not on the server's
 * disk, because Railway replaces the disk on every deploy. Each one is
 * turned the right way up, resized and saved as WebP the moment it
 * arrives, so a 6MB phone photo is stored as about 150KB. They are
 * served at /media/<id>.webp (src/pages/media/[file].ts), and the
 * pages ask for a smaller copy with ?w= (lib/photo.ts).
 */

import sharp from "sharp";
import { randomBytes } from "node:crypto";
import { db } from "./db.ts";

/** square: a 1:1 crop, as range photos and swatches are. wide: kept whole. share: 1200×630 for link previews. */
export type MediaKind = "square" | "wide" | "share";

export const MAX_UPLOAD_BYTES = 15 * 1024 * 1024;

export async function saveUpload(
  input: ArrayBuffer,
  kind: MediaKind,
  label: string,
  by: string,
): Promise<{ url: string; width: number; height: number }> {
  let img = sharp(Buffer.from(input), { failOn: "error" }).rotate();
  if (kind === "square") img = img.resize(1200, 1200, { fit: "cover", position: "centre", withoutEnlargement: false });
  else if (kind === "share") img = img.resize(1200, 630, { fit: "cover", position: "centre" });
  else img = img.resize(1800, 1800, { fit: "inside", withoutEnlargement: true });
  const { data, info } = await img.webp({ quality: 82 }).toBuffer({ resolveWithObject: true });

  const id = randomBytes(12).toString("base64url");
  await db
    .prepare(
      `INSERT INTO media (id, mime, width, height, size, bytes, label, created_by, created_at)
       VALUES (?1, 'image/webp', ?2, ?3, ?4, ?5, ?6, ?7, ?8)`,
    )
    .bind(id, info.width, info.height, data.length, data, label.slice(0, 120), by, new Date().toISOString())
    .run();
  return { url: `/media/${id}.webp`, width: info.width, height: info.height };
}

/** The widths a page may ask for, so the cache stays small. */
export const MEDIA_WIDTHS = [160, 240, 320, 360, 480, 640, 720, 960, 1200, 1600] as const;

const cache = new Map<string, Buffer>();
let cached = 0;
const CACHE_BYTES = 48 * 1024 * 1024;

/** A photo, at a width from MEDIA_WIDTHS or as stored. Kept in memory once made. */
export async function readMedia(id: string, width: number | null): Promise<Buffer | null> {
  const key = `${id}|${width ?? ""}`;
  const hit = cache.get(key);
  if (hit) {
    // Most recently used goes to the back of the queue.
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  }
  const row = await db.prepare(`SELECT bytes, width FROM media WHERE id = ?1`).bind(id).first<{ bytes: Buffer; width: number }>();
  if (!row) return null;
  let out = Buffer.from(row.bytes);
  if (width && width < Number(row.width)) out = await sharp(out).resize({ width }).webp({ quality: 78 }).toBuffer();

  cache.set(key, out);
  cached += out.length;
  for (const [k, v] of cache) {
    if (cached <= CACHE_BYTES) break;
    cache.delete(k);
    cached -= v.length;
  }
  return out;
}
