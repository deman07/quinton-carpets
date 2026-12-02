/**
 * The address of a photo at the size a page wants.
 *
 * Photos in public/ (and on Supabase Storage) go through Astro's image
 * service. Photos uploaded in the diary already live at /media/<id>.webp
 * and resize themselves with ?w=, because Astro's service only reads
 * local photos from the built site's folder. Server only.
 */

import { getImage } from "astro:assets";

export const isMedia = (src: string | null | undefined): src is string => Boolean(src && /^\/media\/[A-Za-z0-9_-]+\.webp$/.test(src));

/** A square photo, `size` pixels across, as WebP. */
export async function squarePhoto(src: string, size: number, quality = 78): Promise<string> {
  if (isMedia(src)) return `${src}?w=${size}`;
  return (await getImage({ src, width: size, height: size, format: "webp", quality })).src;
}
