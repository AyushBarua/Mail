import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import { plain, imapAuth } from "./connection.mjs";
import { groupThreads, parseIds, withSentMail } from "./threads.mjs";
import { matchesQuery } from "./mail-cache.mjs";
import { classify, headerMap, KIND_HEADERS, KIND_VERSION, NO_REPLY_RE } from "./mail-kind.mjs";
import { readAuth } from "./sender-check.mjs";

export const PAGE_SIZE = 50;

export const FIRST_PAGE = 300;
const pageSize = (before, query) => (before || query ? PAGE_SIZE : FIRST_PAGE);

const PREFETCH_BATCH = 5;
const TIMEOUT_MS = 20000;
const MAX_THREAD_IDS = 20;

const SPECIAL_ORDER = ["\\Inbox", "\\Flagged", "\\Drafts", "\\Sent", "\\Archive", "\\Junk", "\\Trash"];
const SPECIAL_NAME = { "\\Inbox": "Inbox", "\\Drafts": "Drafts", "\\Sent": "Sent", "\\Archive": "Archive", "\\Junk": "Junk", "\\Trash": "Trash", "\\Flagged": "Starred" };

const addr = (a) => ({ name: a?.name || "", address: (a?.address || "").toLowerCase() });

function folderView(f) {
  const special = f.path.toUpperCase() === "INBOX" ? "\\Inbox" : f.specialUse || "";
  return {
    path: f.path,
    name: SPECIAL_NAME[special] || f.name,
    special,
    unseen: f.status?.unseen ?? 0,
    total: f.status?.messages ?? 0,
  };
}

function hasAttachment(node) {
  if (!node) return false;
  if (node.disposition === "attachment") return true;
  return (node.childNodes || []).some(hasAttachment);
}

export function summary(path, m) {
  const env = m.envelope || {};
  const headerText = m.headers ? m.headers.toString("utf8") : "";
  const refs = parseIds(headerMap(headerText).references);
  const from = (env.from || []).map(addr);
  return {
    key: `${path}:${m.uid}`,
    path,
    uid: m.uid,
    messageId: env.messageId || "",
    inReplyTo: parseIds(env.inReplyTo)[0] || "",
    references: refs,
    subject: env.subject || "",
    from,
    ...classify({ fromAddress: from[0]?.address, fromName: from[0]?.name, headerText, subject: env.subject || "" }),
    kindVersion: KIND_VERSION,

    auth: readAuth(headerText, from[0]?.address),
    to: (env.to || []).map(addr),
    cc: (env.cc || []).map(addr),
    date: dateOf(env.date, m.internalDate),
    seen: m.flags?.has("\\Seen") ?? false,
    flagged: m.flags?.has("\\Flagged") ?? false,
    attachment: hasAttachment(m.bodyStructure),
  };
}

export function dateOf(...candidates) {
  for (const c of candidates) {
    const d = c ? new Date(c) : null;
    if (d && !Number.isNaN(d.getTime())) return d.toISOString();
  }
  return new Date(0).toISOString();
}

const isCurrent = (m) => m?.kindVersion === KIND_VERSION && m.auth !== undefined;

const FETCH_QUERY = { uid: true, envelope: true, flags: true, internalDate: true, bodyStructure: true, headers: ["references", "authentication-results", ...KIND_HEADERS] };

function found(uids) {
  if (!Array.isArray(uids)) throw new Error("The server did not answer the search.");
  return uids;
}

function searchQuery(q) {
  const text = String(q || "").trim();
  if (!text) return { all: true };
  return { or: [{ subject: text }, { from: text }, { to: text }, { body: text }] };
}

const MOVE_TARGETS = new Map([["archive", "\\Archive"], ["trash", "\\Trash"], ["inbox", "\\Inbox"], ["junk", "\\Junk"]]);
const MADE_NAMES = new Map([["archive", "Archive"], ["trash", "Trash"], ["junk", "Junk"]]);

export function createImap(getConnection, cache = null) {
  const clients = new Map();

  function open(id) {
    const pending = (async () => {
      const acc = await getConnection(id);
      const client = new ImapFlow({
        host: acc.imap.host, port: acc.imap.port, secure: acc.imap.secure,

        doSTARTTLS: acc.imap.secure ? undefined : true,
        auth: imapAuth(acc),
        logger: false, connectionTimeout: TIMEOUT_MS, greetingTimeout: TIMEOUT_MS,
      });
      client.on("error", forget);
      client.on("close", forget);
      await client.connect();
      return client;
    })();
    function forget() { if (clients.get(id) === pending) clients.delete(id); }
    clients.set(id, pending);
    return pending.catch((e) => { forget(); throw new Error(plain(e)); });
  }

  async function client(id) {
    for (;;) {
      const existing = clients.get(id);
      if (!existing) return open(id);
      const c = await existing.catch(() => null);
      if (c?.usable) return c;

      if (clients.get(id) === existing) clients.delete(id);
    }
  }

  async function withBox(id, path, fn, readOnly = false) {
    const c = await client(id);
    const lock = await c.getMailboxLock(path, { readOnly });
    try { return await fn(c); } finally { lock.release(); }
  }

  async function folders(id) {
    let result;
    try {
      const c = await client(id);
      const list = await c.list({ statusQuery: { unseen: true, messages: true } });
      const rank = (f) => { const i = SPECIAL_ORDER.indexOf(f.special); return i < 0 ? SPECIAL_ORDER.length : i; };
      result = list
        .filter((f) => !f.flags?.has("\\Noselect") && !f.flags?.has("\\NonExistent"))
        .map(folderView)
        .sort((a, b) => rank(a) - rank(b) || a.path.localeCompare(b.path));
    } catch (e) {
      const saved = cache?.readFolders(id);
      if (saved) return saved;
      throw e;
    }
    cache?.writeFolders(id, result);
    return result;
  }

  const cachedFolders = (id) => cache?.readFolders(id) ?? null;

  function cachedMessages(id, path, { before = 0, query = "" } = {}) {
    if (!cache) return null;
    const items = [...cache.readIndex(id, path).values()].sort((a, b) => a.uid - b.uid);
    if (!items.length) return null;
    const below = items.filter((m) => (!before || m.uid < before) && matchesQuery(m, query));

    const page = before || query ? below.slice(-PAGE_SIZE) : below;
    const more = below.length > page.length;
    const threads = isInbox(path) && !before && !query ? withSentMail(page, cachedSent(id, spanStart(page, more))) : groupThreads(page);
    return { threads, more, next: page[0]?.uid || 0, saved: true };
  }

  async function findSpecial(id, special) {
    const saved = cache?.readFolders(id);
    const known = Array.isArray(saved) ? saved.find((f) => f.special === special) : null;
    if (known) return known;
    const all = await folders(id);
    return all.find((f) => f.special === special) || null;
  }

  const isInbox = (path) => path.toUpperCase() === "INBOX";
  const SENT_CAP = 200;

  async function sentSince(id, since) {
    const sent = await findSpecial(id, "\\Sent");
    if (!sent) return [];
    const inRange = (m) => !since || Date.parse(m.date) >= Date.parse(since);
    try {
      return await withBox(id, sent.path, async (c) => {
        const validity = String(c.mailbox?.uidValidity ?? "");

        const day = since ? new Date(Date.parse(since) - 24 * 3600 * 1000) : null;
        const uids = found(await c.search(day ? { since: day } : { all: true }, { uid: true })).sort((a, b) => a - b).slice(-SENT_CAP);
        const saved = cache ? cache.readIndex(id, sent.path, validity) : new Map();
        const missing = uids.filter((u) => !isCurrent(saved.get(u)));
        if (missing.length) {
          for (const m of await c.fetchAll(missing.join(","), FETCH_QUERY, { uid: true })) saved.set(m.uid, summary(sent.path, m));
          if (cache) cache.writeIndex(id, sent.path, validity, saved);
        }
        return uids.map((u) => saved.get(u)).filter((m) => m && inRange(m));
      }, true);
    } catch {
      return cachedSent(id, since);
    }
  }

  function cachedSent(id, since) {
    const folders = cache?.readFolders(id);
    const sent = Array.isArray(folders) ? folders.find((f) => f.special === "\\Sent") : null;
    if (!sent) return [];
    return [...cache.readIndex(id, sent.path).values()]
      .filter((m) => !since || Date.parse(m.date) >= Date.parse(since))
      .sort((a, b) => a.uid - b.uid).slice(-SENT_CAP);
  }

  async function summariesOf(c, id, path, uids) {
    const validity = String(c.mailbox?.uidValidity ?? "");
    const saved = cache ? cache.readIndex(id, path, validity) : new Map();
    const missing = uids.filter((u) => !isCurrent(saved.get(u)));
    if (missing.length) {
      for (const m of await c.fetchAll(missing.join(","), FETCH_QUERY, { uid: true })) saved.set(m.uid, summary(path, m));
      if (cache) cache.writeIndex(id, path, validity, saved);
    }
    return uids.map((u) => saved.get(u)).filter(Boolean);
  }

  const PEOPLE_CAP = 2000;

  function knownPeople(id) {
    if (!cache) return [];
    const folders = cache.readFolders(id);
    if (!Array.isArray(folders)) return [];
    const people = new Map();
    for (const f of folders) {
      const sent = f.special === "\\Sent";
      if (f.special === "\\Junk" || f.special === "\\Trash") continue;
      for (const m of cache.readIndex(id, f.path).values()) {
        for (const p of sent ? [...(m.to || []), ...(m.cc || [])] : m.from || []) {
          if (!p?.address || NO_REPLY_RE.test(p.address.split("@")[0])) continue;
          const was = people.get(p.address) || { address: p.address, name: "", mailed: 0, seen: 0, last: "" };
          people.set(p.address, {
            ...was,
            name: was.name || p.name || "",
            mailed: was.mailed + (sent ? 1 : 0),
            seen: was.seen + (sent ? 0 : 1),
            last: m.date > was.last ? m.date : was.last,
          });
        }
      }
    }
    return [...people.values()]
      .sort((a, b) => (b.mailed > 0) - (a.mailed > 0) || b.mailed - a.mailed || (b.last > a.last ? 1 : b.last < a.last ? -1 : 0))
      .slice(0, PEOPLE_CAP);
  }

  const HISTORY_CAP = 200;

  async function historyWith(id, address) {
    const who = String(address).toLowerCase();
    const sent = await findSpecial(id, "\\Sent").catch(() => null);
    const sides = [{ path: "INBOX", search: { from: who }, match: (m) => m.from.some((p) => p.address === who) }];
    if (sent) sides.push({ path: sent.path, search: { or: [{ to: who }, { cc: who }] }, match: (m) => [...m.to, ...m.cc].some((p) => p.address === who) });
    const out = [];
    for (const side of sides) {
      try {
        out.push(...await withBox(id, side.path, async (c) => {
          const uids = found(await c.search(side.search, { uid: true })).sort((a, b) => a - b).slice(-HISTORY_CAP);
          return (await summariesOf(c, id, side.path, uids)).filter(side.match);
        }, true));
      } catch {
        if (cache) out.push(...[...cache.readIndex(id, side.path).values()].filter(side.match));
      }
    }
    return out;
  }

  const spanStart = (items, more) => (more && items.length ? items.reduce((a, m) => (Date.parse(m.date) < Date.parse(a) ? m.date : a), items[0].date) : null);

  async function messages(id, path, opts = {}) {
    const page = await folderMessages(id, path, opts);
    if (!isInbox(path) || opts.before || opts.query) return page;
    const items = page.threads.flatMap((t) => t.messages);
    const mine = await sentSince(id, spanStart(items, page.more));
    return { ...page, threads: withSentMail(items, mine) };
  }

  async function folderMessages(id, path, { before = 0, query = "" } = {}) {
    try {
      return await withBox(id, path, async (c) => {
        const validity = String(c.mailbox?.uidValidity ?? "");
        const uids = found(await c.search(searchQuery(query), { uid: true })).sort((a, b) => a - b);
        const below = before ? uids.filter((u) => u < before) : uids;
        const page = below.slice(-pageSize(before, query));
        const saved = cache ? cache.readIndex(id, path, validity) : new Map();
        if (cache && !query) {
          const onServer = new Set(uids);
          const gone = [...saved.keys()].filter((u) => !onServer.has(u));
          for (const u of gone) saved.delete(u);
          cache.removeBodies(id, path, gone);
        }
        const missing = page.filter((u) => !isCurrent(saved.get(u)));
        const known = page.filter((u) => isCurrent(saved.get(u)));
        if (missing.length) {
          for (const m of await c.fetchAll(missing.join(","), FETCH_QUERY, { uid: true })) saved.set(m.uid, summary(path, m));
        }
        if (known.length) {
          for (const m of await c.fetchAll(known.join(","), { uid: true, flags: true }, { uid: true })) {
            const old = saved.get(m.uid);
            if (old && m.flags) saved.set(m.uid, { ...old, seen: m.flags.has("\\Seen"), flagged: m.flags.has("\\Flagged") });
          }
        }
        if (cache) cache.writeIndex(id, path, validity, saved);
        const items = page.map((u) => saved.get(u)).filter(Boolean);
        return { threads: groupThreads(items), more: below.length > page.length, next: page[0] || 0 };
      }, true);
    } catch (e) {
      const local = cachedMessages(id, path, { before, query });
      if (local) return { ...local, offline: true, error: e.message };
      throw e;
    }
  }

  function sameNumbers(c, id, path) {
    if (cache?.checkValidity(id, path, String(c.mailbox?.uidValidity ?? ""))) {
      throw new Error("The server has rebuilt this folder. Refresh the list and try again.");
    }
  }

  const markSavedSeen = (id, path, uids, seen) => {
    const set = new Set(uids);
    cache?.updateItems(id, path, (items) => items.map((m) => (set.has(m.uid) ? { ...m, seen } : m)));
  };

  async function message(id, path, uid, { peek = false } = {}) {
    const saved = cache?.getBody(id, path, uid);
    if (saved) {
      if (!peek) {
        markSavedSeen(id, path, [uid], true);
        withBox(id, path, (c) => c.messageFlagsAdd(String(uid), ["\\Seen"], { uid: true })).catch(() => {});
      }
      return simpleParser(saved);
    }
    return withBox(id, path, async (c) => {
      sameNumbers(c, id, path);
      const dl = await c.download(String(uid), undefined, { uid: true });
      if (!dl?.content) throw new Error("That message is no longer in this folder.");
      const chunks = [];
      for await (const chunk of dl.content) chunks.push(chunk);
      const raw = Buffer.concat(chunks);
      cache?.putBody(id, path, uid, raw);
      if (!peek) {
        await c.messageFlagsAdd(String(uid), ["\\Seen"], { uid: true });
        markSavedSeen(id, path, [uid], true);
      }
      return simpleParser(raw);
    });
  }

  async function setSeen(id, path, uids, seen) {
    if (!uids.length) return true;
    await withBox(id, path, (c) => {
      sameNumbers(c, id, path);
      return (seen ? c.messageFlagsAdd : c.messageFlagsRemove).call(c, uids.join(","), ["\\Seen"], { uid: true });
    });
    markSavedSeen(id, path, uids, seen);
    return true;
  }

  async function move(id, path, uids, target) {
    if (!uids.length) return true;

    const special = MOVE_TARGETS.get(target);
    if (!special) throw new Error("Unknown destination.");
    let dest = (await findSpecial(id, special))?.path;
    if (!dest) {
      const name = MADE_NAMES.get(target) || "Trash";
      const c = await client(id);
      await c.mailboxCreate(name).catch(() => {});
      dest = name;
    }
    if (dest === path) return true;
    await withBox(id, path, async (c) => {
      sameNumbers(c, id, path);

      if ((await c.messageMove(uids.join(","), dest, { uid: true })) === false) throw new Error("The server did not move the mail. It is still where it was.");
    });

    const set = new Set(uids);
    cache?.updateItems(id, path, (items) => items.filter((m) => !set.has(m.uid)));
    cache?.removeBodies(id, path, uids);
    return true;
  }

  async function state(id, path) {
    const c = await client(id);
    const s = await c.status(path, { messages: true, uidNext: true, unseen: true });
    return { messages: s.messages, uidNext: s.uidNext, unseen: s.unseen };
  }

  async function sentReplies(id, ids) {
    const sent = await findSpecial(id, "\\Sent");
    const wanted = (ids || []).slice(0, MAX_THREAD_IDS);
    if (!sent || !wanted.length) return [];
    return withBox(id, sent.path, async (c) => {
      const terms = wanted.flatMap((x) => [{ header: { "in-reply-to": x } }, { header: { references: x } }]);
      const uids = (await c.search({ or: terms }, { uid: true })) || [];
      if (!uids.length) return [];
      const fetched = await c.fetchAll(uids.join(","), FETCH_QUERY, { uid: true });
      return fetched.map((m) => summary(sent.path, m));
    }, true);
  }

  async function appendSent(id, raw) {
    const sent = await findSpecial(id, "\\Sent");
    const c = await client(id);
    const dest = sent?.path || "Sent";
    if (!sent) await c.mailboxCreate(dest).catch(() => {});
    await c.append(dest, raw, ["\\Seen"]);
    return dest;
  }

  async function draftsPath(id) {
    const found = await findSpecial(id, "\\Drafts");
    if (found) return found.path;
    const c = await client(id);
    await c.mailboxCreate("Drafts").catch(() => {});
    return "Drafts";
  }

  const draftUids = (c, draftId) => c.search({ header: { "message-id": draftId } }, { uid: true }).then((u) => u || []);

  function forget(id, path, uids) {
    if (!uids.length) return;
    const gone = new Set(uids);
    cache?.updateItems(id, path, (items) => items.filter((m) => !gone.has(m.uid)));
    cache?.removeBodies(id, path, uids);
  }

  async function saveDraft(id, raw, draftId) {
    const dest = await draftsPath(id);
    const c = await client(id);
    await c.append(dest, raw, ["\\Seen", "\\Draft"]);
    await withBox(id, dest, async (b) => {
      const old = (await draftUids(b, draftId)).sort((x, y) => x - y).slice(0, -1);
      if (old.length) await b.messageDelete(old.join(","), { uid: true });
      forget(id, dest, old);
    });
    return dest;
  }

  async function removeDraft(id, draftId) {
    const dest = await draftsPath(id);
    return withBox(id, dest, async (b) => {
      const uids = await draftUids(b, draftId);
      if (uids.length) await b.messageDelete(uids.join(","), { uid: true });
      forget(id, dest, uids);
      return true;
    });
  }

  async function close(id) {
    const existing = clients.get(id);
    clients.delete(id);
    const c = await existing?.catch(() => null);
    if (c) await c.logout().catch(() => c.close());
  }

  async function closeAll() {
    await Promise.all([...clients.keys()].map(close));
  }

  async function prefetch(id, path, uids) {
    if (!cache) return 0;

    await withBox(id, path, (c) => cache.checkValidity(id, path, String(c.mailbox?.uidValidity ?? "")), true);
    const todo = uids.filter((u) => !cache.hasBody(id, path, u));
    let saved = 0;
    for (let i = 0; i < todo.length; i += PREFETCH_BATCH) {
      const batch = todo.slice(i, i + PREFETCH_BATCH);
      await withBox(id, path, async (c) => {
        for await (const m of c.fetch(batch.join(","), { uid: true, source: true }, { uid: true })) {
          if (m.source) { cache.putBody(id, path, m.uid, m.source); saved++; }
        }
      }, true);
    }
    return saved;
  }

  async function syncNewest(id, path, count) {
    if (!cache) return 0;
    const uids = await withBox(id, path, async (c) => found(await c.search({ all: true }, { uid: true })).sort((a, b) => a - b), true);
    return prefetch(id, path, uids.slice(-count));
  }

  return { folders, cachedFolders, cachedMessages, messages, message, prefetch, syncNewest, setSeen, move, state, sentReplies, historyWith, knownPeople, appendSent, saveDraft, removeDraft, close, closeAll };
}
