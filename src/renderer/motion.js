export const REDUCED_MOTION = window.matchMedia("(prefers-reduced-motion: reduce)");

const DAMPING = 14;
const LINE_PX = 40;
const SETTLED_PX = 0.5;

export function easeWheel(el) {
  let target = el.scrollTop, shown = el.scrollTop, frame = 0, last = 0, ours = false;

  const stop = () => {
    if (frame) { cancelAnimationFrame(frame); frame = 0; }
    ours = false;
    target = shown = el.scrollTop;
  };
  const max = () => el.scrollHeight - el.clientHeight;
  const step = (now) => {
    if (!el.isConnected) { frame = 0; ours = false; return; }
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    shown += (target - shown) * (1 - Math.exp(-DAMPING * dt));
    if (Math.abs(target - shown) < SETTLED_PX) shown = target;
    const before = el.scrollTop;
    el.scrollTop = shown;

    if (el.scrollTop !== before) ours = true;
    frame = shown === target ? 0 : requestAnimationFrame(step);
  };

  el.addEventListener("wheel", (e) => {
    if (REDUCED_MOTION.matches || e.ctrlKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
    const delta = e.deltaMode === 1 ? e.deltaY * LINE_PX : e.deltaMode === 2 ? e.deltaY * el.clientHeight : e.deltaY;
    if (!frame) target = shown = el.scrollTop;
    const next = Math.max(0, Math.min(max(), target + delta));
    if (next === target && (next === 0 || next === max())) return;
    e.preventDefault();
    if (!frame) { shown = el.scrollTop; last = performance.now(); frame = requestAnimationFrame(step); }
    target = next;
  }, { passive: false });

  el.addEventListener("scroll", () => {
    if (ours) { ours = false; return; }

    if (frame && Math.abs(el.scrollTop - shown) > 2) { cancelAnimationFrame(frame); frame = 0; }
    if (!frame) target = shown = el.scrollTop;
  });

  return stop;
}

const GROUPS = [
  { box: ".seg", item: "button", on: "on" },

  { box: ".side", item: "#folders a, .side-foot a", on: "on", fullWidth: true },
];

function placePill(box, group) {
  let pill = box.querySelector(":scope > .slide-pill");
  const current = [...box.querySelectorAll(group.item)].find((el) => el.classList.contains(group.on));
  if (!pill) {
    pill = document.createElement("span");
    pill.className = "slide-pill";
    pill.setAttribute("aria-hidden", "true");
    box.prepend(pill);
  }
  if (!current) { pill.style.opacity = "0"; return; }
  const boxRect = box.getBoundingClientRect(), r = current.getBoundingClientRect();
  const top = r.top - boxRect.top + box.scrollTop, left = r.left - boxRect.left + box.scrollLeft;
  const first = !pill.dataset.placed;
  if (first || REDUCED_MOTION.matches) pill.classList.add("no-slide");
  pill.style.transform = group.fullWidth ? `translateY(${top}px)` : `translate(${left}px, ${top}px)`;
  if (!group.fullWidth) pill.style.width = `${r.width}px`;
  pill.style.height = `${r.height}px`;
  pill.style.opacity = "1";
  pill.dataset.placed = "1";
  if (first || REDUCED_MOTION.matches) requestAnimationFrame(() => pill.classList.remove("no-slide"));
}

let queued = 0;
function placeAll() {
  queued = 0;
  for (const group of GROUPS) for (const box of document.querySelectorAll(group.box)) placePill(box, group);
}
const queue = () => { if (!queued) queued = requestAnimationFrame(placeAll); };

export function startSlidingHighlights() {
  new MutationObserver((records) => {

    if (records.every((r) => r.target.classList?.contains("slide-pill"))) return;
    queue();
  }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["class"] });
  window.addEventListener("resize", queue);
  queue();
}
