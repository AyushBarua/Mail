const SVG = "http://www.w3.org/2000/svg";

const TAB_HEIGHT = 48;
const BUTTON_SIZE = 34;
const BUTTON_GAP = 6;
const TAB_PAD = 20;
const FLARE = 16;
const CORNER = 22;
const SHADOW_ROOM = 8;
const GLYPH_WIDTH = 2.4;
const GLYPH_HALF = 5.5;
const BODY_WIDTH = 3 * BUTTON_SIZE + 2 * BUTTON_GAP + 2 * TAB_PAD;
const TOTAL_WIDTH = BODY_WIDTH + 2 * FLARE;
const TOTAL_HEIGHT = TAB_HEIGHT + SHADOW_ROOM;
const WINDOW_TAB_X = 28;

const REST_WIDTH = 78;
const REST_HEIGHT = 24;
const DOT_RADIUS = 3.0;
const DOT_GAP = 13;
const APPROACH_PX = 90;
const RELEASE_PX = 150;
const OPEN_MS = 180, CLOSE_MS = 240;
const SHOW_SYMBOLS_FROM = 0.7;
const DOTS_FADE = 2.6;

const TAB_COLOUR = "#111111";
const INK = "#FFFFFF";

const REDUCED_MOTION = window.matchMedia("(prefers-reduced-motion: reduce)");
const SHADOWS = [[5, 14], [3, 18], [1, 22]];

const el = (tag, attrs = {}) => {
  const n = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
  return n;
};
const outCubic = (t) => 1 - (1 - t) ** 3;

function outline(x0, x1, h) {
  const corner = Math.min(CORNER, h / 2);
  const flare = Math.min(FLARE, h - corner);
  return [
    `M ${x0 - flare} 0`,
    `Q ${x0} 0 ${x0} ${flare}`,
    `L ${x0} ${h - corner}`,
    `A ${corner} ${corner} 0 0 0 ${x0 + corner} ${h}`,
    `L ${x1 - corner} ${h}`,
    `A ${corner} ${corner} 0 0 0 ${x1} ${h - corner}`,
    `L ${x1} ${flare}`,
    `Q ${x1} 0 ${x1 + flare} 0`,
    "Z",
  ].join(" ");
}

function glyph(kind, maximised) {
  const c = BUTTON_SIZE / 2, h = GLYPH_HALF;
  const g = el("g", { fill: "none", stroke: "currentColor", "stroke-width": GLYPH_WIDTH, "stroke-linecap": "round", "stroke-linejoin": "round" });
  if (kind === "min") g.append(el("line", { x1: c - h, y1: c + 2, x2: c + h, y2: c + 2 }));
  if (kind === "close") {
    const k = h - 0.5;
    g.append(el("line", { x1: c - k, y1: c - k, x2: c + k, y2: c + k }), el("line", { x1: c - k, y1: c + k, x2: c + k, y2: c - k }));
  }
  if (kind === "max" && !maximised) g.append(el("rect", { x: c - h, y: c - h, width: 2 * h, height: 2 * h, rx: 3 }));
  if (kind === "max" && maximised) {
    g.append(el("rect", { x: c - h, y: c - h + 3, width: 2 * h - 3, height: 2 * h - 3, rx: 2.5 }));
    g.append(el("polyline", { points: `${c - h + 3},${c - h + 3} ${c - h + 3},${c - h} ${c + h},${c - h} ${c + h},${c + h - 3} ${c + h - 3},${c + h - 3}` }));
  }
  return g;
}

export function mountWindowTab(actions) {
  const root = document.createElement("div");
  root.className = "window-tab";
  root.style.cssText = `position:fixed;top:0;right:${WINDOW_TAB_X - FLARE}px;width:${TOTAL_WIDTH}px;height:${TOTAL_HEIGHT}px;z-index:1000;-webkit-app-region:no-drag;`;
  const svg = el("svg", { width: TOTAL_WIDTH, height: TOTAL_HEIGHT, viewBox: `0 0 ${TOTAL_WIDTH} ${TOTAL_HEIGHT}`, "aria-hidden": "true" });
  svg.style.cssText = "position:absolute;inset:0;overflow:visible;pointer-events:none;";
  const shadows = SHADOWS.map(([dy, a]) => el("path", { fill: `rgba(60,40,20,${(a / 255).toFixed(3)})`, transform: `translate(0 ${dy})` }));
  const body = el("path", { fill: TAB_COLOUR });
  const dots = [-1, 0, 1].map(() => el("circle", { r: DOT_RADIUS, fill: INK }));
  svg.append(...shadows, body, ...dots);
  root.append(svg);

  let maximised = false;
  const specs = [["min", "Minimise", actions.minimize], ["max", "Maximise", actions.maximize], ["close", "Close", actions.close]];
  const buttons = specs.map(([kind, label, fn]) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = `wt-btn wt-${kind}`;
    b.title = label;
    b.setAttribute("aria-label", label);
    const s = el("svg", { width: BUTTON_SIZE, height: BUTTON_SIZE, viewBox: `0 0 ${BUTTON_SIZE} ${BUTTON_SIZE}`, "aria-hidden": "true" });
    s.append(glyph(kind, false));
    b.append(s);
    b.addEventListener("click", fn);
    root.append(b);
    return { kind, b, s };
  });
  const drawMax = () => {
    buttons[1].s.replaceChildren(glyph("max", maximised));
    const label = maximised ? "Restore" : "Maximise";
    buttons[1].b.title = label;
    buttons[1].b.setAttribute("aria-label", label);
  };

  let reveal = 0, open = false, anim = null;
  function bodyRect() {
    const w = REST_WIDTH + (BODY_WIDTH - REST_WIDTH) * reveal;
    const h = REST_HEIGHT + (TAB_HEIGHT - REST_HEIGHT) * reveal;
    return { x: FLARE + (BODY_WIDTH - w) / 2, w, h };
  }
  function apply() {
    const r = bodyRect();
    const d = outline(r.x, r.x + r.w, r.h);
    body.setAttribute("d", d);
    for (const s of shadows) s.setAttribute("d", d);
    const alpha = Math.max(0, 1 - reveal * DOTS_FADE) * 0.85;
    dots.forEach((dot, i) => {
      dot.setAttribute("cx", r.x + r.w / 2 + (i - 1) * DOT_GAP);
      dot.setAttribute("cy", r.h / 2 + 1);
      dot.setAttribute("fill-opacity", alpha);
    });
    const total = buttons.length * BUTTON_SIZE + (buttons.length - 1) * BUTTON_GAP;
    let x = r.x + (r.w - total) / 2;
    const y = (r.h - BUTTON_SIZE) / 2;
    const shown = reveal >= SHOW_SYMBOLS_FROM;
    for (const { b } of buttons) {
      b.style.left = `${Math.round(x)}px`;
      b.style.top = `${Math.round(y)}px`;
      b.style.display = shown ? "" : "none";
      x += BUTTON_SIZE + BUTTON_GAP;
    }

    root.style.pointerEvents = shown ? "auto" : "none";

    keys.tabIndex = shown ? -1 : 0;
  }
  function setOpen(on) {
    if (on === open) return;
    open = on;
    if (anim) cancelAnimationFrame(anim);
    if (REDUCED_MOTION.matches) { reveal = on ? 1 : 0; apply(); anim = null; return; }
    const from = reveal, to = on ? 1 : 0, ms = on ? OPEN_MS : CLOSE_MS, start = performance.now();
    const step = (now) => {
      const t = Math.min(1, (now - start) / ms);
      reveal = from + (to - from) * outCubic(t);
      apply();
      anim = t < 1 ? requestAnimationFrame(step) : null;
    };
    anim = requestAnimationFrame(step);
  }

  function distance(mx, my) {
    const left = window.innerWidth - WINDOW_TAB_X - BODY_WIDTH;
    const dx = Math.max(left - mx, 0, mx - (left + BODY_WIDTH));
    const dy = Math.max(0 - my, 0, my - TAB_HEIGHT);
    return Math.hypot(dx, dy);
  }
  document.addEventListener("mousemove", (e) => {
    if (!document.hasFocus()) return;
    const d = distance(e.clientX, e.clientY);
    if (d <= APPROACH_PX) setOpen(true);
    else if (d > RELEASE_PX) setOpen(false);
  });

  document.documentElement.addEventListener("mouseleave", () => {
    if (!root.contains(document.activeElement)) setOpen(false);
  });
  window.addEventListener("blur", () => {
    if (!root.contains(document.activeElement)) setOpen(false);
  });

  const keys = document.createElement("button");
  keys.type = "button";
  keys.className = "wt-keys";
  keys.textContent = "Window controls";
  keys.addEventListener("focus", () => {
    if (anim) cancelAnimationFrame(anim);
    open = true; reveal = 1; apply(); anim = null;
    buttons[0].b.focus();
  });
  root.prepend(keys);
  root.addEventListener("focusout", (e) => {
    if (!root.contains(e.relatedTarget)) setOpen(false);
  });
  root.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { document.activeElement?.blur(); setOpen(false); }
  });

  actions.onState((m) => { maximised = m; drawMax(); });
  actions.isMaximized().then((m) => { maximised = m; drawMax(); }).catch(() => {});
  apply();
  document.body.append(root);
  return { setOpen };
}
