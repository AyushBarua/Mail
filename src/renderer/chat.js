import { h, personName, fileSize } from "./dom.js";
import { formatAddress } from "./address-format.js";
import { replyDraft } from "./compose.js";
import { icon } from "./icons.js";
import { attachMentions } from "./mention.js";

const DOUBLE_CLICK_MS = 400;

const api = window.mail;

const CLAMP_CHARS = 900, CLAMP_LINES = 16;

const LOAD_AHEAD_PX = 800;
const PREVIEW_DELAY_MS = 350;
const REPLY_MAX_PX = 260;
const LINK_RE = /\bhttps?:\/\/[^\s<>"'()]+[^\s<>"'().,;:!?]/g;

function replyIcon() {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  for (const [k, v] of Object.entries({ class: "ic", viewBox: "0 0 24 24", "aria-hidden": "true", fill: "none", stroke: "currentColor", "stroke-width": "1.8", "stroke-linecap": "round", "stroke-linejoin": "round" })) svg.setAttribute(k, v);
  for (const d of ["M10 6l-6 6 6 6", "M4 12h10a6 6 0 0 1 6 6v1"]) {
    const p = document.createElementNS(ns, "path");
    p.setAttribute("d", d);
    svg.append(p);
  }
  return svg;
}

const isMine = (from, own) => {
  const me = String(own || "").toLowerCase();
  return Boolean(me && Array.isArray(from) && from.length > 0 && from.every((p) => String(p?.address || "").toLowerCase() === me));
};

export function chatRow(m, ctx) {
  const mine = isMine(m.from, ctx.own);
  const who = m.from.map((p) => personName(p, ctx.own)).join(", ") || "(unknown sender)";
  const content = h("div", { class: "chat-content" }, h("div", { class: "bubble loading", "aria-label": "Opening" }, h("span"), h("span"), h("span")));
  const row = h("article", { class: `chat-row ${mine ? "mine" : "theirs"}`, "aria-label": `${mine ? "You" : who}, ${timeText(m.date)}` },
    h("div", { class: "chat-meta" },
      mine ? null : h("span", { class: "who" }, who),
      h("time", { datetime: m.date, title: new Date(m.date).toLocaleString("en-GB") }, timeText(m.date)),

      ctx.showSubjects && m.subject ? h("span", { class: "tag subject-tag" }, m.subject) : null,
      m.path !== ctx.folderPath && !mine ? h("span", { class: "tag" }, `In ${m.path}`) : null),

    h("div", { class: "chat-body" }, content,
      !mine && ctx.onReply ? h("button", { type: "button", class: "reply-button", title: "Reply", "aria-label": "Reply to this mail", onclick: () => ctx.onReply(m, true) }, replyIcon()) : null,
      ctx.onForward ? h("button", { type: "button", class: "forward-button", title: "Forward", "aria-label": "Forward this mail", onclick: () => ctx.onForward(m) }, icon("forward")) : null));

  let single = null;
  const aside = "a, button, input, textarea, iframe, .bubble-quoted, .mail-warning, .pictures, .mail-kind, .reply-ref-wrap, .files, .smart-row";
  if (!mine && ctx.onReply) {
    content.classList.add("can-reply");
    content.replyNow = () => { clearTimeout(single); single = setTimeout(() => { if (ctx.isActive()) ctx.onReply(m, true); }, DOUBLE_CLICK_MS); };
    content.addEventListener("click", (e) => {
      if (e.detail > 1 || e.target.closest(aside) || String(window.getSelection?.() || "").trim()) return;
      content.replyNow();
    });
  }
  if (ctx.onForward) {
    content.forwardNow = () => { clearTimeout(single); window.getSelection?.()?.removeAllRanges(); if (ctx.isActive()) ctx.onForward(m); };
    content.addEventListener("dblclick", (e) => { if (!e.target.closest(aside)) content.forwardNow(); });
  }
  row.chatDate = m.date;
  row.messageId = m.messageId || "";
  row.mailKey = m.key || "";
  row.summary = m;
  row.load = () => {
    if (row.loaded) return;
    row.loaded = true;
    fill(m, mine, content, ctx);
  };
  return row;
}

async function fill(m, mine, content, ctx) {
  try {
    const msg = await api.open(ctx.accountId, m.path, m.uid, m.path !== ctx.folderPath);
    if (!ctx.isActive()) return;

    const spoofed = mine && isFlagged(msg);
    if (spoofed) content.closest(".chat-row").classList.replace("mine", "theirs");

    const onlyFiles = msg.blank && msg.attachments.length && !isFlagged(msg);
    const ref = kindOf(m, msg, ctx);
    const parts = onlyFiles ? [] : mine && !spoofed ? bubbleParts(msg, mine, !ref) : [designedCard(msg)];
    content.closest(".chat-row").firstLine = String(msg.fresh || msg.text || "").replace(/\s+/g, " ").trim().slice(0, 120);
    content.replaceChildren(ref, ...parts, files(msg) || "", smartRow(msg) || "");
    if (msg.quotedFrom) ctx.onQuoted(msg.quotedFrom, m);
  } catch (e) {
    if (!ctx.isActive()) return;
    content.replaceChildren(h("div", { class: "bubble problem" }, h("p", {}, e.message),
      h("button", { class: "link-button", onclick: () => fill(m, mine, content, ctx) }, "Try again")));
  }
  ctx.onLoaded();
}

function kindOf(m, msg, ctx) {
  if (!ctx.lookup) return "";
  const answered = m.inReplyTo || m.references?.at(-1) || "";
  if (!answered) return "";
  const row = ctx.lookup(answered);
  const them = row?.summary;

  const q = them ? null : msg.quotedFrom;
  const quotedWho = String(q?.who || "").toLowerCase();
  const quotedMe = Boolean(q) && ((ctx.own && quotedWho.includes(ctx.own))
    || (ctx.ownName && quotedWho.replace(/<[^>]*>/, "").trim() === ctx.ownName.trim().toLowerCase()));
  const who = them
    ? (isMine(them.from, ctx.own) ? "you" : them.from[0] ? personName(them.from[0], ctx.own) : "them")
    : q ? (quotedMe ? "you" : String(q.who || "").replace(/<[^>]*>/, "").trim()) : "";
  const line = row?.firstLine || them?.subject || String(q?.text || "").replace(/\s+/g, " ").trim().slice(0, 120) || m.subject || "an earlier mail";
  const label = who ? `Replied to ${who}` : "Replied";
  const head = [h("span", { class: "kind-label" }, label), h("span", { class: "kind-line" }, line)];

  const find = () => ctx.lookup(answered) || ctx.lookupQuote?.(q || { text: row?.firstLine || "" }) || null;
  const full = msg.quoted ? h("div", { class: "bubble-quoted ref-quoted" }, ...linked(msg.quoted)) : null;
  if (full) full.hidden = true;
  const ref = h("button", { class: "mail-kind reply-ref", type: "button", title: "Go to the mail it answers", onclick: () => {
    const target = find();
    if (target) { ctx.goTo(target); return; }
    if (full) full.hidden = !full.hidden;
  } }, ...head);
  return full ? h("div", { class: "reply-ref-wrap" }, ref, full) : ref;
}

function bubbleParts(msg, mine, showQuoted = true) {
  const words = msg.fresh || (msg.quoted ? "" : String(msg.text || "").trim());

  if (!words && !msg.quoted) return msg.attachments.length ? [] : [designedCard(msg)];
  const bubble = h("div", { class: "bubble" }, h("div", { class: "bubble-text" }, ...linked(words || "(no new text, only the quoted mail)")));
  const tools = h("div", { class: "bubble-tools" });
  if (words.length > CLAMP_CHARS || words.split("\n").length > CLAMP_LINES) {
    bubble.classList.add("clamped");
    tools.append(toggleButton("Read all", "Show less", (open) => bubble.classList.toggle("clamped", !open)));
  }
  if (msg.quoted && showQuoted) {
    const quoted = h("div", { class: "bubble-quoted" }, ...linked(msg.quoted));
    quoted.hidden = true;
    bubble.append(quoted);
    tools.append(toggleButton("Show quoted text", "Hide quoted text", (open) => { quoted.hidden = !open; }));
  }
  const out = [bubble];
  if (mine) {
    const holder = h("div", { class: "as-received" });
    holder.hidden = true;
    tools.append(toggleButton("Preview", "Hide preview", (open) => {
      holder.hidden = !open;
      if (open && !holder.firstChild) holder.append(h("p", { class: "hint" }, "How they received it"), mailFrame(msg));
    }));
    out.push(holder);
  }

  if (words) tools.append(copyButton(words));
  if (tools.childElementCount) bubble.append(tools);
  return out;
}

const shortWhen = (e) => {
  const d = new Date(e.start);
  const day = d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
  return e.allDay ? day : `${day}, ${d.toLocaleTimeString("en-US", { hour: "numeric", minute: d.getMinutes() ? "2-digit" : undefined }).toLowerCase()}`;
};

function smartRow(msg) {
  if (isFlagged(msg)) return null;
  const s = msg.smart;
  if (!s || (!s.code && !s.events?.length && !s.links?.length)) return null;
  const chips = [];
  if (s.code) {
    const b = h("button", { type: "button", class: "smart-chip code-chip", title: "Copy this code" }, h("span", { class: "chip-label" }, "Copy code"), h("span", { class: "chip-value" }, s.code));
    b.addEventListener("click", async () => {
      try { await navigator.clipboard.writeText(s.code); b.firstChild.textContent = "Copied"; }
      catch { b.firstChild.textContent = "Could not copy"; }
      setTimeout(() => { b.firstChild.textContent = "Copy code"; }, COPIED_MS);
    });
    chips.push(b);
  }
  for (const e of s.events || []) {

    const sender = msg.from?.[0] ? msg.from[0].name || msg.from[0].address : "";
    const notes = [e.sentence || `"${e.words}"`, "", [sender && `From ${sender}`, msg.subject && `in "${msg.subject}"`].filter(Boolean).join(", ")].join("\n");
    chips.push(h("button", { type: "button", class: "smart-chip", title: `Add to calendar: ${e.title}`,
      onclick: () => api.addToCalendar(e, notes).catch((err) => alert(err.message)) },
      icon("calendar"), h("span", { class: "chip-label" }, "Add to calendar"), h("span", { class: "chip-value" }, shortWhen(e))));
  }
  for (const l of s.links || []) {
    chips.push(h("button", { type: "button", class: "smart-chip", title: l.url, onclick: () => api.openMeeting(l.url).catch((err) => alert(err.message)) },
      icon("video"), h("span", { class: "chip-label" }, l.label)));
  }
  return h("div", { class: "smart-row" }, ...chips);
}

const COPIED_MS = 1500;
function copyButton(text) {
  const b = h("button", { type: "button", class: "link-button", title: "Copy the text of this mail" }, "Copy");
  b.addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(text); b.textContent = "Copied"; }
    catch { b.textContent = "Could not copy"; }
    setTimeout(() => { b.textContent = "Copy"; }, COPIED_MS);
  });
  return b;
}

const isFlagged = (msg) => msg.sender === "fail" || Boolean(msg.warnings?.length);

function warningBanner(msg, frame) {
  if (!isFlagged(msg)) return null;
  const reasons = msg.warnings?.length ? msg.warnings : ["The sender could not prove this mail really comes from them."];
  const turnOn = h("button", { type: "button", class: "quiet", onclick: () => {
    frame.setAttribute("sandbox", FRAME_SANDBOX);
    frame.src = frame.src;
    turnOn.replaceWith(h("span", { class: "hint" }, "Links are on for this mail."));
  } }, "Turn links on");
  return h("div", { class: "mail-warning", role: "alert" },
    h("strong", {}, "This mail may not be what it says"),
    h("ul", {}, ...reasons.map((r) => h("li", {}, r))),
    h("p", {}, "Its links are turned off and its pictures are not loaded. Do not type a password or pay anything from it."),
    turnOn);
}

function designedCard(msg) {
  const frame = mailFrame(msg, !isFlagged(msg));
  const banner = msg.remoteCount
    ? h("div", { class: "pictures" },
        h("span", {}, msg.sender === "pass"
          ? "Pictures from the internet are hidden, so the sender cannot tell when you open this. Once shown, this sender's pictures always show."
          : "Pictures from the internet are hidden, so the sender cannot tell when you open this."),
        h("button", { class: "quiet", onclick: async (e) => {
          try { frame.src = await api.showPictures(msg.docId); e.target.closest(".pictures").remove(); }
          catch (err) { alert(err.message); }
        } }, msg.sender === "pass" ? "Show pictures from this sender" : "Show pictures in this mail"))
    : null;
  return h("div", { class: "chat-card" }, warningBanner(msg, frame), banner, frame);
}

const FRAME_SANDBOX = "allow-scripts allow-popups allow-popups-to-escape-sandbox";

function mailFrame(msg, links = true) {
  return h("iframe", {
    class: "mailframe", src: msg.url, title: `Mail: ${msg.subject || "no subject"}`,
    sandbox: links ? FRAME_SANDBOX : "allow-scripts", referrerpolicy: "no-referrer", scrolling: "no",
  });
}

function riskLine(a, sender) {
  const risk = a.risk || {};
  if (risk.trick) return h("span", { class: "risk bad" }, `Name hides its real type`);
  if (!risk.label) return null;
  const from = sender === "pass" ? ", from a verified sender" : sender === "fail" ? ", sender failed the check" : ", sender not verified";
  return h("span", { class: sender === "pass" ? "risk" : "risk bad" }, risk.label + from);
}

const SAVED_NOTE_MS = 6000;
function showSaved(button, result) {
  if (!result) return;
  button.querySelector(".saved-note")?.remove();
  const note = h("span", { class: "saved-note" }, result.scan === "clean" ? "Saved, checked by Windows Security" : "Saved, but Windows Security could not check it");
  button.append(note);
  setTimeout(() => note.remove(), SAVED_NOTE_MS);
}

function files(msg) {
  if (!msg.attachments.length) return null;
  return h("div", { class: "files" }, ...msg.attachments.map((a) => {
    const button = h("button", { class: "file download", title: "Save this file", "aria-label": `Download ${a.filename}, ${fileSize(a.size)}` },
      icon("clip"), h("span", { class: "name" }, a.filename), h("span", { class: "size" }, fileSize(a.size)), icon("download"), riskLine(a, msg.sender) || "");
    button.addEventListener("click", async () => {
      button.disabled = true;
      try { showSaved(button, await api.saveAttachment(msg.docId, a.index)); }
      catch (err) { alert(err.message); }
      finally { button.disabled = false; }
    });
    return button;
  }));
}

function toggleButton(closedLabel, openLabel, onToggle) {
  const b = h("button", { type: "button", class: "link-button", "aria-expanded": "false" }, closedLabel);
  b.addEventListener("click", () => {
    const open = b.getAttribute("aria-expanded") !== "true";
    b.setAttribute("aria-expanded", String(open));
    b.textContent = open ? openLabel : closedLabel;
    onToggle(open);
  });
  return b;
}

function linked(text) {
  const s = String(text);
  const out = [];
  let at = 0;
  for (const m of s.matchAll(LINK_RE)) {
    if (m.index > at) out.push(s.slice(at, m.index));
    out.push(h("a", { href: m[0], target: "_blank", rel: "noopener noreferrer" }, m[0]));
    at = m.index + m[0].length;
  }
  if (at < s.length) out.push(s.slice(at));
  return out;
}

export function recoveredRow(q, quoting, ctx) {
  const date = q.date || new Date(Date.parse(quoting.date) - 1000).toISOString();
  const quoter = quoting.from[0]?.name || quoting.from[0]?.address || "their";
  const bubble = h("div", { class: "bubble" }, h("div", { class: "bubble-text" }, ...linked(q.text || "(no text)")));
  const tools = h("div", { class: "bubble-tools" });
  const holder = h("div", { class: "as-received" });
  holder.hidden = true;
  tools.append(toggleButton("Preview", "Hide preview", async (open) => {
    holder.hidden = !open;
    if (!open || holder.firstChild) return;
    try {
      const r = await api.preview(ctx.accountId, { account: ctx.accountId, to: "", subject: quoting.subject || "", format: "letter", body: q.text });
      if (!ctx.isActive()) return;
      holder.append(h("p", { class: "hint" }, `In your theme (${r.kitName}), rebuilt from the quote`),
        h("iframe", { class: "previewframe", src: r.url, title: "Preview", sandbox: "allow-scripts allow-popups allow-popups-to-escape-sandbox", scrolling: "no" }));
    } catch (e) { holder.append(h("p", { class: "bad" }, e.message)); }
  }));
  if (q.browserCopy) tools.append(h("a", { class: "link-button", href: q.browserCopy, target: "_blank", rel: "noopener noreferrer" }, "Open the browser copy"));
  bubble.append(tools);
  const row = h("article", { class: "chat-row mine recovered", "aria-label": `You, ${timeText(date)}, recovered from ${quoter}'s reply` },
    h("div", { class: "chat-meta" },
      h("time", { datetime: date, title: new Date(date).toLocaleString("en-GB") }, timeText(date)),
      h("span", { class: "tag", title: "This mail has no copy in your Sent folder, it was sent from another program. Its words come from the quote in the reply." }, `From ${quoter}'s quote`)),
    h("div", { class: "chat-content" }, bubble, holder));
  row.chatDate = date;
  row.firstLine = String(q.text || "").replace(/\s+/g, " ").trim().slice(0, 120);
  row.loaded = true;
  row.load = () => {};
  return row;
}

export function layoutLog(log, rows) {
  const dividers = log.dividers || (log.dividers = new Map());
  const sorted = [...rows].sort((a, b) => Date.parse(a.chatDate) - Date.parse(b.chatDate));
  const kids = [];
  let day = "";
  for (const row of sorted) {
    const d = new Date(row.chatDate).toDateString();
    if (d !== day) {
      day = d;
      if (!dividers.has(d)) dividers.set(d, h("div", { class: "day", role: "separator" }, dayText(row.chatDate)));
      kids.push(dividers.get(d));
    }
    kids.push(row);
  }
  kids.forEach((kid, i) => { if (log.children[i] !== kid) log.insertBefore(kid, log.children[i] || null); });
  while (log.children.length > kids.length) log.lastElementChild.remove();
}

export function loadWhenNear(rows, scroller) {
  const watcher = new IntersectionObserver((entries) => {
    for (const e of entries) if (e.isIntersecting) { e.target.load(); watcher.unobserve(e.target); }
  }, { root: scroller, rootMargin: `${LOAD_AHEAD_PX}px 0px` });
  for (const row of rows) watcher.observe(row);
  return watcher;
}

function dayText(iso) {
  const d = new Date(iso), now = new Date();
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (d.toDateString() === now.toDateString()) return "Today";
  if (d.toDateString() === yesterday.toDateString()) return "Yesterday";
  return d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", ...(d.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }) });
}

const timeText = (iso) => new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

const REPLIES_KEY = "mail.replies";
const MAX_KEPT_REPLIES = 50;
function keptReplies() {
  try { const o = JSON.parse(localStorage.getItem(REPLIES_KEY) || "{}"); return o && typeof o === "object" ? o : {}; } catch { return {}; }
}
function keepReply(key, text) {
  const { [key]: _old, ...rest } = keptReplies();
  const next = text.trim() ? { ...rest, [key]: { text, at: Date.now() } } : rest;
  const newest = Object.entries(next).sort((a, b) => b[1].at - a[1].at).slice(0, MAX_KEPT_REPLIES);
  try { localStorage.setItem(REPLIES_KEY, JSON.stringify(Object.fromEntries(newest))); } catch {   }
}

export function replyBox(ctx) {
  let all = false, msg = null, replying = false;
  let files = [];
  const fileList = h("div", { class: "reply-files" });
  let added = [];
  const peopleRow = h("div", { class: "reply-people", "aria-label": "Added with @" });
  const suggestRow = h("div", { class: "reply-suggest", role: "group", "aria-label": "Suggested replies" });
  let suggestions = [], suggestFor = null;
  let people = [];
  api.people(ctx.account.id).then((p) => { people = p; }, () => { people = []; });
  const person = ctx.person?.address ? ctx.person : null;
  const personText = person ? formatAddress(person) : "";
  const replyKey = `${ctx.account.id}|${person ? `chat:${person.address}` : `${ctx.target?.path}|${ctx.target?.uid}`}`;
  const toLine = h("span", { class: "reply-to" });
  const subjectInput = h("input", { type: "text", class: "reply-subject", placeholder: "Subject", "aria-label": "Subject", maxlength: "300" });
  const area = h("textarea", { rows: 1, spellcheck: "true", placeholder: "Write a new mail", "aria-label": "Message", "aria-keyshortcuts": "Control+Enter" });
  const status = h("div", { class: "reply-status", role: "status" });
  const previewBox = h("div", { class: "reply-preview", "aria-label": "Preview of the reply" });
  previewBox.hidden = true;
  const sendButton = h("button", { class: "send-round", type: "button", disabled: true, title: "Send (Ctrl+Enter)", "aria-label": "Send", onclick: () => send() }, icon("send"));
  const previewButton = h("button", { class: "tool-round", type: "button", disabled: true, title: "Preview", "aria-label": "Preview", "aria-pressed": "false", onclick: () => togglePreview() }, icon("eye"));
  const allSwitch = h("div", { class: "seg", role: "group", "aria-label": "Reply to" },
    h("button", { type: "button", class: "on", "aria-pressed": "true", onclick: (e) => pick(e, false) }, "Reply"),
    h("button", { type: "button", "aria-pressed": "false", onclick: (e) => pick(e, true) }, "Reply all"));
  const head = h("div", { class: "reply-head" }, allSwitch, toLine);

  function syncAllSwitch() {
    for (const [i, b] of [...allSwitch.querySelectorAll("button")].entries()) {
      const on = i === (all ? 1 : 0);
      b.classList.toggle("on", on);
      b.setAttribute("aria-pressed", String(on));
    }
  }

  let copyId = "";
  const fmt = formatAddress;
  const join = (...parts) => parts.filter(Boolean).join(", ");
  const extraCc = () => added.filter((p) => !p.hidden).map(fmt).join(", ");
  const extraBcc = () => added.filter((p) => p.hidden).map(fmt).join(", ");
  const baseDraft = () => (replying && msg
    ? { ...replyDraft(ctx.account, msg, all), body: area.value.trim(), copyId }
    : { account: ctx.account.id, to: personText, cc: "", bcc: "", subject: subjectInput.value.trim(), format: "letter", title: "", body: area.value.trim(), inReplyTo: "", references: "", copyId });
  const draft = () => { const d = baseDraft(); return { ...d, cc: join(d.cc, extraCc()), bcc: join(d.bcc, extraBcc()) }; };
  const ready = () => (replying ? Boolean(msg) : Boolean(person));
  function showTo() {
    allSwitch.hidden = !replying;
    subjectInput.hidden = replying;
    area.placeholder = `${replying ? "Write a reply" : "Write a new mail"}. Type @ to add someone`;

    toLine.hidden = !(replying && all) && !(!replying && !person);
    head.hidden = allSwitch.hidden && toLine.hidden;
    if (!replying && !person) { toLine.textContent = "Pick Reply on a mail to answer it."; return; }
    if (!replying || !msg) { toLine.textContent = ""; return; }
    const d = draft();
    toLine.textContent = `To ${[d.to, d.cc].filter(Boolean).join(", ") || "(nobody)"}`;
  }
  function pick(_e, value) {
    all = value;
    syncAllSwitch();
    showTo();
    if (!previewBox.hidden) refreshPreview();
  }

  function grow() {
    area.style.height = "auto";
    area.style.height = `${Math.min(area.scrollHeight, REPLY_MAX_PX)}px`;
    const empty = !area.value.trim() && !files.length;
    suggestRow.hidden = !suggestions.length || Boolean(area.value.trim());
    sendButton.disabled = empty || !ready();
    previewButton.disabled = empty || !ready();
    if (empty && !previewBox.hidden) togglePreview(false);
  }
  area.value = keptReplies()[replyKey]?.text || "";
  area.addEventListener("input", () => { keepReply(replyKey, area.value); grow(); if (!previewBox.hidden) schedulePreview(); });
  subjectInput.addEventListener("input", () => { if (!previewBox.hidden) schedulePreview(); });
  subjectInput.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); area.focus(); } });
  area.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); if (!sendButton.disabled) send(); }
  });

  let timer = null, seq = 0;
  const schedulePreview = () => { clearTimeout(timer); timer = setTimeout(refreshPreview, PREVIEW_DELAY_MS); };
  async function refreshPreview() {
    if (!ready()) return;
    const mine = ++seq;
    try {
      const r = await api.preview(ctx.account.id, draft());
      if (mine !== seq || !ctx.isActive()) return;
      if (r.copyId) copyId = r.copyId;
      let frame = previewBox.querySelector("iframe");
      if (!frame) {
        frame = h("iframe", { class: "previewframe", title: "Preview of the reply", sandbox: "allow-scripts allow-popups allow-popups-to-escape-sandbox", scrolling: "no" });
        previewBox.replaceChildren(h("p", { class: "hint" }, `How they will receive it, in ${r.kitName}`), frame);
      }
      frame.src = r.url;
    } catch (e) { if (mine === seq) previewBox.replaceChildren(h("p", { class: "bad" }, e.message)); }
  }
  function togglePreview(force) {
    const open = force ?? previewBox.hidden;
    previewBox.hidden = !open;
    previewButton.classList.toggle("on", open);
    previewButton.setAttribute("aria-pressed", String(open));
    previewButton.title = open ? "Hide preview" : "Preview";
    if (open) { refreshPreview(); ctx.onPreview(); }
  }

  let preparingSend = false;
  async function send() {
    if (preparingSend) return;
    preparingSend = true;
    let d, sending, addedThen, was, row;
    try {
      d = draft();
      const issues = await api.problems(d);
      if (issues.length) { status.replaceChildren(...issues.map((x) => h("div", { class: "bad" }, x))); return; }
      sending = files;
      addedThen = added;
      was = { replying, msg, answering, all, subject: subjectInput.value, quoteHidden: quote.hidden, quoted: [...quote.childNodes] };
      const lines = [`Send this ${replying ? "reply" : "new mail"} from ${ctx.account.email}?`, "", `To: ${d.to}`, d.cc && `Cc: ${d.cc}`, d.bcc && `Bcc: ${d.bcc}`, `Subject: ${d.subject}`, sending.length && `Files: ${sending.map((f) => f.name).join(", ")}`];
      if (!confirm(lines.filter(Boolean).join("\n"))) return;
      status.replaceChildren();
      row = pendingRow(d.body, sending);
      ctx.onSent(row);
      copyId = "";
      area.value = "";
      keepReply(replyKey, "");
      subjectInput.value = "";
      files = [];
      drawFiles();
      added = [];
      drawPeople();
      if (replying) backToNewMail();
      grow();
      togglePreview(false);
    } finally {
      preparingSend = false;
    }
    try {
      let r;
      const paths = sending.map((f) => f.path);
      try { r = await api.send(ctx.account.id, { ...d, files: paths }, { test: false }); }
      catch (e) {
        if (!String(e.message).startsWith("COPY_FAILED:")) throw e;
        if (!confirm(`${e.message.slice(12)}\n\nSend it without the browser copy?`)) throw new Error("Not sent.");
        r = await api.send(ctx.account.id, { ...d, files: paths }, { test: false, skipCopy: true });
      }
      row.setState("Sent", r.warning || "");
    } catch (e) {

      const newer = keptReplies()[replyKey]?.text || "";
      keepReply(replyKey, newer && newer !== d.body ? `${d.body}\n\n${newer}` : d.body);
      if (!ctx.isActive()) alert(`Your mail to ${d.to} was not sent: ${e.message}`);
      row.setState("Not sent", e.message, () => {
        restore(was); area.value = d.body; files = sending; drawFiles(); added = addedThen; drawPeople(); grow();
        if (ctx.onRemoveRow) ctx.onRemoveRow(row); else row.remove();
        area.focus();
      });
    }
  }

  function restore(was) {
    ++pickSeq;
    ({ replying, msg, answering, all } = was);
    subjectInput.value = was.subject;
    quote.hidden = was.quoteHidden;
    quote.replaceChildren(...was.quoted);
    syncAllSwitch();
    showTo();
  }

  function pendingRow(body, sent = []) {
    const state = h("span", { class: "send-state" }, "Sending...");
    const note = h("div", { class: "send-note" });
    const now = new Date().toISOString();
    const row = h("article", { class: "chat-row mine pending", "aria-label": "You, now" },
      h("div", { class: "chat-meta" }, h("time", { datetime: now }, timeText(now)), state),
      h("div", { class: "chat-content" }, h("div", { class: "bubble" }, h("div", { class: "bubble-text" }, ...linked(body))),
        sent.length ? h("div", { class: "files" }, ...sent.map((f) => h("span", { class: "file" }, h("span", { class: "name" }, f.name), h("span", { class: "size" }, fileSize(f.size))))) : "",
        note));
    row.chatDate = now;
    row.loaded = true;
    row.load = () => {};
    row.setState = (text, detail, retry) => {
      state.textContent = text;
      row.classList.remove("pending");
      row.classList.toggle("failed", Boolean(retry));
      note.replaceChildren(detail ? h("span", {}, detail) : "", retry ? h("button", { class: "link-button", onclick: retry }, "Edit and try again") : "");
    };
    return row;
  }

  function drawFiles() {
    fileList.hidden = !files.length;
    fileList.replaceChildren(...files.map((f, i) => h("span", { class: "reply-file" },
      h("span", { class: "name" }, f.name), h("span", { class: "size" }, fileSize(f.size)),
      h("button", { type: "button", class: "link-button", "aria-label": `Remove ${f.name}`, onclick: () => { files = files.filter((_, k) => k !== i); drawFiles(); grow(); } }, "Remove"))));
  }
  drawFiles();

  function drawPeople() {
    peopleRow.hidden = !added.length;
    peopleRow.replaceChildren(...added.map((p, i) => h("span", { class: `reply-person${p.hidden ? " hidden-person" : ""}` },
      h("button", { type: "button", class: "person-kind", title: p.hidden ? "Bcc: the others do not see them. Click for Cc" : "Cc: everyone sees them. Click for Bcc",
        onclick: () => { added = added.map((x, k) => (k === i ? { ...x, hidden: !x.hidden } : x)); drawPeople(); if (!previewBox.hidden) schedulePreview(); } },
        h("span", { class: "kind" }, p.hidden ? "Bcc" : "Cc"), h("span", { class: "name" }, p.name || p.address)),
      h("button", { type: "button", class: "link-button", "aria-label": `Remove ${p.name || p.address}`, onclick: () => { added = added.filter((_, k) => k !== i); drawPeople(); if (!previewBox.hidden) schedulePreview(); area.focus(); } }, "Remove"))));
    showTo();
  }
  const more = h("button", { type: "button", class: "tool-round", title: "Attach files", "aria-label": "Attach files", onclick: async () => {
    try {
      const picked = await api.pickFiles();
      if (!picked.length) return;
      files = [...files, ...picked.filter((p) => !files.some((f) => f.path === p.path))];
      drawFiles();
      grow();
      area.focus();
    } catch (e) {
      status.replaceChildren(h("div", { class: "bad" }, e.message));
    }
  } }, icon("clip"));

  const quote = h("div", { class: "reply-quote" });
  quote.hidden = true;
  let pickSeq = 0;
  let answering = null;
  const cancelReplyBtn = () => h("button", { type: "button", class: "link-button", onclick: () => { backToNewMail(); area.focus(); } }, "Cancel");
  function useTarget(target) {
    answering = target;
    const mine = ++pickSeq;
    replying = true;
    msg = null;
    copyId = "";
    status.replaceChildren();
    showTo();
    grow();
    quote.hidden = false;
    quote.replaceChildren(h("span", { class: "quote-who" }, "Replying to ..."), cancelReplyBtn());
    api.open(ctx.account.id, target.path, target.uid, true).then((m) => {
      if (!ctx.isActive() || mine !== pickSeq) return;
      msg = m;
      const who = m.from?.[0] ? personName(m.from[0], ctx.account.email) : "them";
      const when = m.date ? new Date(m.date).toLocaleDateString("en-GB", { day: "numeric", month: "short" }) : "";
      const line = String(m.fresh || m.text || m.subject || "").replace(/\s+/g, " ").trim().slice(0, 160);
      quote.replaceChildren(
        h("div", { class: "quote-text" }, h("span", { class: "quote-who" }, `Replying to ${who}${when ? `, ${when}` : ""}`), h("span", { class: "quote-line" }, line)),
        cancelReplyBtn());
      showTo();
      grow();
      if (!previewBox.hidden) refreshPreview();
    }, (e) => {
      if (!ctx.isActive() || mine !== pickSeq) return;
      quote.replaceChildren(h("span", { class: "quote-who bad" }, `Could not open mail to reply: ${e.message}`), cancelReplyBtn());
      status.replaceChildren(h("div", { class: "bad" }, e.message));
      grow();
    });
  }
  function backToNewMail() {
    ++pickSeq;
    replying = false;
    msg = null;
    all = false;
    syncAllSwitch();
    copyId = "";
    quote.hidden = true;
    status.replaceChildren();
    showTo();
    grow();
    if (!previewBox.hidden) refreshPreview();
  }
  backToNewMail();
  requestAnimationFrame(grow);

  const box = h("div", { class: "reply-box" },
    quote,
    head,
    suggestRow,
    subjectInput,
    peopleRow,
    fileList,

    h("div", { class: "reply-line" }, area, h("div", { class: "reply-tools" }, previewButton, more, sendButton)),
    status);
  box.preview = previewBox;

  let suggestSeq = 0;
  function showSuggestions(target, list) {
    suggestFor = target;
    const kind = target?.rawKind || target?.kind;
    suggestions = target && kind !== "update" && kind !== "alert" ? (list || []) : [];
    suggestRow.replaceChildren(...suggestions.map((sug) => h("button", { type: "button", class: "suggest-chip", title: "Write this reply in the box",
      onclick: () => {
        if (!replying || answering !== suggestFor) box.replyTo(suggestFor, false);
        area.value = sug.text;
        const foundAt = sug.text.indexOf(sug.label);
        const at = foundAt >= 0 ? foundAt + sug.label.length : sug.text.length;
        area.focus();
        area.setSelectionRange(at, at);
        keepReply(replyKey, area.value);
        grow();
      } }, sug.label)));
    grow();
  }
  box.suggestFor = (target) => {
    const mine = ++suggestSeq;
    if (!target) { showSuggestions(null, []); return; }
    api.open(ctx.account.id, target.path, target.uid, true)
      .then((m) => { if (ctx.isActive() && mine === suggestSeq) showSuggestions(target, isFlagged(m) ? [] : m.smart?.replies); }, () => { if (ctx.isActive() && mine === suggestSeq) showSuggestions(null, []); });
  };
  if (ctx.target && !isMine(ctx.target.from, ctx.account.email)) box.suggestFor(ctx.target);
  attachMentions(area, box, {
    getPeople: () => people,
    own: ctx.account.email,
    already: () => [person?.address, ...added.map((p) => p.address), ...(replying && all && msg ? [...(msg.to || []), ...(msg.cc || []), ...(msg.from || [])].map((p) => p.address) : [])].filter(Boolean),
    onPick: (p, hidden) => { added = [...added, { address: p.address, name: p.name || "", hidden }]; drawPeople(); if (!previewBox.hidden) schedulePreview(); },
    onChange: () => { keepReply(replyKey, area.value); grow(); },
  });
  drawPeople();

  box.replyTo = (m, toAll = false) => {
    useTarget(m);
    if ((suggestFor?.uid !== m.uid || suggestFor?.path !== m.path) && !isMine(m.from, ctx.account.email)) box.suggestFor(m);
    all = toAll;
    syncAllSwitch();
    showTo();
    area.focus();
  };
  return box;
}
