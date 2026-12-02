/**
 * GET /media/<id>.webp[?w=640] , a photo uploaded in the diary.
 * See lib/server/media.ts. A photo's address never changes what it
 * shows (a new upload gets a new id), so it is cached for a year.
 */

import type { APIRoute } from "astro";
import { readMedia, MEDIA_WIDTHS } from "../../lib/server/media.ts";

export const prerender = false;

const notFound = () => new Response("Not found.", { status: 404, headers: { "cache-control": "no-store" } });

export const GET: APIRoute = async ({ params, url }) => {
  const m = /^([A-Za-z0-9_-]{12,40})\.webp$/.exec(String(params.file ?? ""));
  if (!m) return notFound();
  const asked = Number(url.searchParams.get("w"));
  // Round up to a width we make, so a page can't fill the cache with odd sizes.
  const width = asked > 0 ? (MEDIA_WIDTHS.find((w) => w >= asked) ?? null) : null;
  try {
    const body = await readMedia(m[1]!, width);
    if (!body) return notFound();
    return new Response(new Uint8Array(body), {
      headers: {
        "content-type": "image/webp",
        "content-length": String(body.length),
        "cache-control": "public, max-age=31536000, immutable",
      },
    });
  } catch (err) {
    console.error("media read failed", err);
    return new Response("Couldn't read that photo.", { status: 500, headers: { "cache-control": "no-store" } });
  }
};
