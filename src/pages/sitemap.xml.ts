import type { APIRoute } from "astro";
import { getRanges, getSettings } from "../lib/server/catalogue.ts";

/**
 * Only the pages a customer should land on from a search. The
 * booking lookup and the admin are private, and filtered range
 * views are the same page with a query string.
 *
 * No <lastmod>: nothing here records when a page last changed, and
 * stamping every page with today's date each day teaches Google to
 * ignore the dates altogether. Each range lists its photos (the main
 * one and its shades), so they can be found in image search.
 */
const PAGES = [
  { path: "/", priority: "1.0", changefreq: "monthly" },
  { path: "/ranges/", priority: "0.9", changefreq: "weekly" },
  { path: "/estimate/", priority: "0.9", changefreq: "monthly" },
  { path: "/book/", priority: "0.9", changefreq: "monthly" },
  { path: "/referrals/", priority: "0.6", changefreq: "yearly" },
  { path: "/visit/", priority: "0.8", changefreq: "yearly" },
  { path: "/privacy/", priority: "0.2", changefreq: "yearly" },
];

const xml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[c]!);

export const GET: APIRoute = async () => {
  const base = (await getSettings()).siteUrl;
  const absolute = (src: string) => new URL(src, `${base}/`).toString();

  // A page per range. Without the database the sitemap still lists
  // the fixed pages rather than failing.
  const ranges = await getRanges().catch(() => []);
  const pages = [
    ...PAGES.map((p) => ({ ...p, images: [] as string[] })),
    ...ranges.map((r) => ({
      path: `/ranges/${r.id}/`,
      priority: "0.7",
      changefreq: "monthly",
      images: [r.photo, ...r.colourPhotos]
        .filter((p): p is string => Boolean(p?.trim()))
        .map(absolute)
        .filter((x, i, all) => all.indexOf(x) === i)
        .slice(0, 20),
    })),
  ];

  const body = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">
${pages
  .map(
    (p) => `  <url>
    <loc>${xml(base + p.path)}</loc>
    <changefreq>${p.changefreq}</changefreq>
    <priority>${p.priority}</priority>${p.images.map((i) => `\n    <image:image><image:loc>${xml(i)}</image:loc></image:image>`).join("")}
  </url>`,
  )
  .join("\n")}
</urlset>
`;

  return new Response(body, {
    headers: { "content-type": "application/xml; charset=utf-8" },
  });
};
