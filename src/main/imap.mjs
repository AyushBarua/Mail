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
const SOCKET_TIMEOUT_MS = 60000;
const LOGOUT_TIMEOUT_MS = 2000;
const FAIL_COOLDOWN_MS = 5000;
const MAX_THREAD_IDS = 20;
const DAY_MS = 24 * 3600 * 1000;
const SENT_MIN_WINDOW_MS = 7 * DAY_MS;
const SENT_MAX_WINDOW_MS = 30 * DAY_MS;

const SPECIAL_ORDER = ["\\Inbox", "\\Flagged", "\\Drafts", "\\Sent", "\\Archive", "\\Junk", "\\Trash"];
const SPECIAL_NAME = { "\\Inbox": "Inbox", "\\Drafts": "Drafts", "\\Sent": "Sent", "\\Archive": "Archive", "\\Junk": "Junk", "\\Trash": "Trash", "\\Flagged": "Starred" };
const KNOWN_SPECIALS = new Set([...SPECIAL_ORDER, "\\All"]);
const GMAIL_ALL_MAIL_RE = /^\[(gmail|google mail)\]\/all mail$/i;

const FALLBACK_NAMES = [
  ["\\Sent", ["sent", "sent items", "sent mail", "sent messages"]],
  ["\\Drafts", ["drafts", "draft"]],
  ["\\Trash", ["trash", "deleted items", "deleted messages", "deleted", "bin"]],
  ["\\Junk", ["junk", "junk mail", "junk email", "junk e-mail", "spam"]],
  ["\\Archive", ["archive", "archives"]],
];

const FATAL_CODES = new Set([
  "ETIMEOUT", "ETIMEDOUT", "ECONNRESET", "EPIPE", "ECONNREFUSED", "ENOTFOUND",
  "EHOSTUNREACH", "ENETUNREACH", "EAI_AGAIN", "ECONNABORTED", "ERR_SOCKET_CLOSED",
  "NoConnection", "ConnectionClosed",
]);

function isFatalClientError(err, client) {
  if (!client?.usable) return true;
  if (err?.code && FATAL_CODES.has(err.code)) return true;
  return /socket timeout|timed? ?out|connection closed|not connected|socket hang up/i.test(String(err?.message || ""));
}

const isAllMailFolder = (f) => Boolean(
  f && (f.allMail || f.special === "\\All" || f.specialUse === "\\All" || GMAIL_ALL_MAIL_RE.test(String(f.path || ""))),
);

function fallbackLeaf(f) {
  const rawPath = String(f.path || "");
  const delim = f.delimiter || (rawPath.includes("/") ? "/" : rawPath.includes(".") ? "." : "");
  const parts = delim ? rawPath.split(delim).filter(Boolean) : [rawPath];
  if (parts.length === 1) return parts[0].trim().toLowerCase();
  if (parts.length === 2 && (parts[0].toUpperCase() === "INBOX" || /^\[(gmail|google mail)\]$/i.test(parts[0]))) {
    return parts[1].trim().toLowerCase();
  }
  return "";
}

const addr = (a) => ({ name: a?.name || "", address: (a?.address || "").toLowerCase() });

function folderView(f, specialOverride, allMail = false) {
  const special = specialOverride !== undefined
    ? specialOverride
    : (f.path.toUpperCase() === "INBOX" ? "\\Inbox" : (KNOWN_SPECIALS.has(f.specialUse) ? f.specialUse : ""));
  return {
    path: f.path,
    name: SPECIAL_NAME[special] || f.name,
    special,
    ...(allMail ? { allMail: true } : {}),
    unseen: f.status?.unseen ?? 0,
    total: f.status?.messages ?? 0,
  };
}

export function normalizeFolders(list) {
  const selectable = (list || []).filter((f) => !f.flags?.has("\\Noselect") && !f.flags?.has("\\NonExistent"));
  const entries = selectable.map((f) => {
    const special = f.path.toUpperCase() === "INBOX"
      ? "\\Inbox"
      : (KNOWN_SPECIALS.has(f.specialUse) ? f.specialUse : "");
    return { raw: f, special, allMail: f.specialUse === "\\All" || GMAIL_ALL_MAIL_RE.test(String(f.path || "")) };
  });

  const claimed = new Set(entries.map((e) => e.special).filter((s) => s && s !== "\\All"));

  if (!claimed.has("\\Archive")) {
    const allEntry = entries.find((e) => e.special === "\\All") || entries.find((e) => !e.special && e.allMail);
    if (allEntry) {
      allEntry.special = "\\Archive";
      allEntry.allMail = true;
      claimed.add("\\Archive");
    }
  }

  for (const [role, names] of FALLBACK_NAMES) {
    if (claimed.has(role)) continue;
    let chosen = null;
    for (const candidate of names) {
      chosen = entries.find((e) => !e.special && fallbackLeaf(e.raw) === candidate);
      if (chosen) break;
    }
    if (chosen) {
      chosen.special = role;
      claimed.add(role);
    }
  }

  const rank = (f) => { const i = SPECIAL_ORDER.indexOf(f.special); return i < 0 ? SPECIAL_ORDER.length : i; };
  return entries
    .map((e) => folderView(e.raw, e.special, e.allMail))
    .sort((a, b) => rank(a) - rank(b) || a.path.localeCompare(b.path));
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

function isAuthFailure(err) {
  if (!err) return false;
  if (err.code === "SIGN_IN_NEEDED" || err.authenticationFailed) return true;
  const msg = String(err.responseText || err.response || err.message || "");
  return /sign in with google again|address or password was not accepted/i.test(msg)
    || (/auth|credentials|password|login|oauth|token/i.test(msg) && /fail|invalid|incorrect|denied|rejected|revoked|expired/i.test(msg));
}

export function createImap(getConnection, cache = null, opts = {}) {
  const ImapClient = opts.ImapClient || ImapFlow;
  const now = opts.now || (() => Date.now());
  const socketTimeoutMs = opts.socketTimeoutMs ?? SOCKET_TIMEOUT_MS;
  const failCooldownMs = opts.failCooldownMs ?? FAIL_COOLDOWN_MS;
  const logoutTimeoutMs = opts.logoutTimeoutMs ?? LOGOUT_TIMEOUT_MS;
  const onAuthFailure = typeof opts.onAuthFailure === "function" ? opts.onAuthFailure : null;

  const clients = new Map();
  const recentFailures = new Map();
  const folderCache = new Map();

  function forgetEntry(id, entry) {
    if (clients.get(id) === entry) clients.delete(id);
  }

  function dropEntry(id, entry) {
    forgetEntry(id, entry);
    const raw = entry?.client || entry?.raw;
    if (raw) { try { raw.close?.(); } catch {   } }
  }

  function open(id) {
    const entry = { promise: null, connecting: true, raw: null, client: null, closed: false };
    const connectOnce = async () => {
      const acc = await getConnection(id);
      if (entry.closed) throw new Error("Connection closed.");
      const c = new ImapClient({
        host: acc.imap.host, port: acc.imap.port, secure: acc.imap.secure,

        doSTARTTLS: acc.imap.secure ? undefined : true,
        auth: imapAuth(acc),
        logger: false, connectionTimeout: TIMEOUT_MS, greetingTimeout: TIMEOUT_MS, socketTimeout: socketTimeoutMs,
      });
      entry.raw = c;
      c.on?.("error", () => { if (!entry.connecting) dropEntry(id, entry); });
      c.on?.("close", () => { if (!entry.connecting) forgetEntry(id, entry); });
      try {
        await c.connect();
      } catch (e) {
        try { c.close?.(); } catch {   }
        if (entry.raw === c) entry.raw = null;
        throw Object.assign(e instanceof Error ? e : new Error(String(e)), { _usedAccessToken: Boolean(acc.accessToken) });
      }
      return c;
    };
    const promise = (async () => {
      let c;
      try {
        c = await connectOnce();
      } catch (e) {

        if (!entry.closed && e?._usedAccessToken && isAuthFailure(e) && onAuthFailure) {
          onAuthFailure(id);
          c = await connectOnce();
        } else {
          throw e;
        }
      }
      if (entry.closed) {
        try { c.close?.(); } catch {   }
        throw new Error("Connection closed.");
      }
      entry.connecting = false;
      entry.client = c;
      recentFailures.delete(id);
      return c;
    })().catch((e) => {
      const msg = plain(e);
      const code = e?.code || "";
      if (clients.get(id) === entry) {
        clients.delete(id);
        if (!entry.closed) recentFailures.set(id, { at: now(), error: msg, code });
      }
      if (entry.raw) { try { entry.raw.close?.(); } catch {   } }
      const out = new Error(msg);
      if (code) out.code = code;
      throw out;
    });
    entry.promise = promise;
    clients.set(id, entry);
    return entry;
  }

  async function clientEntry(id) {
    const existing = clients.get(id);
    if (existing) {
      if (existing.connecting) {
        await existing.promise;
        return existing;
      }
      const c = await existing.promise.catch(() => null);
      if (c?.usable) return existing;

      if (clients.get(id) === existing) clients.delete(id);
    }
    const raced = clients.get(id);
    if (raced) {
      await raced.promise;
      return raced;
    }
    const recent = recentFailures.get(id);
    if (recent) {
      if (now() - recent.at < failCooldownMs) {
        const err = new Error(recent.error);
        if (recent.code) err.code = recent.code;
        throw err;
      }
      recentFailures.delete(id);
    }
    const fresh = open(id);
    await fresh.promise;
    return fresh;
  }

  async function withClient(id, fn) {
    const entry = await clientEntry(id);
    const c = entry.client;
    try {
      return await fn(c);
    } catch (e) {
      if (isFatalClientError(e, c)) dropEntry(id, entry);
      throw e;
    }
  }

  async function withBox(id, path, fn, readOnly = false) {
    return withClient(id, async (c) => {
      const lock = await c.getMailboxLock(path, { readOnly });
      try { return await fn(c); }
      finally { try { lock?.release(); } catch {   } }
    });
  }

  async function folders(id) {
    let result;
    try {
      const list = await withClient(id, (c) => c.list({ statusQuery: { unseen: true, messages: true } }));
      result = normalizeFolders(list);
    } catch (e) {
      const saved = cache?.readFolders(id) || folderCache.get(id);
      if (saved) return saved;
      throw e;
    }
    folderCache.set(id, result);
    cache?.writeFolders(id, result);
    return result;
  }

  const cachedFolders = (id) => cache?.readFolders(id) ?? folderCache.get(id) ?? null;

  function findInList(list, special) {
    if (!Array.isArray(list)) return null;
    const exact = list.find((f) => f.special === special);
    if (exact) return exact;
    if (special === "\\Archive") return list.find((f) => isAllMailFolder(f)) || null;
    if (special === "\\Inbox") return list.find((f) => String(f.path || "").toUpperCase() === "INBOX") || null;
    return null;
  }

  function cachedSpecial(id, special) {
    return findInList(cache?.readFolders(id), special) || findInList(folderCache.get(id), special);
  }

  function rememberCreatedFolder(id, path, special) {
    const entry = { path, name: SPECIAL_NAME[special] || path, special, unseen: 0, total: 0 };
    const existing = cachedFolders(id);
    if (!Array.isArray(existing) || existing.some((f) => f.path === path)) return;
    const rank = (f) => { const i = SPECIAL_ORDER.indexOf(f.special); return i < 0 ? SPECIAL_ORDER.length : i; };
    const next = [...existing, entry].sort((a, b) => rank(a) - rank(b) || a.path.localeCompare(b.path));
    folderCache.set(id, next);
    cache?.writeFolders(id, next);
  }

  function cachedMessages(id, path, { before = 0, query = "" } = {}) {
    if (!cache) return null;
    const items = [...cache.readIndex(id, path).values()].sort((a, b) => a.uid - b.uid);
    if (!items.length) return null;
    const below = items.filter((m) => (!before || m.uid < before) && matchesQuery(m, query));
    const page = below.slice(-pageSize(before, query));
    const more = below.length > page.length;
    const threads = isInbox(path) && !before && !query
      ? withSentMail(page, cachedSent(id, spanStart(page, more), page))
      : groupThreads(page);
    return { threads, more, next: page[0]?.uid || 0, saved: true };
  }

  async function findSpecial(id, special) {
    const known = cachedSpecial(id, special);
    if (known) return known;
    const all = await folders(id);
    return findInList(all, special);
  }

  const isInbox = (path) => path.toUpperCase() === "INBOX";
  const SENT_CAP = 200;

  async function sentSince(id, since, pageItems = []) {
    const sent = await findSpecial(id, "\\Sent").catch(() => cachedSpecial(id, "\\Sent"));
    if (!sent) return [];
    const inRange = (m) => !since || Date.parse(m.date) >= Date.parse(since);
    try {
      return await withBox(id, sent.path, async (c) => {
        const validity = String(c.mailbox?.uidValidity ?? "");

        const day = since ? new Date(Date.parse(since) - DAY_MS) : null;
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
      return cachedSent(id, since, pageItems);
    }
  }

  function cachedSent(id, since, pageItems = []) {
    if (!cache) return [];
    const sent = cachedSpecial(id, "\\Sent");
    if (!sent) return [];
    const sinceMs = since ? Date.parse(since) : 0;
    const threadIdsInPage = new Set();
    for (const m of pageItems) {
      if (m.messageId) threadIdsInPage.add(m.messageId);
      if (m.inReplyTo) threadIdsInPage.add(m.inReplyTo);
      for (const r of m.references || []) threadIdsInPage.add(r);
    }
    const belongsToPage = (m) =>
      (m.inReplyTo && threadIdsInPage.has(m.inReplyTo))
      || (m.references || []).some((r) => threadIdsInPage.has(r));
    return [...cache.readIndex(id, sent.path).values()]
      .filter((m) => (!sinceMs || Date.parse(m.date) >= sinceMs) || belongsToPage(m))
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

  function spanStart(items, more) {
    if (!items.length) return new Date(now() - SENT_MAX_WINDOW_MS).toISOString();
    let oldest = Infinity;
    let newest = -Infinity;
    for (const m of items) {
      const t = Date.parse(m.date);
      if (Number.isNaN(t)) continue;
      if (t < oldest) oldest = t;
      if (t > newest) newest = t;
    }
    if (!Number.isFinite(oldest)) return new Date(now() - SENT_MAX_WINDOW_MS).toISOString();
    if (more) return new Date(oldest).toISOString();
    const bounded = Math.max(Math.min(oldest, newest - SENT_MIN_WINDOW_MS), newest - SENT_MAX_WINDOW_MS);
    return new Date(bounded).toISOString();
  }

  async function messages(id, path, opts = {}) {
    const page = await folderMessages(id, path, opts);
    if (page.offline || !isInbox(path) || opts.before || opts.query) return page;
    const items = page.threads.flatMap((t) => t.messages);
    const mine = await sentSince(id, spanStart(items, page.more), items);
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
      if (local) return { ...local, offline: true, authError: isAuthFailure(e), error: e.message };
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
        withBox(id, path, (c) => {
          sameNumbers(c, id, path);
          return c.messageFlagsAdd(String(uid), ["\\Seen"], { uid: true });
        }).catch(() => {});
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
    let dest;
    if (target === "inbox") {
      dest = cachedSpecial(id, "\\Inbox")?.path || "INBOX";
    } else {
      dest = (await findSpecial(id, special))?.path;
      if (!dest) {
        const name = MADE_NAMES.get(target) || "Trash";
        await withClient(id, (c) => c.mailboxCreate(name).catch(() => {}));
        rememberCreatedFolder(id, name, special);
        dest = name;
      }
    }
    if (dest === path) return true;
    const sourceFolder = cachedFolders(id)?.find((f) => f.path === path);
    const copyFromAllMail = target === "inbox" && (isAllMailFolder(sourceFolder) || GMAIL_ALL_MAIL_RE.test(String(path || "")));
    await withBox(id, path, async (c) => {
      sameNumbers(c, id, path);

      const res = copyFromAllMail
        ? await c.messageCopy(uids.join(","), dest, { uid: true })
        : await c.messageMove(uids.join(","), dest, { uid: true });

      if (res === false) throw new Error("The server did not move the mail. It is still where it was.");
    });
    if (!copyFromAllMail) {

      const set = new Set(uids);
      cache?.updateItems(id, path, (items) => items.filter((m) => !set.has(m.uid)));
      cache?.removeBodies(id, path, uids);
    }
    return true;
  }

  async function state(id, path) {
    const s = await withClient(id, (c) => c.status(path, { messages: true, uidNext: true, unseen: true }));
    return { messages: s.messages, uidNext: s.uidNext, unseen: s.unseen };
  }

  function cachedSentReplies(id, sentPath, wanted) {
    if (!cache || !sentPath) return [];
    const set = new Set(wanted);
    return [...cache.readIndex(id, sentPath).values()]
      .filter((m) => set.has(m.inReplyTo) || (m.references || []).some((r) => set.has(r)));
  }

  async function sentReplies(id, ids) {
    const unique = [...new Set((ids || []).filter(Boolean))];
    const wanted = unique.slice(-MAX_THREAD_IDS);
    if (!wanted.length) return [];
    const sent = await findSpecial(id, "\\Sent").catch(() => cachedSpecial(id, "\\Sent"));
    if (!sent) return [];
    try {
      return await withBox(id, sent.path, async (c) => {
        const terms = wanted.flatMap((x) => [{ header: { "in-reply-to": x } }, { header: { references: x } }]);
        const uids = found(await c.search({ or: terms }, { uid: true })).sort((a, b) => a - b);
        if (!uids.length) return [];
        return summariesOf(c, id, sent.path, uids);
      }, true);
    } catch {
      return cachedSentReplies(id, sent.path, unique);
    }
  }

  async function appendSent(id, raw) {
    const sent = await findSpecial(id, "\\Sent");
    const dest = sent?.path || "Sent";
    await withClient(id, async (c) => {
      if (!sent) {
        await c.mailboxCreate(dest).catch(() => {});
        rememberCreatedFolder(id, dest, "\\Sent");
      }
      await c.append(dest, raw, ["\\Seen"]);
    });
    return dest;
  }

  async function draftsPath(id) {
    const found = await findSpecial(id, "\\Drafts");
    if (found) return found.path;
    await withClient(id, (c) => c.mailboxCreate("Drafts").catch(() => {}));
    rememberCreatedFolder(id, "Drafts", "\\Drafts");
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
    await withClient(id, (c) => c.append(dest, raw, ["\\Seen", "\\Draft"]));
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

  async function teardownClient(c) {
    if (!c) return;
    if (!c.usable || typeof c.logout !== "function") {
      try { c.close?.(); } catch {   }
      return;
    }
    let timer;
    try {
      await Promise.race([
        c.logout(),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error("logout timeout")), logoutTimeoutMs);
          timer.unref?.();
        }),
      ]);
    } catch {
      try { c.close?.(); } catch {   }
    } finally {
      clearTimeout(timer);
    }
  }

  async function close(id) {
    const existing = clients.get(id);
    clients.delete(id);
    recentFailures.delete(id);
    folderCache.delete(id);
    if (!existing) return;
    existing.closed = true;
    if (existing.connecting && existing.raw) {
      try { existing.raw.close?.(); } catch {   }
    }
    const c = await existing.promise.catch(() => null);
    await teardownClient(c || existing.raw);
  }

  async function closeAll() {
    recentFailures.clear();
    folderCache.clear();
    await Promise.all([...clients.keys()].map(close));
  }

  async function prefetch(id, path, uids) {
    if (!cache || !uids?.length) return 0;

    const wiped = await withBox(id, path, (c) => cache.checkValidity(id, path, String(c.mailbox?.uidValidity ?? "")), true);
    if (wiped) return 0;
    const todo = uids.filter((u) => !cache.hasBody(id, path, u));
    let saved = 0;
    for (let i = 0; i < todo.length; i += PREFETCH_BATCH) {
      const batch = todo.slice(i, i + PREFETCH_BATCH);
      let aborted = false;
      await withBox(id, path, async (c) => {
        if (cache.checkValidity(id, path, String(c.mailbox?.uidValidity ?? ""))) {
          aborted = true;
          return;
        }
        for await (const m of c.fetch(batch.join(","), { uid: true, source: true }, { uid: true })) {
          if (m.source) { cache.putBody(id, path, m.uid, m.source); saved++; }
        }
      }, true);
      if (aborted) return 0;
    }
    return saved;
  }

  async function syncNewest(id, path, count) {
    if (!cache || !count || count < 1) return 0;
    const uids = await withBox(id, path, async (c) => {
      cache.checkValidity(id, path, String(c.mailbox?.uidValidity ?? ""));
      return found(await c.search({ all: true }, { uid: true })).sort((a, b) => a - b);
    }, true);
    return prefetch(id, path, uids.slice(-count));
  }

  return { folders, cachedFolders, cachedMessages, messages, message, prefetch, syncNewest, setSeen, move, state, sentReplies, historyWith, knownPeople, appendSent, saveDraft, removeDraft, close, closeAll };
}
