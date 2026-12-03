import { simpleParser } from "mailparser";
import { groupThreads } from "./threads.mjs";

export const DEMO_ACCOUNT = {
  id: "demo", name: "Demo", email: "demo@example.com", user: "demo@example.com", preset: "custom",
  imap: { host: "imap.example.com", port: 993, secure: true }, smtp: { host: "smtp.example.com", port: 465, secure: true },
  brandId: null, hasPassword: true, createdAt: "",
};


function seed() {
  return [];
}

const FOLDERS = [
  { path: "INBOX", name: "Inbox", special: "\\Inbox" },
  { path: "Sent", name: "Sent", special: "\\Sent" },
  { path: "Archive", name: "Archive", special: "\\Archive" },
  { path: "Trash", name: "Trash", special: "\\Trash" },
];

export function createDemo() {
  let store = seed();
  let nextUid = 100;
  const listOf = (path) => store.filter((m) => m.path === path);
  const pick = (path, uids) => store.filter((m) => m.path === path && uids.includes(m.uid));
  const strip = ({ text, html, files, ...rest }) => rest;

  return {
    async folders() {
      return FOLDERS.map((f) => ({ ...f, unseen: listOf(f.path).filter((m) => !m.seen).length, total: listOf(f.path).length }));
    },
    async messages(_id, path, { query = "" } = {}) {
      const q = query.trim().toLowerCase();
      const hits = listOf(path).filter((m) => !q || [m.subject, m.text, m.html, ...m.from.map((f) => f.name + f.address)].join(" ").toLowerCase().includes(q));
      return { threads: groupThreads(hits.map(strip)), more: false, next: 0 };
    },
    async message(_id, path, uid, { peek = false } = {}) {
      const m = pick(path, [uid])[0];
      if (!m) throw new Error("That message is no longer in this folder.");
      if (!peek) store = store.map((x) => (x === m ? { ...x, seen: true } : x));
      return {
        subject: m.subject, date: new Date(m.date), from: { value: m.from }, to: { value: m.to }, cc: { value: m.cc },
        html: m.html || false, text: m.text || "", attachments: (m.files || []).map((f) => ({ ...f, size: f.content.length })),
      };
    },
    async setSeen(_id, path, uids, seen) {
      const hit = new Set(pick(path, uids));
      store = store.map((m) => (hit.has(m) ? { ...m, seen } : m));
      return true;
    },
    async move(_id, path, uids, target) {
      const dest = { archive: "Archive", trash: "Trash", inbox: "INBOX" }[target];
      const hit = new Set(pick(path, uids));
      store = store.map((m) => (hit.has(m) ? { ...m, path: dest, uid: nextUid, key: `${dest}:${nextUid++}` } : m));
      return true;
    },
    async state(_id, path) {
      const l = listOf(path);
      return { messages: l.length, uidNext: nextUid, unseen: l.filter((m) => !m.seen).length };
    },
    async sentReplies(_id, ids) {
      const set = new Set(ids);
      return listOf("Sent").filter((m) => set.has(m.inReplyTo) || m.references.some((r) => set.has(r))).map(strip);
    },
    async appendSent(_id, raw) {
      const p = await simpleParser(raw);
      const uid = nextUid++;
      const people = (f) => (f?.value || []).map((a) => ({ name: a.name || "", address: (a.address || "").toLowerCase() }));
      store = [...store, {
        key: `Sent:${uid}`, path: "Sent", uid, messageId: p.messageId || "", inReplyTo: p.inReplyTo || "",
        references: [].concat(p.references || []), subject: p.subject || "", from: people(p.from), to: people(p.to), cc: people(p.cc),
        date: (p.date || new Date()).toISOString(), seen: true, flagged: false, attachment: false, html: p.html || "", text: p.text || "",
      }];
      return "Sent";
    },
    cachedFolders: () => null,
    cachedMessages: () => null,
    syncNewest: async () => 0,
    prefetch: async () => 0,
    async close() {},
    async closeAll() {},
  };
}
