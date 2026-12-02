/**
 * Staff sign-in for the diary: Cloudflare Access.
 *
 * Cloudflare Access sits in front of /admin and /api/admin. Somebody
 * types their email, Cloudflare emails them a one-time code, and only
 * the emails on the Access list get through (scripts/admin-access.mjs
 * keeps that list in step with the staff table). There are no
 * passwords on this site.
 *
 * Every request Cloudflare lets through carries a token it has signed
 * (the Cf-Access-Jwt-Assertion header). The site checks that signature
 * against Cloudflare's public keys, so the token cannot be forged by
 * somebody who reaches the server some other way, and the email in it
 * must belong to an active member of staff.
 *
 * Without CF_ACCESS_TEAM_DOMAIN and CF_ACCESS_AUD nobody gets in.
 * In development (`npm run dev`) DEV_ADMIN_EMAIL stands in for the
 * Cloudflare sign-in; a built site ignores it.
 */

import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";
import { randomBytes } from "node:crypto";
import { db, envVar } from "./db.ts";

export type Role = "owner" | "staff";
/** Which bookings a member of staff sees: every one, or only those given to them. */
export type Access = "all" | "assigned";

export interface Staff {
  id: number;
  username: string;
  name: string;
  email: string;
  role: Role;
  calendar_token: string;
  access: Access;
  /** May put new bookings in the diary. */
  can_book: boolean;
}

/** Owners see and change everything: products, hours, staff, approving quotes. */
export const isOwner = (s: Pick<Staff, "role">) => s.role === "owner";

/** Sees every booking, not only the ones given to them. */
export const seesAll = (s: Pick<Staff, "role" | "access">) => s.role === "owner" || s.access === "all";

/** May open this booking. */
export const canSee = (s: Pick<Staff, "id" | "role" | "access">, b: { assigned_to: number | null }) =>
  seesAll(s) || (b.assigned_to !== null && Number(b.assigned_to) === s.id);

/** May put a new booking in the diary. */
export const canBook = (s: Pick<Staff, "role" | "can_book">) => s.role === "owner" || Boolean(s.can_book);

/** Where signing out happens: Cloudflare ends its own session there. */
export const SIGN_OUT_URL = "/cdn-cgi/access/logout";

export const newToken = (bytes = 32) => randomBytes(bytes).toString("base64url");

export const normaliseEmail = (email: string) => email.trim().toLowerCase();
export const EMAIL_RE = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/;

/**
 * The email a Cloudflare Access token was issued to, if Cloudflare
 * really signed it for this application and it has not expired.
 */
export async function accessEmail(
  token: string,
  keys: JWTVerifyGetKey,
  team: string,
  aud: string,
): Promise<string | null> {
  try {
    const { payload } = await jwtVerify(token, keys, {
      issuer: `https://${team}`,
      audience: aud,
      algorithms: ["RS256"],
    });
    return typeof payload.email === "string" && payload.email ? normaliseEmail(payload.email) : null;
  } catch {
    return null;
  }
}

let cloudflareKeys: JWTVerifyGetKey | null = null;

/** Who Cloudflare says is signed in, or null. */
export async function signedInEmail(request: Request): Promise<string | null> {
  if (import.meta.env.DEV) {
    const dev = envVar("DEV_ADMIN_EMAIL");
    return dev ? normaliseEmail(dev) : null;
  }
  const team = envVar("CF_ACCESS_TEAM_DOMAIN");
  const aud = envVar("CF_ACCESS_AUD");
  const token = request.headers.get("cf-access-jwt-assertion");
  if (!team || !aud || !token) return null;
  cloudflareKeys ??= createRemoteJWKSet(new URL(`https://${team}/cdn-cgi/access/certs`));
  return accessEmail(token, cloudflareKeys, team, aud);
}

/** The active member of staff with this email, or null. */
export async function staffByEmail(email: string): Promise<Staff | null> {
  try {
    return await db
      .prepare(
        `SELECT id, username, name, email, role, calendar_token,
                coalesce(access, 'all') AS access, coalesce(can_book, true) AS can_book
           FROM staff WHERE lower(email) = ?1 AND active`,
      )
      .bind(normaliseEmail(email))
      .first<Staff>();
  } catch (err) {
    console.error("staff lookup failed", err);
    return null;
  }
}

/**
 * A username for somebody added by email: the part before the @,
 * tidied to the allowed characters. The diary shows names, so this is
 * only an internal handle; the caller makes it unique.
 */
export function usernameFor(email: string): string {
  const base = normaliseEmail(email).split("@")[0]!.replace(/[^a-z0-9._-]/g, "").slice(0, 32);
  return base.length >= 2 ? base : `staff${base}`;
}
