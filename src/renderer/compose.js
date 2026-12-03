import { h, fileSize } from "./dom.js";
import { formatAddress } from "./address-format.js";
import { attachSuggestions } from "./address-suggest.js";

const api = window.mail;
const PREVIEW_DELAY_MS = 350;
const SERVER_SAVE_MS = 4000;
const LOCAL_KEY = "mail.draft";

const empty = (account) => ({ account, to: "", cc: "", bcc: "", subject: "", format: "letter", title: "", body: "", files: [], inReplyTo: "", references: "", copyId: "", draftId: "" });
const hasWriting = (d) => Boolean(d && (d.to || d.subject || String(d.body || "").trim()));

function keepLocal(d) {
  api.keepDraftLocal(hasWriting(d) ? { ...d, files: [], missing: [...(d.missing || []), ...(d.files || []).map((f) => f.name)] } : null).catch(() => {   });
}
function readLocal() {
  let legacy = null;
  try { legacy = JSON.parse(localStorage.getItem(LOCAL_KEY) || "null"); localStorage.removeItem(LOCAL_KEY); } catch { legacy = null; }
  try {
    const d = api.readDraftSync(legacy);
    return d && typeof d === "object" && typeof d.account === "string" ? { ...empty(d.account), ...d, files: [] } : null;
  } catch { return null; }
}

let draft = readLocal();
const inFlight = new WeakSet();

export function setDraft(d) { draft = { ...empty(d.account), ...d }; keepLocal(draft); }
export const hasDraft = () => hasWriting(draft);
export const currentDraftId = () => draft?.draftId || "";

function dropDraft(d) {
  if (d?.draftId) api.removeDraft(d.account, d.draftId).catch(() => {});
  if (draft === d) draft = null;
  keepLocal(null);
}

const firstName = (p) => (p?.name || "").split(/\s+/)[0] || "";
const hasPrefix = (s, re) => re.test(String(s || "").trim());

export function replyDraft(account, msg, all) {
  const own = account.email;
  const target = msg.replyTo?.[0] || (msg.from?.[0]?.address === own ? msg.to?.[0] : msg.from?.[0]);
  const others = all ? [...(msg.from || []), ...(msg.to || []), ...(msg.cc || [])].filter((p) => p.address !== own && p.address !== target?.address) : [];
  const fmt = (list) => [...new Map(list.map((p) => [p.address, p])).values()].map(formatAddress).join(", ");
  const name = firstName(target);
  return {
    account: account.id,
    to: target ? fmt([target]) : "",
    cc: fmt(others),
    subject: hasPrefix(msg.subject, /^re\s*:/i) ? msg.subject : `Re: ${msg.subject || ""}`,
    format: "letter",
    body: `Hello${name ? ` ${name}` : ""},\n\n\n\nRegards,`,
    inReplyTo: msg.messageId || "",
    references: [...(msg.references || []), msg.messageId].filter(Boolean).join(" "),
  };
}

export function forwardDraft(account, msg) {
  const who = (list) => (list || []).map(formatAddress).join(", ");

  const original = String(msg.text || "").replace(/\[(image|cid):[^\]\n]*\]/gi, "").trim();
  return {
    account: account.id,
    subject: hasPrefix(msg.subject, /^(fwd?|fw)\s*:/i) ? msg.subject : `Fwd: ${msg.subject || ""}`,
    format: "letter",
    body: `\n\n## Forwarded message\n\nFrom: ${who(msg.from)}\nDate: ${new Date(msg.date).toLocaleString("en-GB")}\nSubject: ${msg.subject || ""}\nTo: ${who(msg.to)}\n\n${original}`,
  };
}

export function composePage(ctx) {

  if (!draft || !ctx.accounts.some((a) => a.id === draft.account)) draft = empty((ctx.currentAccount?.() || ctx.accounts[0]).id);
  const d = draft;
  const field = (label, input) => h("label", {}, h("span", {}, label), input);
  const input = (key, props = {}) => {
    const { multiline, ...rest } = props;
    const el = h(multiline ? "textarea" : "input", { ...rest, value: d[key] ?? "" });
    el.addEventListener("input", () => { d[key] = el.value; changed(); });
    return el;
  };

  const frame = h("iframe", { class: "previewframe", title: "Preview", sandbox: "allow-scripts allow-popups allow-popups-to-escape-sandbox" });
  const frameBox = h("div", { class: "previewbox computer" }, frame);
  const previewNote = h("p", { class: "note preview-note" });
  const status = h("div", { class: "status" });
  const fileList = h("div", { class: "files" });

  const accountSelect = h("select", { onchange: (e) => moveAccount(e.target.value) },
    ...ctx.accounts.map((a) => h("option", { value: a.id, selected: a.id === d.account }, `${a.name} <${a.email}>`)));
  const titleRow = field("Headline (a / starts a new line)", input("title", { placeholder: "Junior Level / Designer / application" }));
  const formatButtons = h("div", { class: "seg" },
    h("button", { type: "button", "data-f": "letter", onclick: () => setFormat("letter") }, "Letter"),
    h("button", { type: "button", "data-f": "poster", onclick: () => setFormat("poster") }, "Poster"));
  function setFormat(f) {
    d.format = f;
    titleRow.hidden = f !== "poster";
    for (const b of formatButtons.querySelectorAll("button")) b.classList.toggle("on", b.dataset.f === f);
    changed();
  }
  const templateSelect = h("select", { class: "template-pick", onchange: (e) => useTemplate(e.target.value) },
    h("option", { value: "" }, "Start from a template..."),
    ...ctx.templates.map((t) => h("option", { value: t.id }, t.name)));
  const toInput = input("to", { placeholder: "Type a name or address" });
  const ccInput = input("cc", { placeholder: "Optional" });
  const bccInput = input("bcc", { placeholder: "Optional, hidden from the others" });
  const copies = h("div", { class: "row" }, field("Cc", ccInput), field("Bcc", bccInput));

  let people = [];
  const loadPeople = () => api.people(d.account).then((p) => { people = p; }, () => { people = []; });
  loadPeople();
  const own = () => ctx.accounts.find((a) => a.id === d.account)?.email || "";
  for (const [key, el] of [["to", toInput], ["cc", ccInput], ["bcc", bccInput]]) {
    attachSuggestions(el, () => people, own(), (value) => { d[key] = value; changed(); });
  }
  copies.hidden = !(d.cc || d.bcc);
  const body = input("body", { multiline: true, rows: 14, spellcheck: "true", placeholder: "Write here. A blank line starts a new paragraph." });

  function useTemplate(id) {
    const t = ctx.templates.find((x) => x.id === id);
    templateSelect.value = "";
    if (!t) return;
    if (d.body.trim() && !confirm(`Replace what you have written with the "${t.name}" template?`)) return;
    Object.assign(d, { format: t.format, title: t.title, subject: t.subject || d.subject, body: t.body });
    keepLocal(d);
    composeRoot.replaceWith(composePage(ctx));
  }

  function drawFiles() {
    fileList.replaceChildren(...d.files.map((f, i) => h("span", { class: "file" },
      h("span", { class: "name" }, f.name), h("span", { class: "size" }, fileSize(f.size)),
      h("button", { type: "button", class: "quiet", title: "Remove this file", onclick: () => { d.files = d.files.filter((_, k) => k !== i); drawFiles(); keepLocal(d); } }, "Remove"))),
      ...(d.missing || []).map((name, i) => h("span", { class: "file" },
        h("span", { class: "name" }, name), h("span", { class: "size" }, "attach again"),
        h("button", { type: "button", class: "quiet", title: "Send without this file", onclick: () => { d.missing = d.missing.filter((_, k) => k !== i); drawFiles(); keepLocal(d); } }, "Remove"))));
  }

  let timer = null, seq = 0;
  function schedule() { clearTimeout(timer); timer = setTimeout(refresh, PREVIEW_DELAY_MS); }

  const savedNote = h("p", { class: "note draft-note" });
  let saveTimer = null, saving = null, dirty = false;
  function changed() { keepLocal(d); schedule(); saveSoon(); }
  function saveSoon() { dirty = true; clearTimeout(saveTimer); saveTimer = setTimeout(saveNow, SERVER_SAVE_MS); }
  function stopSaving() { clearTimeout(saveTimer); dirty = false; }
  async function saveNow() {
    clearTimeout(saveTimer);
    if (!dirty || !hasWriting(d) || draft !== d) return;
    if (saving) { await saving.catch(() => {}); return saveNow(); }
    dirty = false;
    savedNote.textContent = "Saving the draft...";
    saving = api.saveDraft(d.account, { ...d, files: [] });
    try {
      const r = await saving;
      if (draft !== d) { api.removeDraft(d.account, r.draftId).catch(() => {}); return; }
      d.draftId = r.draftId;
      if (d.replaces) {
        const old = d.replaces;
        d.replaces = null;
        api.move(d.account, old.path, [old.uid], "trash").catch(() => {});
      }
      keepLocal(d);
      savedNote.textContent = `Draft saved in ${r.savedIn} at ${new Date().toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" })}.`;
    } catch (e) {
      dirty = true;
      savedNote.textContent = `The draft is kept on this computer, but could not be saved in Drafts (${e.message}).`;
    } finally { saving = null; }
  }

  function moveAccount(id) {
    if (d.draftId) api.removeDraft(d.account, d.draftId).catch(() => {});
    d.account = id;
    d.draftId = "";
    d.replaces = null;
    loadPeople();
    changed();
  }

  window.addEventListener("hashchange", () => { if (dirty) saveNow(); }, { once: true });
  async function refresh() {
    const mine = ++seq;
    try {
      const r = await api.preview(d.account, d);
      if (mine !== seq) return;
      frame.src = r.url;
      if (r.copyId) d.copyId = r.copyId;
      previewNote.textContent = [
        `Brand kit: ${r.kitName}.`,
        r.browserCopy ? `Browser copy: ${r.browserUrl.replace(/^https?:\/\//, "")} (put online when you press Send).` : "",
        r.leftovers.length ? `Still to write: ${r.leftovers.join("  ")}` : "",
      ].filter(Boolean).join(" ");
    } catch (e) { if (mine === seq) previewNote.textContent = e.message; }
  }

  const busy = (on, text) => {
    for (const b of composeRoot.querySelectorAll(".compose-actions button")) b.disabled = on;
    if (text !== undefined) status.replaceChildren(text);
  };

  async function send(test) {
    if (inFlight.has(d)) { status.replaceChildren("This mail is already being sent."); return; }
    inFlight.add(d);
    try { await sendNow(test); } finally { inFlight.delete(d); }
  }

  async function sendNow(test) {
    if (d.missing?.length) { status.replaceChildren(h("div", { class: "bad" }, `Attach these again or remove them first: ${d.missing.join(", ")}`)); return; }
    const acc = ctx.accounts.find((a) => a.id === d.account);
    const issues = await api.problems(test ? { ...d, to: acc.email, cc: "", bcc: "" } : d);
    if (issues.length) { status.replaceChildren(...issues.map((x) => h("div", { class: "bad" }, x))); return; }
    const lines = test
      ? [`Send a test copy to ${acc.email} only?`, `Subject: [TEST] ${d.subject}`]
      : [`Send this mail from ${acc.email}?`, "", `To: ${d.to}`, d.cc && `Cc: ${d.cc}`, d.bcc && `Bcc: ${d.bcc}`, `Subject: ${d.subject}`, d.files.length > 0 && `Files: ${d.files.map((f) => f.name).join(", ")}`];
    if (!confirm(lines.filter((x) => x !== false && x !== undefined).join("\n"))) return;
    busy(true, test ? "Sending the test..." : "Sending...");
    if (!test) stopSaving();
    const payload = { ...d, files: d.files.map((f) => f.path) };
    try {
      let r;
      try { r = await api.send(d.account, payload, { test }); }
      catch (e) {
        if (!String(e.message).startsWith("COPY_FAILED:")) throw e;
        if (!confirm(`${e.message.slice(12)}\n\nSend it without the browser copy?`)) { busy(false, ""); return; }
        r = await api.send(d.account, payload, { test, skipCopy: true });
      }
      if (test) { busy(false, h("div", { class: "good" }, `Test sent to ${acc.email}.`)); return; }
      stopSaving();
      if (draft === d) {
        draft = null;
        keepLocal(null);
      }
      composeRoot.replaceChildren(h("div", { class: "page sent-page" },
        h("h1", {}, "Sent"),
        h("p", { class: "lead" }, `Sent to ${r.to.join(", ")}.${r.savedIn ? ` A copy is in ${r.savedIn}.` : ""}`),
        r.browserUrl ? h("p", {}, "Browser copy: ", h("a", { href: r.browserUrl, target: "_blank" }, r.browserUrl)) : null,
        r.warning ? h("p", { class: "bad" }, r.warning) : null,
        h("div", { class: "actions" }, h("button", { class: "primary", onclick: () => (location.hash = "#inbox") }, "Back to the inbox"), h("button", { onclick: () => (location.hash = "#compose") }, "Write another"))));
    } catch (e) {
      busy(false, h("div", { class: "bad" }, e.message));
      if (draft === d) saveSoon();
      else alert(`Your mail "${d.subject}" was not sent: ${e.message}`);
    }
  }

  function size(e, which) {
    frameBox.className = `previewbox ${which}`;
    for (const b of e.target.parentElement.children) b.classList.toggle("on", b === e.target);
  }

  const composeRoot = h("div", { class: "compose" },
    h("section", { class: "compose-form" },
      h("div", { class: "list-head" }, h("h1", {}, d.inReplyTo ? "Reply" : "Write"), templateSelect),
      ctx.accounts.length > 1 ? field("From", accountSelect) : null,
      field("To", toInput),
      copies.hidden ? h("button", { type: "button", class: "quiet add-copies", onclick: (e) => { copies.hidden = false; e.target.remove(); } }, "Add Cc or Bcc") : null,
      copies,
      field("Subject", input("subject")),
      h("div", { class: "format-row" }, h("span", { class: "field-label" }, "Format"), formatButtons),
      titleRow,
      field("Message", body),
      h("details", { class: "marks" },
        h("summary", {}, "Formatting"),
        h("ul", {},
          h("li", {}, "[words](https://address) makes a link."),
          h("li", {}, "## Label starts a small section label."),
          h("li", {}, "Lines starting with - become a list."),
          h("li", {}, "Poster only: ### Title starts a new card, #### Heading a smaller heading, and a line with just ### ends the last card."),
          h("li", {}, "Anything in [square brackets] must be replaced before the mail can be sent."))),

      h("div", { class: "actions compose-actions" },
        h("button", { class: "primary", onclick: () => send(false) }, "Send"),
        h("button", { class: "danger", onclick: () => { if (!hasDraft() || confirm("Throw this draft away?")) { stopSaving(); dropDraft(d); location.hash = "#inbox"; } } }, "Discard"),
        h("button", { type: "button", class: "attach-button", onclick: async () => {
          const picked = await api.pickFiles();
          d.files = [...d.files, ...picked];
          d.missing = (d.missing || []).filter((name) => !picked.some((f) => f.name === name));
          drawFiles();
          keepLocal(d);
        } }, "Attach files")),
      fileList,
      savedNote,
      status),
    h("section", { class: "compose-preview" },
      h("div", { class: "list-head" }, h("h2", {}, "Preview"),
        h("div", { class: "seg" },
          h("button", { type: "button", class: "on", onclick: (e) => size(e, "computer") }, "Computer"),
          h("button", { type: "button", onclick: (e) => size(e, "phone") }, "Phone"))),
      previewNote,
      frameBox));

  setFormat(d.format);
  drawFiles();

  if (d.draftId || d.replaces) stopSaving();
  return composeRoot;
}
