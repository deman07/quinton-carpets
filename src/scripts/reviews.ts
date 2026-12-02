/**
 * The home page's reviews, three at a time.
 *
 * The server renders every page of three; without this script they
 * all show, one under another. With it, one page shows at a time and
 * Back and Next move between them. The arrow keys do the same while
 * focus is inside, and on a phone a sideways swipe does too.
 *
 * The buttons use aria-disabled, not disabled, at either end, so focus
 * never drops out of the carousel when you reach the last page. The
 * "4–6 of 11" line is a polite live region, so a screen reader hears
 * where it has moved to.
 */

(() => {
  const root = document.querySelector<HTMLElement>("[data-reviews]");
  const nav = root?.querySelector<HTMLElement>("[data-reviews-nav]");
  if (!root || !nav) return;

  const pages = Array.from(root.querySelectorAll<HTMLElement>(".reviews-page"));
  const prev = nav.querySelector<HTMLButtonElement>("[data-prev]")!;
  const next = nav.querySelector<HTMLButtonElement>("[data-next]")!;
  const count = nav.querySelector<HTMLElement>("[data-count]")!;
  const RM = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const total = pages.reduce((n, p) => n + p.querySelectorAll(".quote").length, 0);
  const perPage = pages[0]?.querySelectorAll(".quote").length ?? 1;
  let current = 0;

  root.classList.add("is-paged");
  nav.hidden = false;

  function render(dir: 1 | -1 | 0) {
    pages.forEach((p, i) => {
      p.hidden = i !== current;
      p.classList.remove("from-next", "from-prev");
    });
    if (dir && !RM) {
      const page = pages[current]!;
      void page.offsetWidth; // restart the animation
      page.classList.add(dir === 1 ? "from-next" : "from-prev");
    }
    const first = current * perPage + 1;
    const last = Math.min(first + perPage - 1, total);
    count.textContent = `${first}–${last} of ${total}`;
    prev.setAttribute("aria-disabled", String(current === 0));
    next.setAttribute("aria-disabled", String(current === pages.length - 1));
  }

  function go(dir: 1 | -1) {
    const to = current + dir;
    if (to < 0 || to >= pages.length) return;
    current = to;
    render(dir);
    // On a phone the three cards stack, so Next is pressed at the
    // bottom of them: bring the top of the new page back into view.
    const top = root!.getBoundingClientRect().top;
    if (top < 0) root!.scrollIntoView({ behavior: RM ? "auto" : "smooth", block: "start" });
  }

  prev.addEventListener("click", () => go(-1));
  next.addEventListener("click", () => go(1));

  root.addEventListener("keydown", (e) => {
    if (e.key === "ArrowRight") go(1);
    else if (e.key === "ArrowLeft") go(-1);
    else return;
    e.preventDefault();
  });

  // A sideways swipe, on touch only; vertical scrolling is left alone.
  let startX = 0;
  let startY = 0;
  root.addEventListener("pointerdown", (e) => {
    if (e.pointerType !== "touch") return;
    startX = e.clientX;
    startY = e.clientY;
  });
  root.addEventListener("pointerup", (e) => {
    if (e.pointerType !== "touch") return;
    const dx = e.clientX - startX;
    const dy = e.clientY - startY;
    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) go(dx < 0 ? 1 : -1);
  });

  render(0);
})();
