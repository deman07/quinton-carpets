/**
 * POST /api/admin/upload , a photo from the diary's Products tab, as
 * multipart form data: `file`, `kind` (square, wide or share) and
 * `label`. Owner only (src/middleware.ts). Answers with the photo's
 * address, to be saved into a range or a setting.
 */

import type { APIRoute } from "astro";
import { json } from "../../../lib/server/env.ts";
import { MAX_UPLOAD_BYTES, saveUpload, type MediaKind } from "../../../lib/server/media.ts";
import { isOwner } from "../../../lib/server/auth.ts";

export const prerender = false;

export const POST: APIRoute = async ({ request, locals }) => {
  const staff = locals.staff!;
  if (!isOwner(staff)) return json({ error: "Only the owner can upload photos." }, 403);

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return json({ error: "Couldn't read that upload." }, 400);
  }
  const file = form.get("file");
  if (!(file instanceof File) || file.size === 0) return json({ error: "Choose a photo first." }, 400);
  if (file.size > MAX_UPLOAD_BYTES) return json({ error: "That photo is over 15MB. Try a smaller one." }, 413);
  if (!/^image\//.test(file.type) && !/\.(jpe?g|png|webp|heic|heif|avif|gif|tiff?)$/i.test(file.name)) {
    return json({ error: "That isn't a photo." }, 415);
  }
  const k = String(form.get("kind") ?? "square");
  const kind: MediaKind = k === "wide" || k === "share" ? k : "square";
  const label = String(form.get("label") ?? file.name).trim() || file.name;

  try {
    const saved = await saveUpload(await file.arrayBuffer(), kind, label, staff.name);
    return json({ ok: true, ...saved });
  } catch (err) {
    console.error("upload failed", err);
    return json({ error: "That photo couldn't be read. Try a JPEG or PNG." }, 422);
  }
};
