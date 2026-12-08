import fs from "node:fs";
import path from "node:path";
import MiniSearch from "minisearch";
import { classify } from "./mail-kind.mjs";
import { readAuth } from "./sender-check.mjs";

const VERSION = 1;
const MAX_TEXT = 20000;
const SAVE_DELAY_MS = 3000;
const MAX_HITS = 300;

const OPTIONS = {
  fields: ["subject", "people", "text"],
  storeFields: ["acc", "path", "uid", "subject", "people", "card", "hasText"],
  searchOptions: {
    boost: { subject: 3, people: 2 },
    prefix: true,

    fuzzy: (term) => (term.length >= 5 ? 0.2 : false),
    combineWith: "AND",
  },
};

const docId = (acc, folder, uid) => `${acc}|${folder}|${uid}`;

function safeIsoDate(value) {
  if (!value) return new Date(0).toISOString();
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? new Date(0).toISOString() : d.toISOString();
}

export function peopleOf(m) {
  return [...(m.from || []), ...(m.to || []), ...(m.cc || [])].map((p) => `${p.name || ""} ${p.address || ""}`).join(" ");
}

const addr = (a) => ({ name: a?.name || "", address: String(a?.address || "").toLowerCase() });

export function cardOf(folder, uid, parsed) {
  const from = (parsed.from?.value || []).map(addr);
  const headerText = (parsed.headerLines || []).map((h) => h.line).join(String.fromCharCode(13, 10));
  const subject = parsed.subject || "";
  return {
    key: `${folder}:${uid}`,
    path: folder,
    uid,
    messageId: parsed.messageId || "",
    inReplyTo: parsed.inReplyTo || "",
    references: [].concat(parsed.references || []),
    subject,
    from,
    ...classify({ fromAddress: from[0]?.address, fromName: from[0]?.name, headerText, subject }),
    auth: readAuth(headerText, from[0]?.address),
    to: (parsed.to?.value || []).map(addr),
    cc: (parsed.cc?.value || []).map(addr),
    date: safeIsoDate(parsed.date),
    seen: true,
    flagged: false,
    attachment: (parsed.attachments || []).some((a) => !(a.related && a.contentId)),
  };
}

export function createSearchIndex(file) {
  let index = load();
  let timer = null;
  let dirty = false;

  function load() {
    if (file) {
      try {
        const saved = JSON.parse(fs.readFileSync(file, "utf8"));
        if (saved.version === VERSION && saved.index) {
          return { ms: MiniSearch.loadJS(saved.index, OPTIONS), filled: Boolean(saved.filled) };
        }
      } catch {   }
    }
    return { ms: new MiniSearch(OPTIONS), filled: false };
  }

  function saveSoon() {
    if (!file) return;
    clearTimeout(timer);
    timer = setTimeout(saveNow, SAVE_DELAY_MS);
    timer.unref?.();
  }

  function markDirty() {
    dirty = true;
    saveSoon();
  }

  function saveNow() {
    if (!file) return;
    clearTimeout(timer);
    timer = null;
    if (!dirty) return;
    const tmp = `${file}.${process.pid}.tmp`;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(tmp, JSON.stringify({ version: VERSION, filled: index.filled, index: index.ms }));
      fs.renameSync(tmp, file);
      dirty = false;
    } catch {
      try { fs.rmSync(tmp, { force: true }); } catch {   }
    }
  }

  function put(doc) {
    if (index.ms.has(doc.id)) index.ms.replace(doc);
    else index.ms.add(doc);
  }

  function addSummaries(acc, folder, items) {
    let added = false;
    for (const m of items) {
      const id = docId(acc, folder, m.uid);
      if (index.ms.has(id)) continue;
      put({ id, acc, path: folder, uid: m.uid, subject: m.subject || "", people: peopleOf(m), text: "", hasText: false });
      added = true;
    }
    if (added) markDirty();
  }

  function addText(acc, folder, uid, { subject = "", people = "", text = "", card = null }) {
    const id = docId(acc, folder, uid);
    const known = index.ms.has(id) ? index.ms.getStoredFields(id) : null;
    put({
      id, acc, path: folder, uid,
      subject: subject || known?.subject || "",
      people: people || known?.people || "",
      text: String(text).slice(0, MAX_TEXT),
      card: card || known?.card || null,
      hasText: true,
    });
    markDirty();
  }

  function hasText(acc, folder, uid) {
    const id = docId(acc, folder, uid);
    return index.ms.has(id) && Boolean(index.ms.getStoredFields(id)?.hasText);
  }

  function remove(acc, folder, uids) {
    let removed = false;
    for (const u of uids) {
      const id = docId(acc, folder, u);
      if (index.ms.has(id)) {
        index.ms.discard(id);
        removed = true;
      }
    }
    if (removed) markDirty();
  }

  function idsOf(acc, folder) {
    return index.ms.search(MiniSearch.wildcard, { filter: (r) => r.acc === acc && (folder === undefined || r.path === folder) }).map((r) => r.id);
  }

  function removeFolder(acc, folder) {
    const ids = idsOf(acc, folder);
    if (!ids.length) return;
    for (const id of ids) index.ms.discard(id);
    markDirty();
  }

  function removeAccount(acc) {
    const ids = idsOf(acc);
    if (!ids.length) return;
    for (const id of ids) index.ms.discard(id);
    markDirty();
  }

  function clear() {
    clearTimeout(timer);
    timer = null;
    const hadData = index.ms.documentCount > 0 || index.filled || (file && fs.existsSync(file));
    index = { ms: new MiniSearch(OPTIONS), filled: false };
    if (hadData) {
      dirty = true;
      saveNow();
    } else {
      dirty = false;
    }
  }

  function search(acc, folder, query) {
    const q = String(query || "").trim();
    if (!q) return [];
    return index.ms
      .search(q, { filter: (r) => r.acc === acc && r.path === folder })
      .slice(0, MAX_HITS)
      .map((r) => ({ uid: r.uid, score: r.score, card: r.card || null, terms: r.terms, queryTerms: r.queryTerms, match: r.match }));
  }

  return {
    addSummaries, addText, hasText, remove, removeFolder, removeAccount, clear, search, saveNow,
    get filled() { return index.filled; },
    markFilled() { if (index.filled) return; index.filled = true; markDirty(); },
    get size() { return index.ms.documentCount; },
    get dirty() { return dirty; },
  };
}
