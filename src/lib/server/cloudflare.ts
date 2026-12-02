/**
 * Keeps Cloudflare's sign-in list in step with the staff table, from
 * the diary itself.
 *
 * Signing in to /admin is Cloudflare Access (see auth.ts): only the
 * emails on the "Quinton Carpets staff" policy of the "Quinton Carpets
 * diary" application are sent a code. When the owner adds somebody,
 * switches them off or back on, the Staff page calls syncAccessList(),
 * which rewrites that one policy's email list from the active staff.
 * Nothing else about the application is touched.
 *
 * It needs CLOUDFLARE_API_TOKEN (a token that can edit Access apps and
 * policies) and CLOUDFLARE_ACCOUNT_ID on the server. Without them the
 * page says so, and `npm run admin:access` does the same job by hand.
 * It never runs under `npm run dev`, so testing locally cannot change
 * who can sign in to the live diary.
 */

import { db, envVar } from "./db.ts";

const APP_NAME = "Quinton Carpets diary";
const POLICY_NAME = "Quinton Carpets staff";

export type Synced = { synced: true; emails: number } | { synced: false; reason: string };

export const accessSyncConfigured = () =>
  !import.meta.env.DEV && Boolean(envVar("CLOUDFLARE_API_TOKEN") && envVar("CLOUDFLARE_ACCOUNT_ID"));

export async function syncAccessList(): Promise<Synced> {
  if (import.meta.env.DEV) return { synced: false, reason: "not in development" };
  const token = envVar("CLOUDFLARE_API_TOKEN");
  const account = envVar("CLOUDFLARE_ACCOUNT_ID");
  if (!token || !account) return { synced: false, reason: "not set up on the server" };

  const cf = async <T>(path: string, init: RequestInit = {}): Promise<T> => {
    const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}${path}`, {
      ...init,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      signal: AbortSignal.timeout(15_000),
    });
    const body = (await res.json().catch(() => ({}))) as { success?: boolean; result?: T; errors?: unknown };
    if (!body.success) throw new Error(`${init.method ?? "GET"} ${path}: ${JSON.stringify(body.errors ?? res.status)}`);
    return body.result as T;
  };

  try {
    const { results } = await db
      .prepare(`SELECT DISTINCT lower(email) AS email FROM staff WHERE active AND email IS NOT NULL ORDER BY 1`)
      .all<{ email: string }>();
    // Never leave the list empty: Cloudflare would refuse it, and it would lock everybody out.
    if (!results.length) return { synced: false, reason: "nobody active has an email" };

    type Policy = { id: string; name: string; decision: string; precedence?: number };
    const apps = await cf<Array<{ id: string; name: string; policies?: Policy[] }>>(`/access/apps`);
    const app = apps.find((a) => a.name === APP_NAME);
    if (!app) return { synced: false, reason: `no Access application called "${APP_NAME}"` };
    const policy = app.policies?.find((p) => p.name === POLICY_NAME);
    if (!policy) return { synced: false, reason: `no "${POLICY_NAME}" policy on it` };

    await cf(`/access/apps/${app.id}/policies/${policy.id}`, {
      method: "PUT",
      body: JSON.stringify({
        name: POLICY_NAME,
        decision: policy.decision || "allow",
        precedence: policy.precedence ?? 1,
        include: results.map((r) => ({ email: { email: r.email } })),
      }),
    });
    return { synced: true, emails: results.length };
  } catch (err) {
    console.error("Cloudflare Access sync failed", err);
    return { synced: false, reason: err instanceof Error ? err.message.slice(0, 200) : "it failed" };
  }
}
