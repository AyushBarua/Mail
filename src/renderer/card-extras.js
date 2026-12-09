import { h } from "./dom.js";

const api = window.mail;

export function whyRow({ label, text, terms }) {
  const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`(?<![\\p{L}\\p{N}])(${terms.map(escape).join("|")})[\\p{L}\\p{N}]*`, "giu");
  const parts = [];
  let at = 0;
  for (const m of String(text).matchAll(re)) {
    if (m.index > at) parts.push(text.slice(at, m.index));
    parts.push(h("b", {}, m[0]));
    at = m.index + m[0].length;
  }
  if (at < text.length) parts.push(text.slice(at));
  return h("div", { class: "card-why" }, label ? h("span", { class: "why-label" }, `${label}: `) : null, ...parts);
}

const CODE_SUBJECT_RE = /\b(otp|one[- ]time|passcode|verif(y|ication)|security code|login code|sign[- ]?in code|confirmation code|auth(entication)? code|your code|code)\b/i;
const codes = new Map();

let announcer = null;
function announce(text) {
  if (typeof document === "undefined" || !document.body) return;
  if (!announcer || !announcer.isConnected) {
    announcer = h("div", { class: "sr-only", role: "status", "aria-live": "polite", "aria-atomic": "true" });
    document.body.append(announcer);
  }
  announcer.textContent = "";
  requestAnimationFrame(() => { if (announcer) announcer.textContent = text; });
}

export function codeChip(t, { byMe, folderPath, accountId }) {
  const latest = [...t.messages].reverse().find((m) => !byMe(m) && m.path === folderPath);
  if (!latest || !CODE_SUBJECT_RE.test(latest.subject || t.subject || "")) return null;
  const key = `${accountId}|${latest.path}|${latest.uid}`;
  const chip = h("button", { type: "button", class: "chip code", hidden: true, title: "Copy the code" });
  let resetTimer = null;
  const show = (code) => {
    if (!code) return;
    const idleLabel = `Copy verification code ${code}`;
    chip.textContent = `Copy ${code}`;
    chip.setAttribute("aria-label", idleLabel);
    chip.hidden = false;
    chip.onclick = async (e) => {
      e.stopPropagation();
      e.preventDefault();
      clearTimeout(resetTimer);
      try {
        await navigator.clipboard.writeText(code);
        chip.textContent = "Copied";
        chip.setAttribute("aria-label", "Code copied");
        announce(`Copied code ${code}`);
      } catch {
        chip.textContent = "Could not copy";
        chip.setAttribute("aria-label", "Could not copy code");
        announce("Could not copy code");
      }
      resetTimer = setTimeout(() => {
        chip.textContent = `Copy ${code}`;
        chip.setAttribute("aria-label", idleLabel);
      }, 1500);
    };
  };
  if (codes.has(key)) show(codes.get(key));
  else {
    api.codeIn(accountId, latest.path, latest.uid).then(
      (code) => { codes.set(key, code || ""); show(code); },
      () => {},
    );
  }
  return chip;
}
