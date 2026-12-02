// @ts-check
import { defineConfig } from "astro/config";
import node from "@astrojs/node";
import tailwindcss from "@tailwindcss/vite";

// Rendered on demand. The ranges, the rates and the site settings live
// in the database for the shop to edit, so every page reads them when
// it is asked for. The site runs as one long-lived Node server on
// Railway (see railway.json), so lib/server/catalogue.ts keeps its
// copy warm between requests and a busy page costs a query every
// thirty seconds, not one per visitor.
export default defineConfig({
  site: "https://www.quintoncarpets.com",
  output: "server",
  // A standalone server: `npm start` runs it (scripts/start.mjs).
  adapter: node({ mode: "standalone" }),
  // Railway ends HTTPS at its proxy and passes the request on as plain
  // HTTP with X-Forwarded-Proto: https. Astro only believes that header
  // for the domains listed here; without it every request looks like
  // http://, and the diary's same-origin check (src/middleware.ts)
  // would refuse every change staff make from an https:// page.
  security: {
    allowedDomains: [
      { protocol: "https", hostname: "www.quintoncarpets.com" },
      { protocol: "https", hostname: "quintoncarpets.com" },
      { protocol: "https", hostname: "**.up.railway.app" },
    ],
  },
  image: {
    // Astro's own image service (sharp) resizes photos at /_image.
    // Photos are paths under public/ or, once the shop uploads its
    // own, public files in the project's Supabase Storage.
    remotePatterns: [
      { protocol: "https", hostname: "**.supabase.co", pathname: "/storage/v1/object/public/**" },
    ],
  },
  // Pages keep their trailing slash via build.format "directory".
  // "always" would 308-redirect a POST to /api/bookings, so this is
  // left permissive and the API routes answer either spelling.
  trailingSlash: "ignore",
  build: { format: "directory" },
  vite: { plugins: [tailwindcss()] },
  devToolbar: { enabled: false },
});
