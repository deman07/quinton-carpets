/**
 * Sends the bare domain and the old WordPress addresses to their pages
 * here (OLD_PAGES below), then three jobs, in order.
 *
 * 1. The diary is staff only. Every /admin/ page and /api/admin/
 *    endpoint needs a member of staff signed in through Cloudflare
 *    Access (see lib/server/auth.ts), who is put on Astro.locals.staff
 *    for the page to use. Anybody else gets a 403 page, or a 401 from
 *    an endpoint. Anything that changes something must also come from
 *    this site's own pages.
 *
 * 2. Marks the public pages as shareable for a minute.
 *
 *    Every page is rendered on demand, because the ranges, rates and
 *    settings live in the database. s-maxage=60 lets a shared cache
 *    (Cloudflare, if a Cache Rule tells it to cache HTML) answer for
 *    a minute and keep serving the last page while it fetches a new
 *    one. Without such a rule Cloudflare passes pages straight through
 *    and the server's own thirty-second copy of the catalogue does the
 *    work. An edit in the Supabase Table Editor is live within about a
 *    minute either way.
 *
 *    Browsers are told not to keep their own copy (max-age=0), so
 *    nobody is left looking at an old price.
 *
 * 3. Puts the security headers on every page and endpoint, and keeps
 *    the diary, a customer's booking and the API out of every cache
 *    and every search index. Files under public/ are served before
 *    this runs; Cloudflare can add the same headers to those if wanted.
 */

import { defineMiddleware } from "astro:middleware";
import { signedInEmail, staffByEmail, SignInCheckFailed, SIGN_OUT_URL } from "./lib/server/auth.ts";

const SHARED = "public, max-age=0, s-maxage=60, stale-while-revalidate=86400";

/**
 * Never cached: the booking form shows today's free windows, the
 * lookup and the diary are personal, and the API answers per request.
 */
const PRIVATE = [/^\/book\/?$/, /^\/booking\//, /^\/admin(\/|$)/, /^\/api\//];

/** Personal or per-request: never stored anywhere, never indexed. */
const NEVER_STORE = [/^\/booking\//, /^\/admin(\/|$)/, /^\/api\//];

// No includeSubDomains: the domain's other hosts (webmail, cPanel and
// the rest of the shop's Bluehost account) are not this site's to
// promise HTTPS for.
const SECURITY: Record<string, string> = {
  "strict-transport-security": "max-age=63072000",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "strict-origin-when-cross-origin",
  "permissions-policy":
    "accelerometer=(), camera=(), geolocation=(), gyroscope=(), magnetometer=(), microphone=(), payment=(), usb=()",
  "content-security-policy":
    "default-src 'self'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'; object-src 'none'; img-src 'self' data: blob:; font-src 'self' https://fonts.gstatic.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; script-src 'self' 'unsafe-inline'; connect-src 'self'; upgrade-insecure-requests",
};

function withHeaders(response: Response, path: string): Response {
  const extra: Record<string, string> = { ...SECURITY };
  if (NEVER_STORE.some((re) => re.test(path))) {
    extra["cache-control"] = path.startsWith("/api/") ? "no-store" : "no-store, no-cache, must-revalidate";
    extra["x-robots-tag"] = path.startsWith("/api/") ? "noindex, nofollow" : "noindex, nofollow, noarchive";
  }
  try {
    for (const [k, v] of Object.entries(extra)) response.headers.set(k, v);
    return response;
  } catch {
    // A response whose headers are locked (one passed through from
    // fetch, say) is copied so the headers can still go on.
    const copy = new Response(response.body, response);
    for (const [k, v] of Object.entries(extra)) copy.headers.set(k, v);
    return copy;
  }
}

const STAFF_PAGE = /^\/admin(\/|$)/;
const STAFF_API = /^\/api\/admin\//;

/**
 * The owner's pages: products and prices, opening hours, the email
 * previews and the spreadsheet download. Staff who reach one are
 * refused here, before the page runs; each page and endpoint checks
 * again for itself.
 */
const OWNER_ONLY = [
  /^\/admin\/(products|hours|emails)(\/|$)/,
  /^\/admin\/export\.csv$/,
  /^\/api\/admin\/(upload|products|hours)(\/|$)/,
];

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** The page somebody sees when they reach the diary but may not use it. */
function refusedPage(email: string | null, ownerOnly = false): Response {
  const why = ownerOnly
    ? `Only the owner can open this page. <a href="/admin/">Back to your bookings</a>.`
    : email
    ? `You're signed in as <strong>${escapeHtml(email)}</strong>, which isn't on the diary's staff list. Ask the owner to add you.`
    : "The diary can only be opened through the Cloudflare sign-in. Open https://www.quintoncarpets.com/admin/ to sign in.";
  const html = `<!doctype html><html lang="en-GB"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Not allowed , Quinton Carpets diary</title></head><body style="font:16px/1.5 system-ui,sans-serif;max-width:34rem;margin:12vh auto;padding:0 20px;color:#1d1d1b"><h1 style="font-size:1.4rem">You can't open the diary</h1><p>${why}</p><p><a href="${SIGN_OUT_URL}">Sign out</a> to use a different email.</p></body></html>`;
  return new Response(html, {
    status: 403,
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
  });
}

/**
 * When the sign-in couldn't be checked (the database or Cloudflare had
 * a moment), the page says so and tries again by itself a few seconds
 * later. It never says "no access" to somebody who has it.
 */
function busyPage(): Response {
  const html = `<!doctype html><html lang="en-GB"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><meta http-equiv="refresh" content="3"><title>One moment , Quinton Carpets diary</title></head><body style="font:16px/1.5 system-ui,sans-serif;max-width:34rem;margin:12vh auto;padding:0 20px;color:#1d1d1b"><h1 style="font-size:1.4rem">One moment…</h1><p>We couldn't check your sign-in just then. This page will try again by itself in a few seconds.</p><p><a href="">Try now</a></p></body></html>`;
  return new Response(html, {
    status: 503,
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "retry-after": "3" },
  });
}

/** www.quintoncarpets.com is the one address; the bare domain sends people there. */
const CANONICAL = new URL(import.meta.env.SITE);
const BARE = CANONICAL.hostname.replace(/^www\./, "");

/**
 * The shop's old WordPress site lived on this domain until December
 * 2026. Search engines and bookmarks still have its pages, so each
 * one is sent, permanently, to the nearest page here.
 */
const OLD_PAGES: Record<string, string> = {
  "/birmingham-carpet-shop/": "/visit/",
  "/contact/": "/visit/",
  "/products/": "/ranges/",
  "/products/carpets/": "/ranges/",
  "/products/vinyl/": "/ranges/?material=vinyl",
  "/products/underlay/": "/ranges/?material=underlay",
  "/products/laminate/": "/ranges/",
  "/services/": "/estimate/",
  "/services/carpet-fitting/": "/estimate/",
  "/services/flooring-installation/": "/estimate/",
  "/services/free-consultation/": "/book/",
  "/quality/": "/",
  "/testimonials/": "/#reviews",
  "/hello-world/": "/",
  "/category/uncategorized/": "/",
  "/sample-page/": "/",
  "/home/": "/",
  "/about/": "/",
  "/about-us/": "/",
  "/contact-us/": "/visit/",
  "/gallery/": "/",
  "/shop/": "/ranges/",
  "/flooring-range/": "/ranges/",
  "/flooring-service/": "/estimate/",
};

/**
 * The rest of what a WordPress site leaves in search engines' memory:
 * its feeds, archive pages and sitemaps. Each goes to the nearest page
 * here rather than a "not found". Its login and admin addresses are left
 * as not found: only robots ask for those.
 */
const OLD_PATTERNS: Array<[RegExp, string]> = [
  [/^\/(?:wp-sitemap[\w-]*|sitemap_index|(?:page|post|category|product|portfolio)-sitemap\d*)\.xml$/, "/sitemap.xml"],
  [/^\/(?:[\w-]+\/)*feed(?:\/(?:rss2?|atom|rdf))?\/?$/, "/"],
  [/^\/(?:page\/\d+|author\/[\w-]+|tag\/[\w-]+|category\/[\w/-]+|\d{4}(?:\/\d{2}){0,2}(?:\/[\w-]+)?)\/?$/, "/"],
  [/^\/(?:portfolio|products?|flooring)\/[\w/-]*$/, "/ranges/"],
  [/^\/services?\/[\w/-]*$/, "/estimate/"],
];

/** Addresses that are never given a closing slash: files, the API, images, and the dev server's own. */
const UNSLASHED = /\.[a-z0-9]+$|^\/(?:api|_image|_astro|_server-islands|cdn-cgi|media|@|src\/|node_modules)/i;

const oldPage = (path: string): string | undefined =>
  OLD_PAGES[path.endsWith("/") ? path : `${path}/`] ?? OLD_PATTERNS.find(([re]) => re.test(path))?.[1];

export const onRequest = defineMiddleware(async (context, next) => {
  const { url, request } = context;
  const readOnly = request.method === "GET" || request.method === "HEAD";

  if (readOnly) {
    const old = oldPage(url.pathname);
    const bare = url.hostname === BARE;
    // A page asked for without its closing slash (/visit) is the same page
    // as /visit/. Answering at both made Google see two copies, so the
    // short one is sent to the full one. Files, the API and images keep
    // their addresses as they are.
    const slash = !old && !url.pathname.endsWith("/") && !UNSLASHED.test(url.pathname);
    if (old || bare || slash) {
      const path = old ?? `${url.pathname}${slash ? "/" : ""}${url.search}`;
      const to = new URL(path, bare ? CANONICAL.origin : url.origin);
      return withHeaders(Response.redirect(to.href, 301), url.pathname);
    }
  }

  return withHeaders(await handle(context, next), url.pathname);
});

async function handle(
  context: Parameters<Parameters<typeof defineMiddleware>[0]>[0],
  next: () => Promise<Response>,
): Promise<Response> {
  const path = context.url.pathname;
  const isPage = STAFF_PAGE.test(path);
  const isApi = STAFF_API.test(path);

  if (isPage || isApi) {
    const noStore = { "cache-control": "no-store", "x-robots-tag": "noindex, nofollow" };

    // A form or fetch from another site riding on the sign-in cookie.
    // SameSite already stops most of it; this stops the rest.
    if (context.request.method !== "GET" && context.request.method !== "HEAD") {
      const origin = context.request.headers.get("origin");
      if (origin && origin !== context.url.origin) {
        return new Response("Cross-site request refused.", { status: 403, headers: noStore });
      }
    }

    let email: string | null;
    let staff: Awaited<ReturnType<typeof staffByEmail>>;
    try {
      email = await signedInEmail(context.request);
      staff = email ? await staffByEmail(email) : null;
    } catch (err) {
      if (!(err instanceof SignInCheckFailed)) throw err;
      console.error("sign-in check failed:", err.message);
      if (isApi) {
        return new Response(JSON.stringify({ error: "The diary is busy for a moment. Try again.", retry: true }), {
          status: 503,
          headers: { "content-type": "application/json; charset=utf-8", "retry-after": "2", ...noStore },
        });
      }
      return busyPage();
    }
    if (!staff) {
      if (email) console.warn("refused a sign-in not on the staff list:", email);
      if (isApi) {
        return new Response(JSON.stringify({ error: "Please sign in again." }), {
          status: 401,
          headers: { "content-type": "application/json; charset=utf-8", ...noStore },
        });
      }
      return refusedPage(email);
    }
    if (staff.role !== "owner" && OWNER_ONLY.some((re) => re.test(path))) {
      if (isApi) {
        return new Response(JSON.stringify({ error: "Only the owner can do that." }), {
          status: 403,
          headers: { "content-type": "application/json; charset=utf-8", ...noStore },
        });
      }
      return refusedPage(email, true);
    }
    context.locals.staff = staff;
  }

  const response = await next();

  const cacheable =
    context.request.method === "GET" &&
    response.status === 200 &&
    !PRIVATE.some((re) => re.test(path)) &&
    !response.headers.has("cache-control");

  if (cacheable) response.headers.set("cache-control", SHARED);
  return response;
}
