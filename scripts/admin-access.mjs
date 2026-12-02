#!/usr/bin/env node
/**
 * Who can sign in to the diary at /admin (Cloudflare Access).
 *
 *   npm run admin:access
 *       puts every active member of staff on the Cloudflare sign-in list
 *   npm run admin:access -- --add sam@example.com --name "Sam"
 *       adds Sam as staff first (or switches them back on), then the list
 *   npm run admin:access -- --add sam@example.com --name "Sam" --owner
 *       the same, as an owner, who can manage staff
 *
 * The staff table is the list. The diary's Staff page adds people and
 * switches them off; this copies the active emails to Cloudflare
 * Access, which emails each of them a one-time code to sign in. Run it
 * after adding somebody on the Staff page. (Somebody switched off is
 * refused by the site at once, list or not.)
 *
 * Needs CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID and DATABASE_URL in
 * .env. Prints CF_ACCESS_TEAM_DOMAIN and CF_ACCESS_AUD, which the web
 * service needs in Railway → web → Variables; they stay the same on
 * later runs.
 */
import { existsSync } from "node:fs";
import { randomBytes } from "node:crypto";
import postgres from "postgres";

if (existsSync(".env")) process.loadEnvFile(".env");
const E = process.env;
for (const k of ["CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID", "DATABASE_URL"]) {
  if (!E[k]) {
    console.error(`${k} must be set in .env`);
    process.exit(1);
  }
}

const arg = (name) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : undefined;
};
const add = arg("add")?.trim().toLowerCase();
const name = arg("name")?.trim();
const owner = process.argv.includes("--owner");

const APP_NAME = "Quinton Carpets diary";
const HOSTS = ["www.quintoncarpets.com", "quintoncarpets.com"];

const sql = postgres(E.DATABASE_URL, { prepare: false, max: 1 });

if (add) {
  if (!/^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(add) || !name) {
    console.error('Usage: npm run admin:access -- --add someone@example.com --name "Their name" [--owner]');
    process.exit(1);
  }
  const role = owner ? "owner" : "staff";
  const [existing] = await sql`SELECT id FROM staff WHERE lower(email) = ${add}`;
  if (existing) {
    await sql`UPDATE staff SET name = ${name}, role = ${role}, active = true WHERE id = ${existing.id}`;
    console.log(`Updated ${name} <${add}> as ${role}.`);
  } else {
    const base = add.split("@")[0].replace(/[^a-z0-9._-]/g, "").slice(0, 32).padEnd(2, "0");
    let username = base;
    for (let i = 2; (await sql`SELECT 1 FROM staff WHERE username = ${username}`).length; i++) username = `${base}${i}`;
    await sql`
      INSERT INTO staff (username, name, email, role, calendar_token, created_at)
      VALUES (${username}, ${name}, ${add}, ${role}, ${randomBytes(24).toString("base64url")}, ${new Date().toISOString()})`;
    console.log(`Added ${name} <${add}> as ${role}.`);
  }
}

const emails = (await sql`SELECT lower(email) AS email FROM staff WHERE active AND email IS NOT NULL ORDER BY id`).map((r) => r.email);
await sql.end();
if (!emails.length) {
  console.error("Nobody active on the staff list has an email. Add somebody with --add.");
  process.exit(1);
}

const A = `/accounts/${E.CLOUDFLARE_ACCOUNT_ID}`;
const cf = async (path, opt = {}) => {
  const r = await fetch(`https://api.cloudflare.com/client/v4${path}`, {
    ...opt,
    headers: { Authorization: `Bearer ${E.CLOUDFLARE_API_TOKEN}`, "Content-Type": "application/json" },
  });
  const j = await r.json();
  if (!j.success) throw new Error(`${opt.method ?? "GET"} ${path}: ${JSON.stringify(j.errors)}`);
  return j.result;
};

// Email one-time code: one sign-in method per Cloudflare account, shared by every site in it.
let otp = (await cf(`${A}/access/identity_providers`)).find((i) => i.type === "onetimepin");
otp ??= await cf(`${A}/access/identity_providers`, {
  method: "POST",
  body: JSON.stringify({ name: "Email one-time code", type: "onetimepin", config: {} }),
});

const appBody = {
  name: APP_NAME,
  type: "self_hosted",
  // The live address must be the primary one: Cloudflare sends people back to it after signing in.
  domain: "www.quintoncarpets.com/admin",
  destinations: HOSTS.flatMap((h) => [`${h}/admin`, `${h}/api/admin`]).map((uri) => ({ type: "public", uri })),
  session_duration: "336h", // a fortnight, as the old login was
  allowed_idps: [otp.id],
  auto_redirect_to_identity: true,
  app_launcher_visible: false,
  http_only_cookie_attribute: true,
  same_site_cookie_attribute: "lax",
  policies: [
    {
      name: "Quinton Carpets staff",
      decision: "allow",
      precedence: 1,
      include: emails.map((email) => ({ email: { email } })),
    },
  ],
};
const existingApp = (await cf(`${A}/access/apps`)).find((a) => a.name === APP_NAME);
const app = existingApp
  ? await cf(`${A}/access/apps/${existingApp.id}`, { method: "PUT", body: JSON.stringify(appBody) })
  : await cf(`${A}/access/apps`, { method: "POST", body: JSON.stringify(appBody) });
const org = await cf(`${A}/access/organizations`);

console.log(`Cloudflare Access ${existingApp ? "updated" : "created"}: ${emails.join(", ")} can sign in to /admin.`);
console.log(`CF_ACCESS_TEAM_DOMAIN=${org.auth_domain}`);
console.log(`CF_ACCESS_AUD=${app.aud}`);
