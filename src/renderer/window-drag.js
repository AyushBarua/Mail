const api = window.mail;

const DRAG_AREAS = ".drag-strip, .reader-head, .chat-reader > .day";

const BACKGROUNDS = "html, body, .side, .nav, .main, .mailview, .list-pane, .list-head, .threads, .read-pane, .reader, " +
  ".reader-empty, .chat, .chat-reader, .chat-row, .chat-meta, .chat-body, .compose, .compose-form, .compose-preview, .page";
const CONTROLS = "button, a, input, select, textarea, label, .seg, [contenteditable]";

document.addEventListener("pointerdown", (e) => {
  if (e.button !== 0) return;
  const zone = e.target.closest?.(DRAG_AREAS) || (e.target.matches?.(BACKGROUNDS) ? e.target : null);
  if (!zone || e.target.closest(CONTROLS)) return;

  if (e.target.scrollHeight > e.target.clientHeight && e.offsetX >= e.target.clientWidth) return;
  e.preventDefault();
  zone.setPointerCapture(e.pointerId);
  api.dragStart().catch(() => {});
  const end = () => {
    zone.removeEventListener("pointerup", end);
    zone.removeEventListener("lostpointercapture", end);
    api.dragEnd().catch(() => {});
  };
  zone.addEventListener("pointerup", end);
  zone.addEventListener("lostpointercapture", end);
});

document.addEventListener("dblclick", (e) => {
  if (e.target.closest?.(DRAG_AREAS) && !e.target.closest(CONTROLS)) api.maximizeWindow().catch(() => {});
});
