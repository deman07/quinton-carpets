/**
 * The Products tab in the browser: uploading photos, and the range
 * editor's shade tiles. The forms themselves are plain HTML forms and
 * save without any of this; this only fills in the photo addresses
 * and arranges the shades.
 */

import { say } from "./admin.ts";

type Uploaded = { url: string; width: number; height: number };

/** Sends one photo to /api/admin/upload and answers with its new address. */
export async function upload(file: File, kind: "square" | "wide" | "share", label: string): Promise<Uploaded> {
  const body = new FormData();
  body.set("file", file);
  body.set("kind", kind);
  body.set("label", label);
  const post = () => fetch("/api/admin/upload", { method: "POST", body, headers: { accept: "application/json" } });
  let res = await post();
  // The sign-in couldn't be checked for a moment: nothing was saved, so try once more.
  if (res.status === 503) {
    await new Promise((r) => setTimeout(r, 1500));
    res = await post();
  }
  if (res.status === 401) {
    location.reload();
    throw new Error("Please sign in again.");
  }
  const out = (await res.json().catch(() => ({}))) as Partial<Uploaded> & { error?: string };
  if (!res.ok || !out.url) throw new Error(out.error ?? "That photo didn't upload. Try again.");
  return out as Uploaded;
}

const sized = (url: string, w: number) => (url.startsWith("/media/") ? `${url}?w=${w}` : url);

/**
 * Every [data-upload] block: a picture, a file input, a hidden input
 * holding the address, and a Remove button.
 */
export function initUploaders(root: ParentNode = document): void {
  root.querySelectorAll<HTMLElement>("[data-upload]").forEach((box) => {
    const file = box.querySelector<HTMLInputElement>("[data-file]")!;
    const value = box.querySelector<HTMLInputElement>("[data-value]")!;
    const clear = box.querySelector<HTMLButtonElement>("[data-clear]");
    const msg = box.querySelector("[data-msg]");
    const kind = (box.dataset.kind as "square" | "wide" | "share") ?? "square";

    const show = (url: string) => {
      let pic = box.querySelector<HTMLElement>(".pic")!;
      if (url) {
        if (!(pic instanceof HTMLImageElement)) {
          const img = document.createElement("img");
          img.className = pic.className.replace("blank", "").trim();
          img.alt = "";
          pic.replaceWith(img);
          pic = img;
        }
        (pic as HTMLImageElement).src = sized(url, 480);
      } else if (pic instanceof HTMLImageElement) {
        const span = document.createElement("span");
        span.className = `${pic.className} blank`;
        span.textContent = box.dataset.empty ?? "No photo";
        pic.replaceWith(span);
      }
      if (clear) clear.hidden = !url;
    };

    file.addEventListener("change", async () => {
      const f = file.files?.[0];
      if (!f) return;
      say(msg, "Uploading…");
      try {
        const out = await upload(f, kind, box.dataset.label ?? f.name);
        value.value = out.url;
        show(out.url);
        say(msg, box.dataset.autosave ? "Uploaded. Saving…" : "Uploaded. Save to keep it.", "ok");
        if (box.dataset.autosave) box.closest("form")?.requestSubmit();
      } catch (e) {
        say(msg, (e as Error).message, "err");
      } finally {
        file.value = "";
      }
    });
    clear?.addEventListener("click", () => {
      value.value = "";
      show("");
      say(msg, "Removed. Save to keep the change.");
    });
  });
}

/** "dove-grey_02.jpg" → "Dove Grey" */
const nameFromFile = (n: string) =>
  n
    .replace(/\.[a-z0-9]+$/i, "")
    .replace(/[_-]+/g, " ")
    .replace(/\b\d+\b/g, "")
    .trim()
    .replace(/\s+/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase());

export function initRangeEditor(): void {
  initUploaders();
  const form = document.querySelector<HTMLFormElement>("#rangeform");
  if (!form) return;

  const list = form.querySelector<HTMLElement>("[data-shades]")!;
  const tpl = document.querySelector<HTMLTemplateElement>("#shadetpl")!;
  const bulkMsg = form.querySelector("[data-bulkmsg]");
  const rangeName = () => form.querySelector<HTMLInputElement>("#name")?.value || "range";

  const setPhoto = (card: HTMLElement, url: string) => {
    card.querySelector<HTMLInputElement>('input[name="shade_photo"]')!.value = url;
    const sw = card.querySelector<HTMLElement>(".sw")!;
    sw.querySelector(".tint")?.remove();
    let img = sw.querySelector("img");
    if (!img) {
      img = document.createElement("img");
      img.alt = "";
      sw.prepend(img);
    }
    img.src = sized(url, 240);
    sw.querySelector(".up")!.textContent = "Change";
  };

  const addShade = (name = "", photo = ""): HTMLElement => {
    const card = tpl.content.firstElementChild!.cloneNode(true) as HTMLElement;
    card.querySelector<HTMLInputElement>('input[name="shade_name"]')!.value = name;
    if (photo) setPhoto(card, photo);
    list.append(card);
    form.querySelector("[data-noshades]")?.remove();
    return card;
  };

  // One listener for every tile, old and new.
  list.addEventListener("click", (ev) => {
    const btn = (ev.target as HTMLElement).closest<HTMLButtonElement>("button");
    const card = btn?.closest<HTMLElement>("[data-shade]");
    if (!btn || !card) return;
    if (btn.hasAttribute("data-remove")) {
      const name = card.querySelector<HTMLInputElement>('input[name="shade_name"]')!.value;
      if (confirm(`Remove ${name || "this shade"}?`)) card.remove();
    } else if (btn.dataset.move === "-1" && card.previousElementSibling) {
      card.previousElementSibling.before(card);
      btn.focus();
    } else if (btn.dataset.move === "1" && card.nextElementSibling) {
      card.nextElementSibling.after(card);
      btn.focus();
    }
  });
  list.addEventListener("change", async (ev) => {
    const input = ev.target as HTMLInputElement;
    if (!input.matches("[data-shadefile]")) return;
    const f = input.files?.[0];
    const card = input.closest<HTMLElement>("[data-shade]")!;
    if (!f) return;
    const up = card.querySelector(".up")!;
    up.textContent = "Uploading…";
    try {
      const name = card.querySelector<HTMLInputElement>('input[name="shade_name"]')!;
      const out = await upload(f, "square", `${rangeName()}, ${name.value || "shade"}`);
      setPhoto(card, out.url);
      if (!name.value) name.value = nameFromFile(f.name);
      say(bulkMsg, "Photo added. Save to keep it.", "ok");
    } catch (e) {
      up.textContent = "Try again";
      say(bulkMsg, (e as Error).message, "err");
    } finally {
      input.value = "";
    }
  });

  form.querySelector("[data-addshade]")?.addEventListener("click", () => {
    addShade().querySelector<HTMLInputElement>('input[name="shade_name"]')!.focus();
  });

  // Several photos at once: a shade each, named from the file.
  const bulk = form.querySelector<HTMLInputElement>("[data-bulk]");
  bulk?.addEventListener("change", async () => {
    const files = [...(bulk.files ?? [])];
    let done = 0;
    for (const f of files) {
      say(bulkMsg, `Uploading ${done + 1} of ${files.length}…`);
      try {
        const name = nameFromFile(f.name);
        const out = await upload(f, "square", `${rangeName()}, ${name}`);
        addShade(name, out.url);
        done++;
      } catch (e) {
        say(bulkMsg, `${f.name}: ${(e as Error).message}`, "err");
      }
    }
    if (done) say(bulkMsg, `${done} shade${done === 1 ? "" : "s"} added. Check the names, then save.`, "ok");
    bulk.value = "";
  });

  // Nothing typed is lost by wandering off before saving.
  let dirty = false;
  form.addEventListener("input", () => (dirty = true));
  list.addEventListener("click", () => (dirty = true));
  form.addEventListener("submit", () => (dirty = false));
  window.addEventListener("beforeunload", (e) => {
    if (dirty) e.preventDefault();
  });
}
