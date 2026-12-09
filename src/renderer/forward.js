import { h, personName } from "./dom.js";
import { forwardDraft, setDraft, hasDraft } from "./compose.js";

const api = window.mail;
const EMAIL_RE = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/;
const MAX_SHOWN = 60;

export function openForward({ account, message, people }) {
  const opener = document.activeElement;
  const chosen = new Map();
  let msg = null;

  const search = h("input", { type: "search", placeholder: "Search people or type an address", "aria-label": "Search people or type an address" });
  const list = h("div", { class: "fwd-list", role: "listbox", "aria-label": "People", "aria-multiselectable": "true" });
  const picked = h("div", { class: "fwd-picked", "aria-live": "polite" });
  const note = h("textarea", { rows: 2, placeholder: "Add a note (optional)", "aria-label": "Note" });
  const status = h("div", { class: "fwd-status", role: "status" });
  const what = h("p", { class: "fwd-what" }, "Opening the mail...");
  const send = h("button", { type: "button", class: "primary", disabled: true, onclick: () => go() }, "Forward");
  const cancel = h("button", { type: "button", onclick: () => close() }, "Cancel");
  const full = h("button", { type: "button", class: "quiet", disabled: true, onclick: () => toWritingPage() }, "Open in the writing page");

  const dialog = h("dialog", { class: "fwd-dialog", "aria-label": "Forward" },
    h("h2", {}, "Forward to"), what, search, picked, list, note, status,
    h("div", { class: "fwd-actions" }, full, cancel, send));

  const own = account.email.toLowerCase();
  const everyone = people.filter((p) => p.address && p.address !== own);

  function drawPicked() {
    picked.replaceChildren(...[...chosen].map(([address, name]) =>
      h("button", { type: "button", class: "fwd-chip", title: `Remove ${address}`, onclick: () => toggle(address, name) }, `${name || address}  Remove`)));
    full.disabled = !msg;
    send.disabled = !chosen.size || !msg;
    send.textContent = chosen.size > 1 ? `Forward to ${chosen.size} people` : "Forward";
  }
  function toggle(address, name) {
    if (chosen.has(address)) chosen.delete(address); else chosen.set(address, name);
    drawPicked();
    drawList();
  }
  function drawList() {
    const q = search.value.trim().toLowerCase();
    const matches = everyone.filter((p) => !q || p.address.includes(q) || (p.name || "").toLowerCase().includes(q)).slice(0, MAX_SHOWN);
    const rows = matches.map((p) => h("button", {
      type: "button", class: `fwd-person${chosen.has(p.address) ? " on" : ""}`, role: "option", "aria-selected": String(chosen.has(p.address)),
      onclick: () => toggle(p.address, p.name),
    }, h("span", { class: "who" }, p.name || p.address), p.name ? h("span", { class: "addr" }, p.address) : null));

    if (EMAIL_RE.test(q) && !everyone.some((p) => p.address === q)) {
      rows.unshift(h("button", { type: "button", class: `fwd-person${chosen.has(q) ? " on" : ""}`, role: "option", "aria-selected": String(chosen.has(q)), onclick: () => { toggle(q, ""); search.value = ""; drawList(); } },
        h("span", { class: "who" }, `Add ${q}`)));
    }
    list.replaceChildren(...(rows.length ? rows : [h("p", { class: "hint" }, "Nobody matches. Type a full address to add it.")]));
  }
  search.addEventListener("input", drawList);
  search.addEventListener("keydown", (e) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    list.querySelector(".fwd-person")?.click();
  });

  let closed = false;
  function close({ restoreFocus = true } = {}) {
    if (closed) return;
    closed = true;
    if (dialog.open) dialog.close();
    dialog.remove();
    if (restoreFocus && opener?.isConnected && typeof opener.focus === "function") opener.focus();
  }
  dialog.addEventListener("cancel", (e) => { e.preventDefault(); if (!going) close(); });
  dialog.addEventListener("close", () => { if (!closed) close(); });

  const draftFor = (address) => {
    const d = forwardDraft(account, msg);
    const words = note.value.trim();
    return { ...d, to: address, body: words ? `${words}\n${d.body}` : d.body.replace(/^\n+/, ""), files: [] };
  };

  function toWritingPage() {
    if (!msg) return;
    if (hasDraft() && !confirm("You have a mail you have not sent. Replace it with this one?")) return;
    setDraft({ ...draftFor([...chosen.keys()].join(", ")) });
    close({ restoreFocus: false });
    location.hash = "#compose";
  }

  let going = false;
  async function go() {
    if (going) return;
    going = true;
    try { await goOnce(); } finally { going = false; }
  }

  async function goOnce() {
    const to = [...chosen.keys()];
    let issues = [];
    try {
      const checks = await Promise.all(to.map((address) => api.problems(draftFor(address))));
      issues = [...new Set(checks.flat())];
    } catch (e) {
      status.replaceChildren(h("div", { class: "bad" }, e.message));
      return;
    }
    if (issues.length) {
      status.replaceChildren(...issues.map((x) => h("div", { class: "bad" }, x)), h("div", {}, "Open it in the writing page to fix this."));
      return;
    }
    const lines = [`Forward "${msg.subject || "(no subject)"}" from ${account.email}?`, "", ...to.map((a) => `To: ${a}`), "", to.length > 1 ? "Each person gets their own copy." : ""];
    if (!confirm(lines.join("\n").trim())) return;
    for (const b of dialog.querySelectorAll("button, input, textarea")) b.disabled = true;
    const results = [];
    for (const address of to) {
      status.textContent = `Forwarding to ${address}...`;
      try {
        try { await api.send(account.id, draftFor(address), { test: false }); }
        catch (e) {
          if (!String(e.message).startsWith("COPY_FAILED:")) throw e;
          await api.send(account.id, draftFor(address), { test: false, skipCopy: true });
        }
        results.push(h("div", { class: "good" }, `Sent to ${address}`));
      } catch (e) {
        results.push(h("div", { class: "bad" }, `Not sent to ${address}: ${e.message}`));
      }
      status.replaceChildren(...results);
    }
    const done = h("button", { type: "button", class: "primary", onclick: () => close() }, "Done");
    dialog.querySelector(".fwd-actions").replaceChildren(done);
    done.focus();
  }

  api.open(account.id, message.path, message.uid, true).then((m) => {
    msg = m;
    const who = m.from?.[0] ? personName(m.from[0], account.email) : "";
    what.textContent = `${m.subject || "(no subject)"}${who ? `, from ${who}` : ""}`;
    if (m.attachments?.length) what.textContent += ". Its files are not passed on; open it in the writing page to attach them.";
    drawPicked();
  }, (e) => { what.textContent = e.message; });

  drawList();
  drawPicked();
  document.body.append(dialog);
  dialog.showModal();
  search.focus();
}
