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
  storeFields: ["acc", "path", "uid", "subject", "people", "card"],
  searchOptions: {
    boost: { subject: 3, people: 2 },
    prefix: true,

    fuzzy: (term) => (term.length >= 5 ? 0.2 : false),
    combineWith: "AND",
  },
};

const docId = (acc, folder, uid) => `${acc}|${folder}|${uid}`;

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
    date: (parsed.date || new Date(0)).toISOString(),
    seen: true,
    flagged: false,
    attachment: (parsed.attachments || []).some((a) => !(a.related && a.contentId)),
  };
}

export function createSearchIndex(file) {
  let index = load();
  let timer = null;

  function load() {
    if (file) {
      try {
        const saved = JSON.parse(fs.readFileSync(file, "utf8"));
        if (saved.version === VERSION) return { ms: MiniSearch.loadJSON(JSON.stringify(saved.index), OPTIONS), filled: Boolean(saved.filled) };
      } catch {   }
    }
    return { ms: new MiniSearch(OPTIONS), filled: false };
  }

  function saveSoon() {
    if (!file) return;
    clearTimeout(timer);
    timer = setTimeout(saveNow, SAVE_DELAY_MS);
  }

  function saveNow() {
    if (!file) return;
    clearTimeout(timer);
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ version: VERSION, filled: index.filled, index: index.ms }));
      fs.renameSync(tmp, file);
    } catch {   }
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
      put({ id, acc, path: folder, uid: m.uid, subject: m.subject || "", people: peopleOf(m), text: "" });
      added = true;
    }
    if (added) saveSoon();
  }

  function addText(acc, folder, uid, { subject = "", people = "", text = "", card = null }) {
    const id = docId(acc, folder, uid);
    const known = index.ms.has(id) ? index.ms.getStoredFields(id) : null;
    put({ id, acc, path: folder, uid, subject: subject || known?.subject || "", people: people || known?.people || "", text: String(text).slice(0, MAX_TEXT), card: card || known?.card || null });
    saveSoon();
  }

  function remove(acc, folder, uids) {
    for (const u of uids) {
      const id = docId(acc, folder, u);
      if (index.ms.has(id)) index.ms.discard(id);
    }
    saveSoon();
  }

  function idsOf(acc, folder) {
    return index.ms.search(MiniSearch.wildcard, { filter: (r) => r.acc === acc && (folder === undefined || r.path === folder) }).map((r) => r.id);
  }

  function removeFolder(acc, folder) {
    for (const id of idsOf(acc, folder)) index.ms.discard(id);
    saveSoon();
  }

  function removeAccount(acc) {
    for (const id of idsOf(acc)) index.ms.discard(id);
    saveSoon();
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
    addSummaries, addText, remove, removeFolder, removeAccount, search, saveNow,
    get filled() { return index.filled; },
    markFilled() { index.filled = true; saveSoon(); },
    get size() { return index.ms.documentCount; },
  };
}
