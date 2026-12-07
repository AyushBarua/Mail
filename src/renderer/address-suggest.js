import { formatAddress } from "./address-format.js";

const MAX_SHOWN = 6;

export function typedPart(value) {
  const s = String(value || "");
  let inQuotes = false, cut = -1;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === "\\" && inQuotes) { i++; continue; }
    if (ch === '"') inQuotes = !inQuotes;
    else if (ch === "," && !inQuotes) cut = i;
  }
  return s.slice(cut + 1).trimStart();
}

export function suggest(people, typed, already = [], own = "") {
  const q = typed.trim().toLowerCase();
  if (!q) return [];
  const skip = new Set([...already.map((a) => a.toLowerCase()), own.toLowerCase()]);
  return people.filter((p) => {
    if (skip.has(p.address)) return false;
    if (p.address.startsWith(q)) return true;
    return String(p.name || "").toLowerCase().split(/[\s.,'-]+/).some((w) => w && w.startsWith(q));
  }).slice(0, MAX_SHOWN);
}

const format = formatAddress;
const addressesIn = (value) => (value.match(/[^\s<>,"]+@[^\s<>,"]+/g) || []).map((a) => a.toLowerCase());

export function attachSuggestions(input, getPeople, own, onPick) {
  const ownAddr = typeof own === "function" ? own : () => own;
  const list = document.createElement("div");
  list.className = "suggest";
  list.setAttribute("role", "listbox");
  list.hidden = true;
  input.setAttribute("autocomplete", "off");
  input.setAttribute("aria-autocomplete", "list");
  let shown = [], at = -1;

  function draw() {
    if (!list.isConnected) input.after(list);
    const value = input.value;
    const typed = typedPart(value);
    shown = typed.includes("@") && typed.endsWith(">") ? [] : suggest(getPeople(), typed, addressesIn(value.slice(0, value.length - typed.length)), ownAddr());
    at = shown.length ? 0 : -1;
    list.replaceChildren(...shown.map((p, i) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = `suggest-item${i === at ? " on" : ""}`;
      b.setAttribute("role", "option");
      b.tabIndex = -1;
      const who = document.createElement("span");
      who.className = "who";
      who.textContent = p.name || p.address;
      b.append(who);
      if (p.name) {
        const addr = document.createElement("span");
        addr.className = "addr";
        addr.textContent = p.address;
        b.append(addr);
      }
      b.addEventListener("mousedown", (e) => { e.preventDefault(); pick(i); });
      return b;
    }));
    list.hidden = !shown.length;
  }
  function mark() { [...list.children].forEach((b, i) => b.classList.toggle("on", i === at)); }
  function pick(i) {
    const p = shown[i];
    if (!p) return;
    const typed = typedPart(input.value);
    const before = input.value.slice(0, input.value.length - typed.length).replace(/\s*$/, "");
    input.value = `${before ? `${before} ` : ""}${format(p)}, `;
    list.hidden = true;
    shown = [];
    onPick(input.value);
    input.focus();
  }

  input.addEventListener("input", draw);
  input.addEventListener("keydown", (e) => {
    if (list.hidden) return;
    if (e.key === "ArrowDown") { e.preventDefault(); at = (at + 1) % shown.length; mark(); }
    else if (e.key === "ArrowUp") { e.preventDefault(); at = (at - 1 + shown.length) % shown.length; mark(); }
    else if (e.key === "Enter" || e.key === "Tab") { if (at >= 0) { e.preventDefault(); pick(at); } }
    else if (e.key === "Escape") { list.hidden = true; }
  });
  input.addEventListener("blur", () => { list.hidden = true; });
}
