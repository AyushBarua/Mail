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

export function codeChip(t, { byMe, folderPath, accountId }) {
  const latest = [...t.messages].reverse().find((m) => !byMe(m) && m.path === folderPath);
  if (!latest || !CODE_SUBJECT_RE.test(latest.subject || t.subject || "")) return null;
  const key = `${accountId}|${latest.path}|${latest.uid}`;
  const chip = h("span", { class: "chip code", role: "button", tabindex: "0", hidden: true, title: "Copy the code" });
  const show = (code) => {
    if (!code) return;
    chip.textContent = `Copy ${code}`;
    chip.hidden = false;
    const copy = async (e) => {
      e.stopPropagation();
      e.preventDefault();
      try { await navigator.clipboard.writeText(code); chip.textContent = "Copied"; }
      catch { chip.textContent = "Could not copy"; }
      setTimeout(() => { chip.textContent = `Copy ${code}`; }, 1500);
    };
    chip.onclick = copy;
    chip.onkeydown = (e) => { if (e.key === "Enter" || e.key === " ") copy(e); };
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
