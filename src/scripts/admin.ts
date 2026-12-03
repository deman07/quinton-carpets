/**
 * What every diary page's script shares: sending a change, a message
 * that survives the reload after it, and the window picker that shows
 * how full each window is on the chosen day.
 */

export type Reply = { ok?: boolean; message?: string; error?: string; field?: string; [k: string]: unknown };

/**
 * POSTs JSON to the diary's API. Throws with the server's own words when
 * it says no. If the sign-in couldn't be checked for a moment (503), the
 * change was never made, so it tries again once after a short pause.
 */
export async function send(url: string, body: unknown): Promise<Reply> {
  const post = () =>
    fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(body),
    });
  let res = await post();
  if (res.status === 503) {
    await new Promise((r) => setTimeout(r, 1500));
    res = await post();
  }
  // Cloudflare's sign-in has run out: a reload takes them through it again.
  if (res.status === 401) {
    location.reload();
    return {};
  }
  const out = (await res.json().catch(() => ({}))) as Reply;
  if (!res.ok) {
    const err = new Error(out.error ?? "That didn't save. Try again.") as Error & { field?: string };
    err.field = out.field;
    throw err;
  }
  return out;
}

const KEY = "diary-flash";

/** Reloads (or goes to `href`) and shows `msg` at the top of the next page. */
export function reloadWith(msg: string, href?: string): void {
  try {
    sessionStorage.setItem(KEY, msg);
  } catch {
    /* private mode: no message, still reload */
  }
  if (href) location.href = href;
  else location.reload();
}

/** Shows a message saved by reloadWith(), in the page's #flash. */
export function showFlash(): void {
  const box = document.getElementById("flash");
  if (!box) return;
  try {
    const msg = sessionStorage.getItem(KEY);
    if (msg) {
      box.textContent = msg;
      box.hidden = false;
      sessionStorage.removeItem(KEY);
    }
  } catch {
    /* nothing to show */
  }
}

/** Writes into a status line, coloured for good or bad news. */
export function say(el: Element | null, text: string, tone: "ok" | "err" | "" = ""): void {
  if (!el) return;
  el.textContent = text;
  (el as HTMLElement).dataset.tone = tone;
}

type WindowState = { key: string; title: string; when: string; taken: number; capacity: number; closed: string | null };

/**
 * The three windows for the date in `dateInput`, drawn as radio
 * buttons inside `box`, each saying how full it is. Without JavaScript
 * the radios the server drew stay as they are.
 */
export function windowPicker(box: HTMLElement, dateInput: HTMLInputElement, except = ""): void {
  const name = box.dataset.name ?? "slot";
  let current = box.querySelector<HTMLInputElement>("input:checked")?.value ?? "";

  async function draw() {
    const date = dateInput.value;
    if (!date) return;
    box.setAttribute("aria-busy", "true");
    try {
      const res = await fetch(`/api/admin/day?date=${encodeURIComponent(date)}${except ? `&except=${encodeURIComponent(except)}` : ""}`);
      const data = (await res.json()) as { windows?: WindowState[] };
      if (!data.windows) return;
      // Whatever was picked while the day was loading stays picked.
      current = box.querySelector<HTMLInputElement>("input:checked")?.value ?? current;
      box.innerHTML = data.windows
        .map((w) => {
          const full = w.taken >= w.capacity;
          const state = w.closed ? "closed" : full ? "full" : "open";
          const line = w.closed ? w.closed : `${w.taken} of ${w.capacity} booked${full ? " · full" : ""}`;
          return `<label data-state="${state}">
              <input type="radio" name="${name}" value="${w.key}"${w.key === current ? " checked" : ""} required />
              <b>${w.title}</b><span class="hint">${w.when}</span><span class="hint">${line}</span>
            </label>`;
        })
        .join("");
      box.querySelectorAll<HTMLInputElement>("input").forEach((i) =>
        i.addEventListener("change", () => {
          current = i.value;
          box.dispatchEvent(new Event("change", { bubbles: true }));
        }),
      );
    } catch {
      /* the server-drawn radios stay; it checks the window anyway */
    } finally {
      box.removeAttribute("aria-busy");
    }
  }

  dateInput.addEventListener("change", draw);
  void draw();
}
