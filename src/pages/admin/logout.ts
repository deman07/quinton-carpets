/**
 * /admin/logout/ , the sign-in is Cloudflare's, so signing out is too.
 * Kept so old links and forms still work.
 */
import type { APIRoute } from "astro";
import { SIGN_OUT_URL } from "../../lib/server/auth.ts";

export const prerender = false;

const out: APIRoute = ({ redirect }) => redirect(SIGN_OUT_URL, 303);
export const GET = out;
export const POST = out;
