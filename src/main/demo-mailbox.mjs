import { simpleParser } from "mailparser";
import { groupThreads } from "./threads.mjs";
import fs from "node:fs";
import { classify } from "./mail-kind.mjs";
import { tabFor } from "./sorter.mjs";

export function fromFile(file) {
  let list;
  try { list = JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; }
  if (!Array.isArray(list)) return null;
  return list.map((x, i) => {
    const folder = x.folder || "INBOX";
    const from = x.from || { name: "Someone", address: "someone@example.com" };
    const headerText = Object.entries(x.headers || {}).map(([k, v]) => `${k}: ${v}`).join("\r\n");
    const subject = String(x.subject || "");
    const kind = classify({ fromAddress: from.address, fromName: from.name, headerText, subject }).kind;
    return {
      key: `${folder}:${i + 1}`, path: folder, uid: i + 1, messageId: `<file-${i + 1}@example.com>`, inReplyTo: "", references: [],
      to: [DEMO_ACCOUNT].map((a) => ({ name: a.name, address: a.email })), cc: [], seen: Boolean(x.seen), flagged: false,
      attachment: Boolean(x.file), subject, from: [from], date: new Date(Date.now() - (Number(x.hoursAgo) || 0) * 3600e3).toISOString(),
      kind: tabFor({ subject, from: [from] }, kind),
      text: x.text || "", html: x.html || "",
      files: x.file ? [{ filename: String(x.file), contentType: "application/octet-stream", content: Buffer.from("made-up file") }] : [],
    };
  });
}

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
  { path: "Junk", name: "Junk", special: "\\Junk" },
  { path: "Trash", name: "Trash", special: "\\Trash" },
];

const MOVE_TARGETS = new Map([["archive", "Archive"], ["trash", "Trash"], ["inbox", "INBOX"], ["junk", "Junk"]]);

export function createDemo(file = "") {
  let store = (file && fromFile(file)) || seed();
  let nextUid = Math.max(100, ...store.map((m) => m.uid + 1));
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
      const dest = MOVE_TARGETS.get(target);
      if (!dest) throw new Error("Unknown destination.");
      if (dest === path) return true;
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
    async historyWith(_id, address) {
      const who = String(address || "").toLowerCase();
      const fromThem = listOf("INBOX").filter((m) => (m.from || []).some((p) => (p.address || "").toLowerCase() === who));
      const toThem = listOf("Sent").filter((m) => [...(m.to || []), ...(m.cc || [])].some((p) => (p.address || "").toLowerCase() === who));
      return [...fromThem, ...toThem].map(strip);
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
