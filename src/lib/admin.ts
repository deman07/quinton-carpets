/**
 * Small things every diary page shares: the tab names, how a moment
 * reads, the phone and map links, and the words for each status.
 * Pure, so the pages and their scripts can both use it.
 */

/** The tabs across the top of the diary. */
export type NavKey = "bookings" | "quotes" | "products" | "hours" | "staff" | "emails" | "new" | "account";

/** Booking statuses, in the order a job goes through them, with what each means to the shop. */
export const STATUS_INFO: Record<string, { label: string; hint: string }> = {
  new: { label: "New", hint: "Booked, not rung yet" },
  called: { label: "Called", hint: "Rung and confirmed" },
  measured: { label: "Measured", hint: "Been out, quote to follow" },
  fitted: { label: "Fitted", hint: "Job done" },
  cancelled: { label: "Cancelled", hint: "Not going ahead" },
};

export const statusLabel = (s: string) => STATUS_INFO[s]?.label ?? s;

/** Quote statuses as the shop says them. */
export const QUOTE_STATUS: Record<string, { label: string; hint: string }> = {
  draft: { label: "Draft", hint: "Still being written" },
  submitted: { label: "Waiting for approval", hint: "Sent to the owner" },
  returned: { label: "Sent back", hint: "The owner asked for changes" },
  approved: { label: "Approved", hint: "Sent to the customer" },
};

export const quoteStatusLabel = (s: string) => QUOTE_STATUS[s]?.label ?? s;

/** Where a booking came from. */
export const SOURCE_LABEL: Record<string, string> = {
  website: "Booked on the website",
  phone: "Booked by phone",
  shop: "Booked in the shop",
  staff: "Booked by staff",
};

const stampFmt = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/London",
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
});

/** "2 Dec, 14:05" in the shop's timezone. */
export const stamp = (iso: string | null | undefined) => (iso ? stampFmt.format(new Date(iso)) : "");

/** A tel: link that works whatever spacing the number was typed with. */
export const telHref = (phone: string) => `tel:${phone.replace(/[^\d+]/g, "")}`;

/** Google Maps, searching for the address. */
export const mapHref = (address: string, postcode: string) =>
  `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${address}, ${postcode}`)}`;

/** The first letters of somebody's name, for the little badge on a booking. */
export const initials = (name: string) =>
  name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase() ?? "")
    .join("");

/** "QUOTE 0012" */
export const quoteNumber = (id: number) => String(id).padStart(4, "0");
