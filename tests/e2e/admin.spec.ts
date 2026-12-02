import { test, expect, type Page, type APIRequestContext } from "@playwright/test";
import { addDaysISO, dayOfWeek, todayISO } from "../../src/lib/dates.ts";
import { withDb } from "./db.ts";

/**
 * The diary: the owner's admin, and the changes made from it. In
 * production the sign-in is Cloudflare Access; under `npm run dev`
 * DEV_ADMIN_EMAIL in .env stands in for it, and must belong to an
 * active owner (`npm run admin:access -- --add <email> --name <name> --owner`).
 *
 * Everything these tests make is named "E2E …" and removed afterwards,
 * by whichever run made it. They run in order, and allow for a slow
 * database: every admin page reads several tables from Supabase.
 */

test.describe.configure({ mode: "serial" });
expect.configure({ timeout: 15_000 });

const made: string[] = [];
const holidays: string[] = [];

test.afterAll(async () => {
  await withDb(async (sql) => {
    if (made.length) {
      await sql`DELETE FROM referral_codes WHERE owner_ref = ANY(${made})`;
      await sql`DELETE FROM bookings WHERE ref = ANY(${made})`;
    }
    if (holidays.length) await sql`DELETE FROM closures WHERE label = ANY(${holidays})`;
  });
});

/** A weekday at least `ahead` days out, so it never lands on a Sunday's missing Late window. */
const weekday = (ahead: number) => {
  let d = addDaysISO(todayISO(), ahead);
  while (dayOfWeek(d) === 0) d = addDaysISO(d, 1);
  return d;
};

async function book(request: APIRequestContext, name: string, date: string) {
  const res = await request.post("/api/bookings", {
    headers: { accept: "application/json", "x-real-ip": "203.0.113.77" },
    data: { name, phone: "07855 555 599", email: "diary@example.com", postcode: "B32 1BY", address: "1 Test Road", date, slot: "am", consent: "yes" },
  });
  expect(res.status(), await res.text()).toBe(200);
  const { ref } = (await res.json()) as { ref: string };
  made.push(ref);
  return ref;
}

async function open(page: Page) {
  await page.goto("/admin/");
  await expect(page.getByRole("heading", { name: "Bookings", level: 1 })).toBeVisible();
}

test("the admin opens for the owner, and refuses other sites", async ({ page, request }) => {
  await open(page);
  await expect(page.getByRole("link", { name: "Sign out" })).toHaveAttribute("href", "/cdn-cgi/access/logout");
  for (const tab of ["Quotes", "Products", "Opening hours", "Staff"]) {
    await expect(page.getByRole("navigation", { name: "Diary" }).getByRole("link", { name: tab })).toBeVisible();
  }
  // A change posted from another site is refused before anything else.
  const res = await request.post("/api/admin/bookings/QC-0101-AAAA", { data: {}, headers: { origin: "https://evil.example" } });
  expect(res.status()).toBe(403);
});

test("find a booking, note it, move it and cancel it", async ({ page, request }) => {
  const name = `E2E Diary ${Date.now().toString(36)}`;
  const ref = await book(request, name, weekday(40));

  await open(page);
  await page.getByLabel("Search every booking").fill(name);
  await page.getByRole("button", { name: "Search" }).click();
  await page.locator(`a[data-ref="${ref}"]`).click();
  await expect(page.getByRole("heading", { name, level: 1 })).toBeVisible();

  await page.getByLabel("Add a note to the history").fill("Side gate");
  await page.getByRole("button", { name: "Add note" }).click();
  await expect(page.locator("#flash")).toContainText("Note added");
  await expect(page.locator(".timeline")).toContainText("Side gate");

  await page.locator('[data-windows] label:has-text("Afternoon")').click();
  await page.getByRole("checkbox", { name: "Email the customer the new time" }).uncheck();
  await page.getByRole("button", { name: "Move booking" }).click();
  await expect(page.locator("#flash")).toContainText("Moved");
  await expect(page.locator(".whenbig")).toContainText("Afternoon");

  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "Cancel booking" }).click();
  await expect(page.locator("#flash")).toContainText("Cancelled");
  await expect(page.locator("[data-chip]")).toHaveText("Cancelled");
  await expect(page.locator(".timeline")).toContainText("Moved from");

  // The customer's own page says so too.
  await page.goto(`/booking/${ref}/`);
  await expect(page.getByText(/Cancelled , this visit won't go ahead/)).toBeVisible();
});

test("put a booking in by hand", async ({ page }) => {
  const name = `E2E Phone ${Date.now().toString(36)}`;
  await page.goto(`/admin/bookings/new/?date=${weekday(41)}`);
  await page.getByLabel("Name").fill(name);
  await page.getByLabel("Phone").fill("07700 900123");
  await page.getByLabel("Address to measure").fill("2 Test Road");
  await page.getByLabel("Postcode").fill("b32 1by");
  await page.locator('[data-windows] label:has-text("Morning")').click();
  await page.getByRole("button", { name: "Book it in" }).click();
  await page.waitForURL(/\/admin\/bookings\/QC-/);
  made.push(page.url().match(/QC-\d{4}-[A-Z0-9]{4}/)![0]);
  await expect(page.getByRole("heading", { name, level: 1 })).toBeVisible();
  await expect(page.locator(".bhead .ref")).toContainText("Booked by phone");
  await expect(page.locator(".kvs")).toContainText("B32 1BY");
});

test("write a quotation, approve it, and the customer sees it", async ({ page, request }) => {
  const name = `E2E Quote ${Date.now().toString(36)}`;
  const ref = await book(request, name, weekday(42));

  await page.goto(`/admin/bookings/${ref}/`);
  await page.getByRole("button", { name: "Start the quotation" }).click();
  await page.waitForURL(/\/admin\/quotes\/\d+\//);

  const area = page.locator(".qarea").first();
  await area.locator('[data-k="room"]').fill("Lounge");
  await area.locator('[data-k="width"]').fill("4");
  await area.locator('[data-k="length"]').fill("5");
  await area.locator('[data-k="priceM2"]').fill("20");
  await expect(area.locator("[data-amount]")).toHaveText("£400.00");
  await page.locator("[data-quickadd]").getByRole("button", { name: "+ Fitting", exact: true }).click();
  await page.locator(".qextra").last().locator('[data-k="price"]').fill("4");
  await expect(page.locator("[data-total]")).toHaveText("£480.00");
  await page.getByLabel(/Deposit/).fill("100");
  await expect(page.locator("[data-balance]")).toHaveText("£380.00");

  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: /^Approve/ }).click();
  await expect(page.locator("#flash")).toContainText("Approved");
  await expect(page.locator(".qsheet")).toContainText("£480.00");

  await page.goto(`/booking/${ref}/`);
  await expect(page.getByRole("heading", { name: "Your quotation" })).toBeVisible();
  await expect(page.locator(".qsheet")).toContainText("Lounge");
});

test("a holiday closes the booking calendar on its days", async ({ page }, info) => {
  // A day of its own for each project, and no notice across the site
  // (0 days before), so the other tests never see it.
  const day = weekday(info.project.name === "mobile" ? 52 : 51);
  const label = `E2E Shut ${Date.now().toString(36)}`;
  holidays.push(label);
  await page.goto("/admin/hours/");
  const form = page.locator("#addholiday");
  await form.getByLabel("Name", { exact: true }).fill(label);
  await form.getByLabel("First day").fill(day);
  await form.getByLabel("First day").dispatchEvent("change");
  await form.getByLabel("Show the notice this many days before").fill("0");
  await form.getByRole("button", { name: "Add holiday" }).click();
  await expect(page.getByRole("status")).toContainText(`${label} added`);

  await page.goto(`/book/?m=${day.slice(0, 7)}`);
  await expect(page.locator(`#cal [data-d="${day}"]`)).toBeDisabled();
  await expect(page.locator(`#cal [data-d="${day}"]`)).toHaveAttribute("aria-label", new RegExp(`closed for ${label}`));
});
