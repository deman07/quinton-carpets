/**
 * Sends the bare domain and the old WordPress addresses to their pages
 * here (OLD_PAGES below), then three jobs, in order.
 *
 * 1. The diary is staff only. Every /admin/ page and /api/admin/
 *    endpoint needs a logged-in staff member (see lib/server/auth.ts),
 *    who is put on Astro.locals.staff for the page to use. A page
 *    gets sent to the login screen; an endpoint gets a 401. Anything
 *    that changes something must also come from this site's own pages.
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
import { SESSION_COOKIE, staffForToken } from "./lib/server/auth.ts";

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
const OPEN = /^\/admin\/login\/?$/;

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
};

export const onRequest = defineMiddleware(async (context, next) => {
  const { url, request } = context;
  const readOnly = request.method === "GET" || request.method === "HEAD";

  if (readOnly) {
    const old = OLD_PAGES[url.pathname.endsWith("/") ? url.pathname : `${url.pathname}/`];
    const bare = url.hostname === BARE;
    if (old || bare) {
      const to = new URL(old ?? `${url.pathname}${url.search}`, bare ? CANONICAL.origin : url.origin);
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

  if ((isPage || isApi) && !OPEN.test(path)) {
    const noStore = { "cache-control": "no-store", "x-robots-tag": "noindex, nofollow" };

    // A form or fetch from another site riding on the cookie. SameSite
    // already stops most of it; this stops the rest.
    if (context.request.method !== "GET" && context.request.method !== "HEAD") {
      const origin = context.request.headers.get("origin");
      if (origin && origin !== context.url.origin) {
        return new Response("Cross-site request refused.", { status: 403, headers: noStore });
      }
    }

    const staff = await staffForToken(context.cookies.get(SESSION_COOKIE)?.value);
    if (!staff) {
      if (isApi) {
        return new Response(JSON.stringify({ error: "Please log in again." }), {
          status: 401,
          headers: { "content-type": "application/json; charset=utf-8", ...noStore },
        });
      }
      const back = encodeURIComponent(path + context.url.search);
      return context.redirect(`/admin/login/?next=${back}`, 303);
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
