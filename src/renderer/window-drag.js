const api = window.mail;

const DRAG_AREAS = ".drag-strip, .reader-head, .chat > .day";

const BACKGROUNDS = "html, body, .side, .nav, .main, .mailview, .list-pane, .list-head, .threads, .read-pane, .reader, " +
  ".reader-empty, .chat, .chat-reader, .chat-scroll, .chat-foot, .chat-row, .chat-meta, .chat-body, .compose, .compose-form, .compose-preview, .page";
const CONTROLS = "button, a, input, select, textarea, label, .seg, [contenteditable]";
const DRAG_THRESHOLD_PX = 5;

document.addEventListener("pointerdown", (e) => {
  if (e.button !== 0) return;
  const zone = e.target.closest?.(DRAG_AREAS) || (e.target.matches?.(BACKGROUNDS) ? e.target : null);
  if (!zone || e.target.closest(CONTROLS)) return;

  if (e.target.scrollHeight > e.target.clientHeight && e.offsetX >= e.target.clientWidth) return;
  if (e.target.scrollWidth > e.target.clientWidth && e.offsetY >= e.target.clientHeight) return;
  const startX = e.clientX, startY = e.clientY, pointerId = e.pointerId;
  let dragging = false;
  const onMove = (ev) => {
    if (ev.pointerId !== pointerId || dragging) return;
    if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < DRAG_THRESHOLD_PX) return;
    dragging = true;
    try { zone.setPointerCapture(pointerId); } catch {   }
    api.dragStart().catch(() => {});
  };
  const end = () => {
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", end);
    window.removeEventListener("pointercancel", end);
    zone.removeEventListener("lostpointercapture", end);
    if (dragging) api.dragEnd().catch(() => {});
  };
  window.addEventListener("pointermove", onMove);
  window.addEventListener("pointerup", end);
  window.addEventListener("pointercancel", end);
  zone.addEventListener("lostpointercapture", end);
});

document.addEventListener("dblclick", (e) => {
  if (e.target.closest?.(DRAG_AREAS) && !e.target.closest(CONTROLS)) api.maximizeWindow().catch(() => {});
});
