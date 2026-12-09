import { suggest } from "./address-suggest.js";

const ADDRESS_RE = /^[^\s@<>,"]+@[^\s@<>,"]+\.[^\s@<>,"]+$/;

export function mentionAt(text, caret) {
  const before = String(text).slice(0, caret);
  const m = /(^|\s)@([^\s@]*(?:@[^\s@]*)?)$/.exec(before);
  return m ? { start: caret - m[2].length - 1, query: m[2] } : null;
}

export function withoutMention(text, start, caret) {
  const before = text.slice(0, start);
  let after = text.slice(caret);
  if (/\s$/.test(before) || !before) after = after.replace(/^ /, "");
  return { text: before + after, caret: before.length };
}

export function mentionChoices(people, query, already, own) {
  const found = suggest(people, query, already, own);
  const q = query.trim().toLowerCase();
  const seen = new Set((already || []).map((a) => String(a || "").toLowerCase()));
  const me = String(own || "").toLowerCase();
  if (ADDRESS_RE.test(q) && !found.some((p) => p.address === q) && !seen.has(q) && q !== me) return [...found, { address: q, name: "" }];
  return found;
}

const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text) n.textContent = text;
  return n;
};

let mentionListSeq = 0;

export function attachMentions(area, host, opts) {
  const listId = `mention-list-${++mentionListSeq}`;
  const list = el("div", "suggest mention-list");
  list.id = listId;
  list.setAttribute("role", "listbox");
  list.setAttribute("aria-label", "Add to Cc");
  list.hidden = true;
  host.append(list);
  area.setAttribute("role", "combobox");
  area.setAttribute("aria-multiline", "true");
  area.setAttribute("aria-autocomplete", "list");
  area.setAttribute("aria-haspopup", "listbox");
  area.setAttribute("aria-controls", listId);
  area.setAttribute("aria-expanded", "false");
  let shown = [], at = -1, word = null;

  function syncActive() {
    const kids = [...list.children];
    kids.forEach((b, i) => {
      const selected = i === at;
      b.classList.toggle("on", selected);
      b.setAttribute("aria-selected", String(selected));
    });
    const open = !list.hidden && kids.length > 0;
    area.setAttribute("aria-expanded", String(open));
    if (open && at >= 0 && kids[at]?.id) area.setAttribute("aria-activedescendant", kids[at].id);
    else area.removeAttribute("aria-activedescendant");
  }
  function close() {
    list.hidden = true;
    shown = [];
    at = -1;
    word = null;
    area.setAttribute("aria-expanded", "false");
    area.removeAttribute("aria-activedescendant");
  }
  function draw() {
    word = mentionAt(area.value, area.selectionStart);
    shown = word ? mentionChoices(opts.getPeople(), word.query, opts.already(), opts.own) : [];
    at = shown.length ? 0 : -1;
    list.replaceChildren(...shown.map((p, i) => {
      const row = el("div", `suggest-item mention-item${i === at ? " on" : ""}`);
      row.id = `${listId}-opt-${i}`;
      row.setAttribute("role", "option");
      row.setAttribute("aria-selected", String(i === at));
      const who = el("span", "mention-who");
      who.append(el("span", "who", p.name || p.address));
      if (p.name) who.append(el("span", "addr", p.address));
      const hide = el("button", "mention-bcc", "Bcc");
      hide.type = "button";
      hide.tabIndex = -1;
      hide.title = "Add as Bcc: they get the mail, the others do not see them";
      hide.addEventListener("mousedown", (e) => { e.preventDefault(); e.stopPropagation(); pick(i, true); });
      row.append(who, hide);
      row.addEventListener("mousedown", (e) => { e.preventDefault(); pick(i, false); });
      return row;
    }));
    list.hidden = !shown.length;
    syncActive();
  }
  function mark() { syncActive(); }
  function pick(i, hidden) {
    const p = shown[i];
    const current = mentionAt(area.value, area.selectionStart);
    if (!p || !current || area.selectionStart < current.start) { close(); return; }
    const out = withoutMention(area.value, current.start, area.selectionStart);
    area.value = out.text;
    area.setSelectionRange(out.caret, out.caret);
    close();
    opts.onPick(p, hidden);
    opts.onChange();
    area.focus();
  }

  area.addEventListener("input", draw);
  area.addEventListener("click", draw);
  area.addEventListener("keyup", (e) => {
    if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) draw();
  });
  area.addEventListener("keydown", (e) => {
    if (list.hidden) return;
    if (e.key === "ArrowDown") { e.preventDefault(); at = (at + 1) % shown.length; mark(); }
    else if (e.key === "ArrowUp") { e.preventDefault(); at = (at - 1 + shown.length) % shown.length; mark(); }
    else if ((e.key === "Enter" && !e.ctrlKey && !e.metaKey) || e.key === "Tab") { if (at >= 0) { e.preventDefault(); e.stopImmediatePropagation(); pick(at, e.shiftKey); } }
    else if (e.key === "Escape") { e.preventDefault(); close(); }
  });
  area.addEventListener("blur", close);
}
