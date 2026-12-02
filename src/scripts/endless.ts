/**
 * The endless corridor at the foot of the home page.
 *
 * Two walls of carpet photographs in CSS 3D, flying towards you and
 * round again for ever. Our own take on a "3D image corridor" idea (Endless, by
 * Weblisy on 21st.dev, MIT), written by hand like the rest of the
 * site's motion: one requestAnimationFrame loop that writes transform
 * and opacity, nothing that makes the browser lay the page out again.
 *
 * It only runs while the corridor is on screen. Reduced motion gets
 * one still frame of the corridor instead of the loop.
 */

(() => {
  const section = document.querySelector<HTMLElement>("[data-endless]");
  const stage = section?.querySelector<HTMLElement>(".endless-stage");
  const world = section?.querySelector<HTMLElement>(".endless-world");
  if (!section || !stage || !world) return;

  const RM = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const wallSrc = Array.from(world.querySelectorAll<HTMLElement>(".endless-tile.wall"));
  if (!wallSrc.length) return;

  type Tile = { el: HTMLElement; side: number; row: number; slot: number };
  let tiles: Tile[] = [];

  // Geometry, worked out from the stage's size on every resize.
  let S = 0; // wall tile size
  let D = 0; // spacing between tiles along the corridor
  let N = 0; // tiles in each row, front to back
  let L = 0; // length of one loop
  let X = 0; // half the corridor's width
  let zNear = 0;
  let zFar = 0;
  let travelled = 0;

  /** Fills the corridor with copies of the photos the page sent. */
  function build() {
    const slots = stage!.clientWidth < 700 ? 6 : 8;
    if (tiles.length && slots === N) return;
    N = slots;

    for (const t of tiles) if (!wallSrc.includes(t.el)) t.el.remove();
    tiles = [];
    let i = 0;
    const take = () => {
      const original = wallSrc[i % wallSrc.length]!;
      const el = i < wallSrc.length ? original : (original.cloneNode(true) as HTMLElement);
      if (el !== original) world!.appendChild(el);
      i += 1;
      return el;
    };
    for (const side of [-1, 1]) {
      for (const row of [0, 1]) {
        // Step through the photos so neighbours never repeat.
        for (let slot = 0; slot < N; slot++) tiles.push({ el: take(), side, row, slot });
      }
    }
    // Anything left over from a bigger layout stays out of sight.
    for (const el of wallSrc) if (!tiles.some((t) => t.el === el)) el.style.opacity = "0";
  }

  function measure() {
    build();
    const w = stage!.clientWidth;
    const h = stage!.clientHeight;
    const P = Math.max(w, h) * 0.9;
    stage!.style.perspective = `${P}px`;
    S = Math.min(h * 0.32, 300);
    D = S * 1.18;
    L = N * D;
    X = Math.max(w * 0.5, S * 0.9);
    zNear = P * 0.55;
    zFar = zNear - L;
    for (const t of tiles) {
      t.el.style.width = t.el.style.height = `${S}px`;
      t.el.style.marginLeft = t.el.style.marginTop = `${-S / 2}px`;
    }
  }

  function paint() {
    for (const t of tiles) {
      // Rows are staggered like brickwork, and the two walls are offset.
      const stagger = (t.row * D) / 2 + (t.side > 0 ? D / 4 : 0);
      const along = (((t.slot * D + stagger + travelled) % L) + L) % L; // 0 … L, far to near
      const k = along / L;
      const y = (t.row === 0 ? -0.56 : 0.56) * S;
      t.el.style.transform = `translate3d(${t.side * X}px,${y}px,${zFar + along}px) rotateY(${t.side * -90}deg)`;
      // Fade in from the far end, and out again as they pass you.
      t.el.style.opacity = String(Math.max(0, Math.min(1, k / 0.22, (1 - k) / 0.16)));
    }
  }

  // A loop takes about thirteen seconds, whatever the screen size.
  let last = 0;
  let raf = 0;
  function frame(now: number) {
    const dt = last ? Math.min(now - last, 64) : 16;
    last = now;
    travelled += (L / 13000) * dt;
    paint();
    raf = requestAnimationFrame(frame);
  }
  function start() {
    if (raf || RM) return;
    last = 0;
    raf = requestAnimationFrame(frame);
  }
  function stop() {
    cancelAnimationFrame(raf);
    raf = 0;
  }

  measure();
  travelled = L * 0.37; // start mid-flight, not with every tile lined up
  paint();
  section.classList.add("is-live");

  new ResizeObserver(() => {
    measure();
    paint();
  }).observe(stage);

  new IntersectionObserver(
    ([entry]) => (entry?.isIntersecting ? start() : stop()),
    { rootMargin: "100px 0px" },
  ).observe(section);
})();
