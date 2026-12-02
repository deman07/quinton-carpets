#!/usr/bin/env node
/**
 * `npm run deploy`: sends this folder to Railway and deploys it to the
 * live site. Railway builds it (railway.json) and only switches traffic
 * over once the new copy answers its health check.
 *
 * Needs RAILWAY_TOKEN (a project token for quinton-carpets) and
 * RAILWAY_SERVICE_ID in .env. Files in .gitignore and .railwayignore
 * are not sent, so .env never leaves this computer.
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";

if (existsSync(".env")) process.loadEnvFile(".env");
const { RAILWAY_TOKEN, RAILWAY_SERVICE_ID } = process.env;
if (!RAILWAY_TOKEN || !RAILWAY_SERVICE_ID) {
  console.error("RAILWAY_TOKEN and RAILWAY_SERVICE_ID must be set in .env");
  process.exit(1);
}
const r = spawnSync("railway", ["up", "--service", RAILWAY_SERVICE_ID, "--ci"], {
  stdio: "inherit",
  shell: process.platform === "win32",
  env: process.env,
});
process.exit(r.status ?? 1);
