import { h, shortDate, personName, initials, badgeTone } from "./dom.js";
import { setDraft, replyDraft, forwardDraft, hasDraft, currentDraftId } from "./compose.js";
import { easeWheel, REDUCED_MOTION } from "./motion.js";
import { chatRow, recoveredRow, layoutLog, loadWhenNear, replyBox } from "./chat.js";
import { groupByPerson, chatKind } from "./chats.js";
import { openForward } from "./forward.js";
import { codeChip, whyRow } from "./card-extras.js";
import { icon } from "./icons.js";

const api = window.mail;
const CHECK_EVERY_MS = 60000;
const NO_REPLY_FOLDERS = new Set(["\\Sent", "\\Drafts"]);
const STICK_PX = 60;

let view = null;
let timer = null;

window.addEventListener("message", (e) => {

  if (e.data?.mailViewClick || e.data?.mailViewDouble) {
    const frame = [...document.querySelectorAll("iframe.mailframe")].find((f) => f.contentWindow === e.source);
    const content = frame?.closest(".chat-content");
    if (e.data.mailViewDouble) content?.forwardNow?.(); else content?.replyNow?.();
    return;
  }
  const height = Number(e.data?.mailViewHeight);
  if (!Number.isFinite(height)) return;
  for (const f of document.querySelectorAll("iframe.mailframe, iframe.previewframe")) {
    if (f.contentWindow === e.source) f.style.height = `${Math.min(Math.max(height, 60), 20000)}px`;
  }
});

export function mailPage(ctx) {
  const listBox = h("div", { class: "threads", role: "group", "aria-label": `Conversations in ${ctx.folder.name}`, "aria-busy": "true" });
  const more = h("div", { class: "more" });
  const search = h("input", { type: "search", placeholder: `Search ${ctx.folder.name}`, "aria-label": `Search ${ctx.folder.name}`, value: "" });
  const filterBar = h("div", { class: "seg", role: "group", "aria-label": "Show" });
  const reader = h("section", { class: "read-pane", "aria-label": "Reading pane" }, emptyReader());
  const root = h("div", { class: "mailview" },
    h("section", { class: "list-pane" },
      h("div", { class: "list-head" },
        h("h1", {}, ctx.folder.name),
        h("button", { class: "quiet", title: "Check for new mail", onclick: () => load({ keep: true }) }, "Refresh")),
      h("form", { class: "search", onsubmit: (e) => { e.preventDefault(); searchFor(search.value, { now: true }); } }, search),
      h("div", { class: "filter-row" }, filterBar),
      listBox, more),
    reader);

  const v = { ...ctx, threads: [], more: false, next: 0, query: "", filter: "person", limit: 100, gone: new Set(), leaving: new Set(), readSeq: new Map(), pendingOpen: 0, selected: null, lastState: null, listBox, moreBox: more, reader, scroller: null, stopChatWheel: null, root, filterBar };
  view = v;
  initFilter(v);
  v.stopWheel = [easeWheel(listBox), easeWheel(reader)];

  const wantMore = () => { if (!isActive(v)) return; v.olderFailed = false; showMore(v); };
  listBox.addEventListener("scroll", wantMore, { passive: true });
  listBox.addEventListener("wheel", (e) => { if (e.deltaY > 0) wantMore(); }, { passive: true });

  reader.addEventListener("scroll", () => {
    if (!isActive(v) || reader.scrollTop === v.autoTop) return;
    v.stick = reader.scrollHeight - reader.scrollTop - reader.clientHeight < STICK_PX;
  });

  search.addEventListener("input", () => searchFor(search.value));
  load();
  clearInterval(timer);
  timer = setInterval(checkForNew, CHECK_EVERY_MS);
  return root;
}

export function leaveMail() {
  clearInterval(timer);
  clearTimeout(localTimer);
  clearTimeout(serverTimer);
  view?.stopWheel?.forEach((fn) => fn());
  view?.stopChatWheel?.();
  view?.watchers?.forEach((w) => w.disconnect());
  view = null;
}

const own = () => view.account.email;
const isActive = (v) => v === view && v.root.isConnected;

const LOCAL_PAUSE_MS = 120;
const SERVER_PAUSE_MS = 600;
let localTimer = null;
let serverTimer = null;

function searchFor(text, { now = false } = {}) {
  const v = view;
  const query = String(text || "").trim();
  clearTimeout(localTimer);
  clearTimeout(serverTimer);
  if (query === v.query && !now) return;
  if (!query) { v.query = ""; load(); return; }
  localTimer = setTimeout(async () => {
    if (!isActive(v)) return;
    v.query = query;
    const seq = (v.seq = (v.seq || 0) + 1);
    v.threads = [];
    v.shownIds = null;
    if (!(await showSaved(v, seq)) && isActive(v) && v.seq === seq) showLoading(v);
    if (!isActive(v) || v.seq !== seq) return;
    serverTimer = setTimeout(() => { if (isActive(v) && v.seq === seq) load({ keep: true, seq }); }, now ? 0 : SERVER_PAUSE_MS);
  }, now ? 0 : LOCAL_PAUSE_MS);
}

async function showSaved(v, seq = v.seq) {
  const saved = await api.cachedList(v.account.id, v.folder.path, { query: v.query }).catch(() => null);
  if (!saved || !isActive(v) || v.threads.length || v.seq !== seq) return false;
  if (v.query && !saved.threads.length) return false;
  adopt(v, saved.threads);
  v.more = saved.more;
  v.next = saved.next;
  drawList();
  return true;
}

const adopt = (v, threads) => { v.threads = asChats(v, withoutHidden(v, withoutGone(v, threads))); };

function withoutGone(v, threads) {
  if (!v.gone?.size) return threads;
  return threads.map((t) => ({ ...t, messages: t.messages.filter((m) => !v.gone.has(m.key)) })).filter((t) => t.messages.length);
}

async function readSaved(v, seq) {
  if (v.query) return false;
  const saved = await api.cachedList(v.account.id, v.folder.path, {}).catch(() => null);
  if (!saved || !isActive(v) || v.seq !== seq) return false;
  adopt(v, saved.threads);
  return true;
}

async function load({ keep = false, older = false, seq } = {}) {
  const v = view;

  if (seq === undefined) seq = older ? v.seq || 0 : (v.seq = (v.seq || 0) + 1);
  const current = () => isActive(v) && v.seq === seq;
  if (!older) v.olderFailed = false;
  if (!older && !keep) v.limit = TAB_FULL;
  if (!older && !keep) {
    v.threads = [];
    v.shownIds = null;
    if (!(await showSaved(v, seq)) && current()) showLoading(v);
  }
  try {
    const page = await api.list(v.account.id, v.folder.path, { query: v.query, before: older ? v.next : 0 });
    if (!current()) return;
    if (!(await readSaved(v, seq))) {
      if (!current()) return;
      adopt(v, older ? [...v.threads, ...page.threads] : page.threads);
    }
    v.more = page.more;
    v.next = page.next;
    v.offline = Boolean(page.offline);
    v.offlineAuth = Boolean(page.authError);
    v.offlineWhy = page.error || "";
    drawList();
    v.listBox.setAttribute("aria-busy", "false");
    if (!v.offline) {
      const st = await api.state(v.account.id, v.folder.path).catch(() => null);
      if (!current()) return;
      v.lastState = st;
    }
    if (!older && !v.offline && !v.query) { saveAhead(v); warmTop(v); }
    if (keep && v.selected && !v.threads.some((t) => t.id === v.selected && !v.leaving.has(t.id))) showEmptyReader();
    if (!older) fillTabs(v);
  } catch (e) {
    if (!current()) return;
    v.listBox.setAttribute("aria-busy", "false");

    if (older) { v.olderFailed = true; return; }
    v.listBox.replaceChildren(h("div", { class: "problem" }, h("p", {}, e.message), h("button", { onclick: () => load() }, "Try again")));
  }
}

const TAB_FULL = 100;
const SAVED_ENOUGH = 2000;
const NEAR_END_PX = 600;

async function loadOlder(v) {
  if (!isActive(v) || !v.more || v.offline || v.olderFailed || v.loadingOlder) return false;
  v.loadingOlder = true;
  const before = v.next;
  try { await load({ older: true }); } finally {
    v.loadingOlder = false;
    v.wanted = false;
    if (isActive(v)) drawMore(v);
  }
  return isActive(v) && v.next !== before;
}

const tabShort = (v) => ["person", "update", "alert"].some((f) => v.threads.filter((t) => passesFilter(t, f)).length < TAB_FULL);
const savedCount = (v) => v.threads.reduce((n, t) => n + t.messages.filter((m) => m.path === v.folder.path).length, 0);

async function fillTabs(v) {
  if (v.query || v.folder.special !== "\\Inbox") return;
  while (isActive(v) && !v.query && tabShort(v) && savedCount(v) < SAVED_ENOUGH) {
    if (!(await loadOlder(v))) break;
  }
}

async function showMore(v) {
  if (!v || !isActive(v)) return;
  const box = v.listBox;
  if (box.scrollHeight - box.scrollTop - box.clientHeight > NEAR_END_PX) return;
  if (v.threads.filter((t) => visibleIn(v, t)).length > v.limit) {
    v.limit += TAB_FULL / 2;
    drawList();
    return;
  }
  v.wanted = true;
  drawMore(v);
  if (v.loadingOlder) return;
  await loadOlder(v);
}

function drawMore(v) {
  let banner = "";
  if (v.offline && v.offlineAuth) {
    const label = v.account?.auth === "google" ? "Sign in again" : "Open Settings";
    banner = h("div", { class: "note offline offline-auth", title: v.offlineWhy || null },
      h("span", {}, "Sign-in needed: showing saved mail."),
      v.onAuthAction ? h("button", { type: "button", class: "quiet", onclick: () => v.onAuthAction() }, label) : null);
  } else if (v.offline) {
    banner = h("p", { class: "note offline", title: v.offlineWhy || null }, "Offline: showing the mail saved on this computer.");
  }
  v.moreBox.replaceChildren(
    banner,
    v.wanted && v.loadingOlder ? h("p", { class: "note", role: "status" }, "Loading older mail...") : "");
}

const SKELETON_CARDS = 5;
function showLoading(v) {
  v.listBox.replaceChildren(
    h("p", { class: "sr-only" }, v.query ? "Searching..." : "Loading..."),
    ...Array.from({ length: SKELETON_CARDS }, () => h("div", { class: "thread skeleton", "aria-hidden": "true" },
      h("div", { class: "card-top" }, h("span", { class: "badge" }), h("div", { class: "card-who" }, h("span", { class: "bar wide" }), h("span", { class: "bar" }))),
      h("div", { class: "card-sub" }, h("span", { class: "bar wide" })))));
}

function emptyReader() {
  return h("div", { class: "reader-empty" },
    h("p", { class: "empty-title" }, "No conversation open"),
    h("p", { class: "empty-text" }, "Choose one from the list. With the keyboard: the up and down arrows move through the list, Enter opens it."));
}

async function checkForNew() {
  const v = view;
  if (!v || !isActive(v) || v.query) return;
  const s = await api.state(v.account.id, v.folder.path).catch(() => null);
  if (!isActive(v) || v.query || !s || !v.lastState) return;
  if (s.uidNext !== v.lastState.uidNext || s.messages !== v.lastState.messages || s.unseen !== v.lastState.unseen) {
    await load({ keep: true });
    if (isActive(v)) v.onChange();
  }
}

const byMe = (m) => m.from.some((p) => p.address === own());

const asChats = (v, threads) => (v.folder.special === "\\Inbox" && !v.query ? groupByPerson(threads, v.account.email) : threads);

function chatName(t) {
  for (const m of [...t.messages].reverse()) {
    const p = [...m.from, ...m.to, ...m.cc].find((x) => x.address === t.person && x.name);
    if (p) return p.name;
  }
  return t.person === own() ? "Me" : t.person;
}

function names(t) {
  if (t.person) return chatName(t);

  const sentFolder = view.folder.special === "\\Sent" || t.messages.every(byMe);
  const seen = new Set();
  const out = [];
  for (const m of t.messages) {
    for (const p of sentFolder ? m.to : m.from) {
      const n = personName(p, own());
      if (!seen.has(n)) { seen.add(n); out.push(n); }
    }
  }
  return (sentFolder ? "To: " : "") + (out.join(", ") || "(nobody)");
}

const FILTERS = [["person", "Primary"], ["update", "Updates"], ["alert", "Alerts"], ["all", "All"]];

function initFilter(v) {
  v.filterButtons = FILTERS.map(([key, label]) =>
    h("button", { type: "button", class: v.filter === key ? "on" : null, "aria-pressed": String(v.filter === key), onclick: () => { v.filter = key; drawFilter(); v.limit = TAB_FULL; v.listBox.scrollTop = 0; drawList(); } }, label));
  v.filterBar.replaceChildren(...v.filterButtons);
}
function drawFilter() {
  const v = view;
  if (!v?.filterButtons) return;
  FILTERS.forEach(([key], i) => {
    const on = v.filter === key;
    v.filterButtons[i].classList.toggle("on", on);
    v.filterButtons[i].setAttribute("aria-pressed", String(on));
  });
}

const passesFilter = (t, filter) => filter === "all" || chatKind(t, own()) === filter;
const visibleIn = (v, t) => !v.leaving.has(t.id) && (Boolean(v.query) || passesFilter(t, v.filter));

const EMPTY_FILTER = { person: "No primary mail here.", update: "No updates or newsletters here.", alert: "No alerts here." };

function emptyText(v) {
  if (v.query) return `Nothing in ${v.folder.name} matches "${v.query}".`;
  if (v.threads.length && EMPTY_FILTER[v.filter]) return EMPTY_FILTER[v.filter];
  return `${v.folder.name} is empty.`;
}

function cardPerson(t) {
  const sentFolder = view.folder.special === "\\Sent";
  const latest = t.messages[t.messages.length - 1];
  if (t.person) return { name: chatName(t), address: t.person };
  const others = [...t.messages].reverse().flatMap((m) => m.from).filter((p) => p.address !== own());

  const list = sentFolder ? latest.to : others.length ? others : latest.to.filter((p) => p.address !== own());
  return list[0] || latest.from[0] || null;
}

function threadCard(t) {
  const v = view;
  const person = cardPerson(t);
  const name = names(t);
  const hasFile = t.messages.some((m) => m.attachment);

  const newText = t.unread ? `${t.unread} new` : "";
  const spoken = [newText, name, t.subject || "no subject", shortDate(t.latest), hasFile ? "has a file" : ""].filter(Boolean).join(", ");
  return h("button", { type: "button", class: `thread${t.unread ? " unread" : ""}${t.id === v.selected ? " on" : ""}`, "data-id": t.id, "aria-label": spoken, "aria-current": t.id === v.selected ? "true" : null, onclick: () => openOrEdit(t.id), oncontextmenu: (e) => threadMenu(e, t.id) },
    h("div", { class: "card-top" },
      h("span", { class: `badge tone${badgeTone(person?.address || name)}`, "aria-hidden": "true" }, initials(person ? personName(person, own()) : name)),
      h("div", { class: "card-who" },
        h("span", { class: "who" }, name),
        h("span", { class: "addr" }, person?.address || "")),
      h("span", { class: "when" }, shortDate(t.latest))),
    h("div", { class: "card-sub" },
      h("span", { class: "subj" }, t.subject || "(no subject)"),
      newText ? h("span", { class: "chip new" }, newText) : null,

      v.folder.special === "\\Inbox" && byMe(t.messages[t.messages.length - 1]) ? h("span", { class: "chip mine" }, "Awaiting reply") : null,
      hasFile ? h("span", { class: "chip file" }, icon("clip"), "File") : null),
    t.why ? whyRow(t.why) : null);
}

const STAGGER_CARDS = 12;

function drawList() {
  const v = view;
  const shown = v.threads.filter((t) => visibleIn(v, t)).slice(0, v.limit);
  if (!shown.length) {
    v.listBox.replaceChildren(h("p", { class: "hint" }, emptyText(v)));
  } else {

    const first = !v.shownIds;
    v.listBox.replaceChildren(...shown.map((t, i) => {
      const card = threadCard(t);
      if (first && i < STAGGER_CARDS) { card.classList.add("appear"); card.style.setProperty("--i", String(i)); }
      else if (!first && !v.shownIds.has(t.id)) card.classList.add("arrive");

      return h("div", { class: `thread-wrap${t.id === v.selected ? " on" : ""}`, "data-id": t.id },
        card,
        codeChip(t, { byMe, folderPath: v.folder.path, accountId: v.account.id }),
        t.id === v.selected ? cardActions(t) : null);
    }));
  }
  v.shownIds = new Set(v.threads.map((t) => t.id));
  drawMore(v);
}

function showEmptyReader() {
  view.selected = null;
  view.replyFocus = null;
  view.stopChatWheel?.();
  view.stopChatWheel = null;
  view.scroller = null;
  view.watchers?.forEach((w) => w.disconnect());
  view.watchers = [];
  view.reader.replaceChildren(emptyReader());
  for (const b of view.listBox.querySelectorAll(".thread.on")) {
    b.classList.remove("on");
    b.removeAttribute("aria-current");
  }
  placeCardActions(view, null);
}

function cardActions(t) {
  return h("div", { class: "thread-actions", role: "toolbar", "aria-label": "Move this conversation" },
    ...threadActions(t).filter((a) => ["Archive", "Spam", "Not spam", "Trash", "Move to Inbox"].includes(a.label))
      .map((a) => h("button", { type: "button", class: a.cls || null, onclick: a.fn, "aria-keyshortcuts": a.key || null, title: a.key ? `Key: ${a.key}` : null }, a.label)));
}
function placeCardActions(v, t) {
  for (const w of v.listBox.querySelectorAll(".thread-wrap")) {
    const on = Boolean(t) && w.dataset.id === t.id;
    w.classList.toggle("on", on);
    w.querySelector(".thread-actions")?.remove();
    if (on) w.append(cardActions(t));
  }
}

async function openThread(id) {
  const v = view;
  if (v.leaving.has(id)) return;
  const t = v.threads.find((x) => x.id === id);
  if (!t) return;
  selectCard(v, t, id);
  const inFolder = [...t.messages].sort(byDate);
  const stillOpen = () => isActive(v) && v.selected === id;
  const chat = { rows: [], log: null, reply: null };
  const rowCtx = chatContext(v, t, chat, stillOpen);
  chat.rows = inFolder.map((m) => chatRow(m, rowCtx));
  chat.log = h("div", { class: "chat", role: "log", "aria-label": "Conversation" });
  layoutLog(chat.log, chat.rows);
  chat.reply = chatReplyBox(v, t, inFolder, chat, stillOpen);
  showChat(v, t, chat);
  if (t.person) addHistory(v, id, t.person, chat.rows, chat.log, rowCtx);
  else if (!NO_REPLY_FOLDERS.has(v.folder.special)) addSentReplies(v, id, inFolder, chat.rows, chat.log, rowCtx);
  warmAround(v, id);
  await markOpenedRead(v, id, inFolder);
}

function selectCard(v, t, id) {
  v.selected = id;
  for (const b of v.listBox.querySelectorAll(".thread")) {
    b.classList.toggle("on", b.dataset.id === id);
    if (b.dataset.id === id) b.setAttribute("aria-current", "true"); else b.removeAttribute("aria-current");
  }
  placeCardActions(v, t);
}

function chatContext(v, t, chat, stillOpen) {
  const rowCtx = {
    own: own(), ownName: v.account.name || "", accountId: v.account.id, folderPath: v.folder.path, showSubjects: Boolean(t.person), isActive: stillOpen,

    onLoaded: () => keepAtEnd(v),
    onQuoted: (q, quoting) => addRecovered(v, q, quoting, chat.rows, chat.log, rowCtx),

    onReply: v.folder.special === "\\Drafts" ? null : (m, all) => chat.reply?.replyTo(m, all),
    onForward: (m) => forwardMail(v, m),

    lookup: (messageId) => chat.rows.find((r) => r.messageId === messageId) || null,
    lookupQuote: (q) => findQuoted(chat.rows, q),
    goTo: (row) => {
      if (!row?.isConnected) return;
      v.stick = false;
      row.scrollIntoView({ block: "center", behavior: REDUCED_MOTION.matches ? "auto" : "smooth" });
      row.classList.remove("flash");
      void row.offsetWidth;
      row.classList.add("flash");
    },
  };
  return rowCtx;
}

function chatReplyBox(v, t, inFolder, chat, stillOpen) {
  const fromOthers = [...inFolder].reverse().find((m) => !m.from.some((p) => p.address === own()));
  const answer = fromOthers || inFolder[inFolder.length - 1];
  const reply = v.folder.special === "\\Drafts" ? null : replyBox({
    account: v.account, target: answer, person: cardPerson(t), isActive: stillOpen,
    onSent: (row) => { chat.rows.push(row); layoutLog(chat.log, chat.rows); v.stick = true; keepAtEnd(v); },
    onRemoveRow: (row) => { const idx = chat.rows.indexOf(row); if (idx >= 0) chat.rows.splice(idx, 1); row.remove(); layoutLog(chat.log, chat.rows); },
    onPreview: () => { v.stick = true; keepAtEnd(v); },
  });

  v.replyFocus = reply ? (all) => reply.replyTo(answer, Boolean(all)) : null;
  return reply;
}

function showChat(v, t, { rows, log, reply }) {
  const scroller = h("div", { class: "chat-scroll" },

    h("div", { class: "reader-head" },
      h("h1", { class: "reader-title" }, t.person ? chatName(t) : t.subject || "(no subject)")),
    log, reply?.preview);
  const foot = reply ? h("div", { class: "chat-foot" }, reply) : null;
  const readerBox = h("div", { class: "reader enter chat-reader" }, scroller, foot);
  v.reader.replaceChildren(readerBox);
  v.stopChatWheel?.();
  v.scroller = scroller;
  v.stopChatWheel = easeWheel(scroller);
  scroller.addEventListener("scroll", () => {
    if (!isActive(v) || scroller.scrollTop === v.autoTop) return;
    v.stick = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < STICK_PX;
  });
  v.stick = true;
  v.watchers?.forEach((w) => w.disconnect());
  v.watchers = [loadWhenNear(rows, scroller), new ResizeObserver(() => keepAtEnd(v))];
  v.watchers[1].observe(log);
  v.watchers[1].observe(scroller);
  if (reply) v.watchers[1].observe(reply.preview);
  keepAtEnd(v);
}

async function markOpenedRead(v, id, inFolder) {
  const unread = inFolder.filter((m) => !m.seen && m.path === v.folder.path).map((m) => m.uid);
  if (!unread.length) return;
  const seq = (v.readSeq.get(id) || 0) + 1;
  v.readSeq.set(id, seq);
  const ok = await api.setSeen(v.account.id, v.folder.path, unread, true).then(() => true, () => false);
  if (!ok || !isActive(v) || v.readSeq.get(id) !== seq) return;
  v.threads = v.threads.map((x) => (x.id === id ? { ...x, unread: 0, messages: x.messages.map((m) => (m.path === v.folder.path ? { ...m, seen: true } : m)) } : x));
  const card = cardFor(v, id);
  if (card) {
    card.classList.remove("unread");
    card.querySelector(".chip.new")?.remove();
  }
  v.onChange();
}

const byDate = (a, b) => Date.parse(a.date) - Date.parse(b.date);

async function addHistory(v, id, person, rows, log, rowCtx) {
  const more = await api.history(v.account.id, person).catch(() => []);
  if (!isActive(v) || v.selected !== id || !log.isConnected) return;
  const known = new Set(rows.flatMap((r) => [r.messageId, r.mailKey]).filter(Boolean));
  const added = more.filter((m) => !known.has(m.messageId) && !known.has(m.key)).map((m) => chatRow(m, rowCtx));
  if (!added.length) return;
  rows.push(...added);
  layoutLog(log, rows);
  for (const row of added) v.watchers[0].observe(row);
  keepAtEnd(v);
}

async function addSentReplies(v, id, inFolder, rows, log, rowCtx) {
  const ids = [...new Set(inFolder.flatMap((m) => [m.messageId, m.inReplyTo, ...(m.references || [])]).filter(Boolean))];
  const sent = await api.sentReplies(v.account.id, ids).catch(() => []);
  if (!isActive(v) || v.selected !== id || !log.isConnected) return;
  const known = new Set(inFolder.map((m) => m.messageId).filter(Boolean));
  const added = sent.filter((x) => !x.messageId || !known.has(x.messageId)).map((m) => chatRow(m, rowCtx));
  if (!added.length) return;
  rows.push(...added);
  layoutLog(log, rows);
  for (const row of added) v.watchers[0].observe(row);
  keepAtEnd(v);
}

function addRecovered(v, q, quoting, rows, log, rowCtx) {
  if (!rowCtx.isActive() || !isMe(v.account, q.who)) return;
  if (quoting.inReplyTo && rows.some((r) => r.messageId === quoting.inReplyTo)) return;
  const at = q.date || new Date(Date.parse(quoting.date) - 1000).toISOString();
  if (rows.some((r) => r.classList.contains("mine") && Math.abs(Date.parse(r.chatDate) - Date.parse(at)) < SAME_MAIL_MS)) return;
  const row = recoveredRow(q, quoting, rowCtx);
  rows.push(row);
  layoutLog(log, rows);
  keepAtEnd(v);
}
const SAME_MAIL_MS = 5 * 60 * 1000;

const QUOTE_MATCH_CHARS = 40;
const squash = (s) => String(s || "").replace(/\s+/g, " ").trim().toLowerCase();

function findQuoted(rows, q) {
  const key = squash(q?.text).slice(0, QUOTE_MATCH_CHARS);
  const mine = rows.filter((r) => r.classList.contains("mine") && r.isConnected);
  if (key) {
    const byWords = mine.find((r) => {
      const own = squash(r.firstLine).slice(0, QUOTE_MATCH_CHARS);
      return own && (own.startsWith(key) || key.startsWith(own));
    });
    if (byWords) return byWords;
  }
  const at = Date.parse(q?.date || "");
  if (!at) return null;
  const near = mine.map((r) => ({ r, gap: Math.abs(Date.parse(r.chatDate) - at) })).filter((x) => x.gap < SAME_MAIL_MS).sort((a, b) => a.gap - b.gap);
  return near[0]?.r || null;
}

function isMe(account, who) {
  const w = String(who || "").toLowerCase();
  if (account.email && w.includes(account.email.toLowerCase())) return true;
  return Boolean(account.name) && w.replace(/<[^>]*>/, "").trim() === account.name.trim().toLowerCase();
}

function keepAtEnd(v) {
  if (!v.stick) return;
  const s = v.scroller || v.reader;
  s.scrollTop = s.scrollHeight;
  v.autoTop = s.scrollTop;
}

const SAVE_AHEAD = 50;

const latestUids = (v, threads) => threads.map((t) => t.messages.filter((m) => m.path === v.folder.path).at(-1)?.uid).filter(Boolean);

const WARM_TOP = 5, WARM_AHEAD = 3, WARM_BEHIND = 2;

function warmTop(v) {
  const shown = v.threads.filter((t) => passesFilter(t, v.filter));
  const uids = latestUids(v, shown.slice(0, WARM_TOP));
  if (uids.length) api.warm(v.account.id, v.folder.path, uids).catch(() => {});
}

function warmAround(v, id) {
  const shown = v.threads.filter((t) => passesFilter(t, v.filter));
  const at = shown.findIndex((t) => t.id === id);
  if (at < 0) return;
  const near = [...shown.slice(at + 1, at + 1 + WARM_AHEAD), ...shown.slice(Math.max(0, at - WARM_BEHIND), at)];
  const uids = latestUids(v, near);
  if (uids.length) api.warm(v.account.id, v.folder.path, uids).catch(() => {});
}

async function saveAhead(v) {
  for (const filter of ["person", "update", "alert"]) {
    const uids = latestUids(v, v.threads.filter((t) => passesFilter(t, filter)).slice(0, SAVE_AHEAD));
    if (!isActive(v)) return;
    if (uids.length) await api.prefetch(v.account.id, v.folder.path, uids).catch(() => {});
  }
}

function threadActions(t) {
  const sp = view.folder.special;

  const uids = t.messages.filter((m) => m.path === view.folder.path).map((m) => m.uid);
  const act = (label, fn, cls, key) => ({ label, fn, cls, key });
  const list = [

    act("Reply", () => (view.selected === t.id && view.replyFocus ? view.replyFocus(false) : respond(t, "reply")), "primary", "R"),
    act("Reply all", () => (view.selected === t.id && view.replyFocus ? view.replyFocus(true) : respond(t, "all"))),
    act("Forward", () => forwardMail(view, t.messages[t.messages.length - 1])),
  ];

  const sender = t.messages.find((m) => !byMe(m))?.from?.[0]?.address || "";
  const markSpam = (spam) => moveThread(t, uids, spam ? "junk" : "inbox", (acc, folder, ids) => api.markSpam(acc, folder, ids, sender, spam));
  if (sp === "\\Junk" && sender) list.push(act("Not spam", () => markSpam(false)));
  else if (sp === "\\Archive" || sp === "\\Trash" || sp === "\\Junk") list.push(act("Move to Inbox", () => moveThread(t, uids, "inbox")));
  if (sp !== "\\Archive" && sp !== "\\Trash") list.push(act("Archive", () => moveThread(t, uids, "archive"), "", "E"));
  if (sp !== "\\Trash" && sp !== "\\Junk" && sp !== "\\Sent" && sender) list.push(act("Spam", () => markSpam(true)));
  if (sp !== "\\Trash") list.push(act("Trash", () => moveThread(t, uids, "trash"), "danger", "Delete"));
  if (uids.length) list.push(t.unread ? act("Mark as read", () => markRead(t)) : act("Mark unread", () => markUnread(t)));
  return list;
}

let openMenu = null;
let menuOpener = null;

function closeMenu({ restoreFocus = false } = {}) {
  const opener = menuOpener;
  openMenu?.remove();
  openMenu = null;
  menuOpener = null;
  if (restoreFocus && opener?.isConnected && typeof opener.focus === "function") opener.focus();
}
for (const ev of ["mousedown", "blur", "resize", "hashchange"]) {
  window.addEventListener(ev, (e) => { if (!(ev === "mousedown" && openMenu?.contains(e.target))) closeMenu(); });
}
window.addEventListener("keydown", (e) => { if (e.key === "Escape" && openMenu) { e.preventDefault(); closeMenu({ restoreFocus: true }); } });
document.addEventListener("scroll", (e) => {
  if (openMenu && (e.target === view?.listBox || e.target?.contains?.(openMenu))) closeMenu();
}, true);

function sortItems(t) {
  const v = view;
  if (v.folder.special !== "\\Inbox" || !t.person || t.messages.some(byMe)) return [];
  const now = chatKind(t, own());
  const label = { person: "Primary", update: "Updates", alert: "Alerts" };
  return Object.keys(label).filter((k) => k !== now).map((k) => ({
    label: `Sort as ${label[k]}`,
    fn: async () => {
      await api.sortAs(v.account.id, t.person, k).catch(() => {});
      if (isActive(v)) load({ keep: true });
    },
  }));
}

function threadMenu(e, id) {
  e.preventDefault();
  closeMenu();
  const t = view.threads.find((x) => x.id === id);
  if (!t) return;
  const opener = (e.currentTarget instanceof HTMLElement ? e.currentTarget : null) || cardFor(view, id) || document.activeElement;
  const item = (a) => h("button", { type: "button", role: "menuitem", class: a.cls === "danger" ? "danger" : null, onclick: () => { closeMenu({ restoreFocus: true }); a.fn(); } }, a.label);
  const actions = threadActions(t);
  const menu = h("div", { class: "menu", role: "menu", "aria-label": "Conversation actions", tabindex: "-1" },
    item({ label: "Open", fn: () => openOrEdit(id) }),
    h("div", { class: "gap", role: "separator" }),
    ...actions.slice(0, 3).map(item),
    h("div", { class: "gap", role: "separator" }),
    ...actions.slice(3).map(item),
    ...sortItems(t).map(item));
  const items = [...menu.querySelectorAll('[role="menuitem"]')];
  menu.addEventListener("keydown", (ke) => {
    if (!items.length) return;
    const at = items.indexOf(document.activeElement);
    if (ke.key === "ArrowDown") { ke.preventDefault(); items[at < 0 ? 0 : (at + 1) % items.length].focus(); }
    else if (ke.key === "ArrowUp") { ke.preventDefault(); items[at < 0 ? items.length - 1 : (at - 1 + items.length) % items.length].focus(); }
    else if (ke.key === "Home") { ke.preventDefault(); items[0].focus(); }
    else if (ke.key === "End") { ke.preventDefault(); items[items.length - 1].focus(); }
    else if (ke.key === "Escape" || ke.key === "Tab") { ke.preventDefault(); ke.stopPropagation(); closeMenu({ restoreFocus: true }); }
  });
  document.body.append(menu);
  const r = menu.getBoundingClientRect();
  const anchor = e.clientX === 0 && e.clientY === 0 && opener?.getBoundingClientRect ? opener.getBoundingClientRect() : null;
  const rawX = anchor ? anchor.left + 16 : e.clientX;
  const rawY = anchor ? anchor.bottom - 8 : e.clientY;
  menu.style.left = `${Math.max(8, Math.min(rawX, window.innerWidth - r.width - 8))}px`;
  menu.style.top = `${Math.max(8, Math.min(rawY, window.innerHeight - r.height - 8))}px`;
  openMenu = menu;
  menuOpener = opener;
  items[0]?.focus();
}

function forwardMail(v, m) {
  const seen = new Set();
  const people = [];
  for (const t of v.threads) {
    const p = cardPerson(t);
    if (!p?.address || seen.has(p.address)) continue;
    seen.add(p.address);
    people.push({ address: p.address, name: p.name || "" });
  }
  openForward({ account: v.account, message: m, people });
}

function openOrEdit(id) {
  const t = view.threads.find((x) => x.id === id);
  if (t && view.folder.special === "\\Drafts") editDraft(t); else openThread(id);
}

async function editDraft(t) {
  const v = view;
  const seq = ++v.pendingOpen;
  const m = t.messages[t.messages.length - 1];
  try {
    const msg = await api.open(v.account.id, m.path, m.uid, true);
    if (!isActive(v) || v.pendingOpen !== seq) return;
    const d = msg.draft || {};
    const same = d.draftId && currentDraftId() === d.draftId;

    if (same && hasDraft()) { location.hash = "#compose"; return; }
    if (hasDraft() && !confirm("You have a mail you have not sent. Replace it with this draft?")) return;

    const plain = !msg.attachments?.length && !msg.designed;
    const missing = (msg.attachments || []).map((a) => a.filename).filter(Boolean);
    setDraft({ ...d, account: v.account.id, missing, replaces: d.draftId || !plain ? null : { path: m.path, uid: m.uid } });
    location.hash = "#compose";
  } catch (e) { if (isActive(v)) alert(e.message); }
}

async function respond(t, kind) {
  const v = view;
  const seq = ++v.pendingOpen;
  if (hasDraft() && !confirm("You have a mail you have not sent. Replace it with this one?")) return;
  const fromOthers = [...t.messages].reverse().find((m) => !m.from.some((p) => p.address === own()));
  const m = kind === "forward" ? t.messages[t.messages.length - 1] : fromOthers || t.messages[t.messages.length - 1];
  try {
    const msg = await api.open(v.account.id, m.path, m.uid, true);
    if (!isActive(v) || v.pendingOpen !== seq) return;
    setDraft(kind === "forward" ? forwardDraft(v.account, msg) : replyDraft(v.account, msg, kind === "all"));
    location.hash = "#compose";
  } catch (e) { if (isActive(v)) alert(e.message); }
}

function undoOnFailure(v, e, keys = []) {
  alert(e.message);
  if (keys.length) for (const k of keys) v.gone.delete(k);
  else v.gone.clear();
  if (isActive(v)) load({ keep: true });
}

const LEAVE_MS = 240;

function moveThread(t, uids, target, send = api.move) {
  const v = view;
  if (v.leaving.has(t.id)) return;
  const shown = v.threads.filter((x) => visibleIn(v, x));
  const shownAt = shown.findIndex((x) => x.id === t.id);
  v.leaving.add(t.id);
  const movedKeys = t.messages.filter((m) => m.path === v.folder.path).map((m) => m.key);
  for (const k of movedKeys) v.gone.add(k);
  const finish = () => {
    v.leaving.delete(t.id);
    if (!isActive(v)) return;
    v.threads = v.threads.filter((x) => x.id !== t.id);
    drawList();
  };
  const card = cardFor(v, t.id);
  card?.parentElement?.querySelectorAll(".thread-actions, .chip.code").forEach((el) => el.remove());
  if (card && !REDUCED_MOTION.matches) {
    card.style.height = `${card.offsetHeight}px`;
    card.getBoundingClientRect();
    card.classList.add("leaving");
    setTimeout(finish, LEAVE_MS);
  } else finish();
  if (v.selected === t.id) {

    const left = shown.filter((x) => x.id !== t.id && !v.leaving.has(x.id));
    const next = left[Math.min(Math.max(0, shownAt), left.length - 1)];
    if (next) openThread(next.id); else showEmptyReader();
  }
  if (!uids.length) {
    if (v.folder.special === "\\Inbox") hideChat(v.account.id, t);
    return;
  }
  send(v.account.id, v.folder.path, uids, target).then(() => {
    if (v.folder.special === "\\Inbox") hideChat(v.account.id, t);
    v.onChange();
  }, (e) => undoOnFailure(v, e, movedKeys));
}

const HIDDEN_KEY = "mail.hiddenChats";
const MAX_HIDDEN_IDS = 3000;
function hiddenIds(accountId) {
  try { return new Set(JSON.parse(localStorage.getItem(`${HIDDEN_KEY}.${accountId}`) || "[]")); } catch { return new Set(); }
}
function hideChat(accountId, t) {
  const ids = t.messages.flatMap((m) => [m.messageId, m.inReplyTo, ...(m.references || [])]).filter(Boolean);
  const next = [...new Set([...hiddenIds(accountId), ...ids])].slice(-MAX_HIDDEN_IDS);
  try { localStorage.setItem(`${HIDDEN_KEY}.${accountId}`, JSON.stringify(next)); } catch {   }
}

function withoutHidden(v, threads) {
  if (v.folder.special !== "\\Inbox") return threads;
  const hidden = hiddenIds(v.account.id);
  if (!hidden.size) return threads;
  return threads.filter((t) => t.messages.some((m) => m.path === v.folder.path)
    || !t.messages.some((m) => [m.messageId, m.inReplyTo, ...(m.references || [])].some((x) => x && hidden.has(x))));
}

const cardFor = (v, id) => [...v.listBox.querySelectorAll(".thread")].find((b) => b.dataset.id === id) || null;

window.addEventListener("keydown", (e) => {
  const v = view;
  if (!v || !isActive(v) || openMenu || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.defaultPrevented || document.querySelector("dialog[open]")) return;
  const target = e.target;
  if (target?.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target?.tagName)) return;
  const shown = v.threads.filter((t) => visibleIn(v, t));
  const at = shown.findIndex((t) => t.id === v.selected);
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {

    if (target?.closest?.(".read-pane, .side")) return;
    if (!shown.length) return;
    e.preventDefault();
    const step = e.key === "ArrowDown" ? 1 : -1;
    const nextIndex = at < 0 ? 0 : Math.max(0, Math.min(shown.length - 1, at + step));
    const next = shown[nextIndex];
    if (!next || next.id === v.selected) return;
    if (nextIndex >= v.limit) { v.limit = nextIndex + 50; drawList(); }
    openOrEdit(next.id);
    const card = cardFor(v, next.id);
    card?.focus({ preventScroll: true });
    card?.scrollIntoView({ block: "nearest", behavior: REDUCED_MOTION.matches ? "auto" : "smooth" });
    return;
  }
  const t = shown[at];
  if (!t) return;
  const action = threadActions(t).find((a) => a.key && a.key.toLowerCase() === e.key.toLowerCase());
  if (action) { e.preventDefault(); action.fn(); }
});

function markRead(t) {
  const v = view;
  const uids = t.messages.filter((m) => !m.seen && m.path === v.folder.path).map((m) => m.uid);
  v.readSeq.set(t.id, (v.readSeq.get(t.id) || 0) + 1);
  v.threads = v.threads.map((x) => (x.id === t.id ? { ...x, unread: 0, messages: x.messages.map((m) => ({ ...m, seen: true })) } : x));
  drawList();
  api.setSeen(v.account.id, v.folder.path, uids, true).then(() => v.onChange(), (e) => undoOnFailure(v, e));
}

function markUnread(t) {
  const v = view;
  const last = t.messages.filter((m) => m.path === v.folder.path).at(-1);
  if (!last) return;
  v.readSeq.set(t.id, (v.readSeq.get(t.id) || 0) + 1);
  v.threads = v.threads.map((x) => (x.id === t.id ? { ...x, unread: 1, messages: x.messages.map((m) => (m === last ? { ...m, seen: false } : m)) } : x));
  if (v.selected === t.id) showEmptyReader();
  drawList();
  api.setSeen(v.account.id, v.folder.path, [last.uid], false).then(() => v.onChange(), (e) => undoOnFailure(v, e));
}
