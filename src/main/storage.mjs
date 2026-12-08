import fs from "node:fs";
import { writeJson } from "./safe-json.mjs";

const MB = 1024 * 1024;
export const BUDGET_CHOICES_MB = [250, 500, 1000, 2000, 5000];
export const DEFAULT_PREFS = { budgetMB: 500, background: true };

const RAM_MAX_MESSAGES = 40;
const RAM_MAX_BYTES = 80 * MB;
const WARM_MAX = 8;
const FIRST_SYNC_DELAY_MS = 20 * 1000;
const SYNC_EVERY_MS = 10 * 60 * 1000;
const RECENT_PROTECT_MS = 60 * 1000;
const BUDGET_SAVE_INTERVAL = 20;
export const SYNC_BUDGET_RATIO = 0.95;

export const SYNC_COUNTS = { "\\Inbox": 300, "\\Sent": 150, "\\Archive": 150 };

export const SYNC_ORDER = ["\\Archive", "\\Sent", "\\Inbox"];

const ORIG_PUT = Symbol("origPutBody");
const isPrefsObj = (v) => Boolean(v && typeof v === "object" && !Array.isArray(v));

function parsePrefs(text) {
  const saved = JSON.parse(text);
  if (!isPrefsObj(saved)) throw new SyntaxError("storage prefs must be an object");
  return saved;
}

function loadPrefs(prefsFile, log) {
  const apply = (saved) => {
    const out = { ...DEFAULT_PREFS };
    if (BUDGET_CHOICES_MB.includes(saved.budgetMB)) out.budgetMB = saved.budgetMB;
    if (typeof saved.background === "boolean") out.background = saved.background;
    return out;
  };
  let text;
  try {
    text = fs.readFileSync(prefsFile, "utf8");
  } catch (e) {
    if (e.code === "ENOENT") {
      try { return { prefs: apply(parsePrefs(fs.readFileSync(`${prefsFile}.bak`, "utf8"))), corrupt: false }; }
      catch (bakErr) {
        if (bakErr.code === "ENOENT") return { prefs: { ...DEFAULT_PREFS }, corrupt: false };
        log("storage backup settings file is corrupt; keeping in-memory defaults without deleting saved mail");
        return { prefs: { ...DEFAULT_PREFS }, corrupt: true };
      }
    }
    log(`could not read storage settings (${e.code || e.message}); keeping in-memory defaults without deleting saved mail`);
    return { prefs: { ...DEFAULT_PREFS }, corrupt: true };
  }
  try {
    return { prefs: apply(parsePrefs(text)), corrupt: false };
  } catch {
    try { fs.copyFileSync(prefsFile, `${prefsFile}.broken`, fs.constants.COPYFILE_EXCL); } catch {   }
    try { return { prefs: apply(parsePrefs(fs.readFileSync(`${prefsFile}.bak`, "utf8"))), corrupt: false }; }
    catch {
      log("storage settings file is corrupt; keeping in-memory defaults without overwriting file or deleting saved mail");
      return { prefs: { ...DEFAULT_PREFS }, corrupt: true };
    }
  }
}

export function createStorage({ box, cache, listAccounts, prefsFile, log = () => {}, isProtected = () => false }) {

  const loaded = loadPrefs(prefsFile, log);
  let prefs = loaded.prefs;
  let prefsCorrupt = loaded.corrupt;
  const savePrefs = () => {
    prefsCorrupt = false;
    writeJson(prefsFile, prefs, isPrefsObj);
  };

  const ram = new Map();
  const inFlight = new Map();
  const recent = new Map();
  let ramBytes = 0;
  const keyOf = (id, folder, uid) => `${id}\n${folder}\n${uid}`;
  const sizeOf = (parsed) => Buffer.byteLength(String(parsed.html || "")) + Buffer.byteLength(String(parsed.text || ""))
    + (parsed.attachments || []).reduce((n, a) => n + (a.size || a.content?.length || 0), 0);

  function markRecent(key) {
    const now = Date.now();
    recent.set(key, now);
    if (recent.size > RAM_MAX_MESSAGES * 2) {
      for (const [k, t] of recent) if (now - t > RECENT_PROTECT_MS) recent.delete(k);
    }
  }
  function isRecentlyOpened(key) {
    const t = recent.get(key);
    if (t === undefined) return false;
    if (Date.now() - t <= RECENT_PROTECT_MS) return true;
    recent.delete(key);
    return false;
  }

  function remember(key, parsed, seen) {
    forget(key);
    const bytes = sizeOf(parsed);
    if (bytes > RAM_MAX_BYTES / 4) return;
    ram.set(key, { parsed, bytes, seen });
    ramBytes += bytes;
    while (ram.size > RAM_MAX_MESSAGES || ramBytes > RAM_MAX_BYTES) forget(ram.keys().next().value);
  }
  function forget(key) {
    const e = ram.get(key);
    if (!e) return;
    ramBytes -= e.bytes;
    ram.delete(key);
  }

  function fetchMessage(id, folder, uid, { peek = false, isOpen = false } = {}) {
    const key = keyOf(id, folder, uid);
    const existing = inFlight.get(key);
    if (existing) {
      if (!peek) existing.markRead = true;
      return existing.promise.then((parsed) => {
        if (isOpen && !existing.stale) markRecent(key);
        return parsed;
      });
    }
    const entry = { promise: null, peek: Boolean(peek), markRead: false, stale: false };
    entry.promise = box.message(id, folder, uid, { peek: entry.peek }).then((parsed) => {
      if (!entry.stale) {
        const seen = !entry.peek || entry.markRead;
        remember(key, parsed, seen);
        if (isOpen || entry.markRead) markRecent(key);
        if (entry.peek && entry.markRead) {
          box.setSeen(id, folder, [uid], true).catch((e) => log(`marking read failed: ${e.message}`));
        }
      }
      return parsed;
    }).finally(() => {
      if (inFlight.get(key) === entry) inFlight.delete(key);
    });
    inFlight.set(key, entry);
    return entry.promise;
  }

  async function open(id, folder, uid, { peek = false } = {}) {
    const key = keyOf(id, folder, uid);
    const hit = ram.get(key);
    if (hit) {
      ram.delete(key); ram.set(key, hit);
      markRecent(key);
      if (!peek && !hit.seen) {
        hit.seen = true;
        box.setSeen(id, folder, [uid], true).catch((e) => log(`marking read failed: ${e.message}`));
      }
      return hit.parsed;
    }
    return fetchMessage(id, folder, uid, { peek, isOpen: true });
  }

  let warming = null, waiting = null;
  function warm(id, folder, uids) {
    waiting = { id, folder, uids: uids.slice(0, WARM_MAX) };
    if (!warming) warming = drainWarm().finally(() => { warming = null; });
    return warming;
  }
  async function drainWarm() {
    while (waiting) {
      const { id, folder, uids } = waiting;
      waiting = null;
      for (const uid of uids) {
        if (waiting) break;
        const key = keyOf(id, folder, uid);
        if (ram.has(key) || inFlight.has(key)) continue;
        try { await fetchMessage(id, folder, uid, { peek: true, isOpen: false }); }
        catch (e) { log(`warming ${folder} ${uid} failed: ${e.message}`); }
      }
    }
  }

  function dropFromMemory(id, folder, uids) {
    for (const uid of uids) {
      const key = keyOf(id, folder, uid);
      forget(key);
      recent.delete(key);
      const f = inFlight.get(key);
      if (f) { f.stale = true; inFlight.delete(key); }
    }
  }
  function forgetFolder(id, folder) {
    const prefix = `${id}\n${folder}\n`;
    if (waiting && waiting.id === id && waiting.folder === folder) waiting = null;
    for (const key of [...ram.keys()]) if (key.startsWith(prefix)) forget(key);
    for (const key of [...recent.keys()]) if (key.startsWith(prefix)) recent.delete(key);
    for (const [key, f] of [...inFlight.entries()]) if (key.startsWith(prefix)) { f.stale = true; inFlight.delete(key); }
  }
  function forgetAccount(id) {
    const prefix = `${id}\n`;
    if (waiting && waiting.id === id) waiting = null;
    for (const key of [...ram.keys()]) if (key.startsWith(prefix)) forget(key);
    for (const key of [...recent.keys()]) if (key.startsWith(prefix)) recent.delete(key);
    for (const [key, f] of [...inFlight.entries()]) if (key.startsWith(prefix)) { f.stale = true; inFlight.delete(key); }
  }

  let timer = null, syncing = null, lastSync = null, lastError = "";
  let savesSinceBudget = 0, bytesSinceBudget = 0;

  function protectedForBudget(acc, folder, uid) {
    const key = keyOf(acc, folder, uid);
    if (ram.has(key) || inFlight.has(key) || isRecentlyOpened(key)) return true;
    try { return Boolean(isProtected(acc, folder, uid)); } catch { return false; }
  }

  function applyBudget() {
    savesSinceBudget = 0;
    bytesSinceBudget = 0;
    if (prefsCorrupt) return 0;
    const removed = cache.enforceBudget(prefs.budgetMB * MB, protectedForBudget);
    if (removed) log(`removed ${removed} older messages from this computer to stay within ${prefs.budgetMB} MB`);
    return removed;
  }

  function onBodySaved(raw) {
    savesSinceBudget++;
    bytesSinceBudget += typeof raw === "string" ? Buffer.byteLength(raw) : (raw?.byteLength ?? raw?.length ?? 0);
    const byteThreshold = Math.max(1, Math.min(10 * MB, Math.floor(prefs.budgetMB * MB * 0.05)));
    if (!syncing && (savesSinceBudget >= BUDGET_SAVE_INTERVAL || bytesSinceBudget >= byteThreshold)) {
      applyBudget();
    }
  }

  if (cache && typeof cache.putBody === "function") {
    const origPut = cache.putBody[ORIG_PUT] || cache.putBody.bind(cache);
    const wrapped = (acc, folder, uid, raw) => {
      const res = origPut(acc, folder, uid, raw);
      onBodySaved(raw);
      return res;
    };
    wrapped[ORIG_PUT] = origPut;
    try { cache.putBody = wrapped; } catch {   }
  }

  const atSyncBudget = () => cache.usage().bytes >= Math.floor(prefs.budgetMB * MB * SYNC_BUDGET_RATIO);

  async function syncAll() {
    if (!prefs.background) return 0;
    let saved = 0;
    let failed = null;
    const rank = (f) => SYNC_ORDER.indexOf(f.special);
    for (const account of listAccounts()) {
      if (!prefs.background || atSyncBudget()) break;
      try {
        let folders = box.cachedFolders(account.id);
        if (!Array.isArray(folders)) folders = await box.folders(account.id);
        const targets = folders.filter((x) => SYNC_COUNTS[x.special]).sort((a, b) => rank(a) - rank(b));
        for (const f of targets) {
          if (!prefs.background) return saved;
          if (atSyncBudget()) break;
          try { saved += await box.syncNewest(account.id, f.path, SYNC_COUNTS[f.special]); }
          catch (e) { failed = e; }
        }
      } catch (e) { failed = e; }
    }
    if (failed) {
      if (saved) log(`downloaded ${saved} messages ahead`);
      throw failed;
    }
    return saved;
  }

  function syncNow() {
    if (!prefs.background) {
      applyBudget();
      return Promise.resolve();
    }
    if (!syncing) {
      syncing = syncAll()
        .then((saved) => { lastError = ""; if (saved) log(`downloaded ${saved} messages ahead`); })
        .catch((e) => { lastError = e.message; log(`background download stopped: ${e.message}`); })
        .finally(() => { applyBudget(); if (prefs.background) lastSync = new Date(); syncing = null; });
    }
    return syncing;
  }

  function start() {
    applyBudget();
    clearTimeout(timer);
    timer = setTimeout(function tick() { syncNow(); timer = setTimeout(tick, SYNC_EVERY_MS); }, FIRST_SYNC_DELAY_MS);
  }
  function stop() { clearTimeout(timer); timer = null; }

  function status() {
    const u = cache.usage();
    return {
      budgetMB: prefs.budgetMB, budgetChoices: BUDGET_CHOICES_MB, background: prefs.background,
      savedMessages: u.messages, savedBytes: u.bytes,
      memoryMessages: ram.size, memoryBytes: ramBytes,
      syncing: Boolean(syncing), lastSync: lastSync ? lastSync.toISOString() : "", lastError,
    };
  }
  function setBudget(mb) {
    if (!BUDGET_CHOICES_MB.includes(mb)) throw new Error("Pick one of the offered sizes.");
    prefs = { ...prefs, budgetMB: mb };
    savePrefs();
    applyBudget();
    return status();
  }
  function setBackground(on) {
    prefs = { ...prefs, background: Boolean(on) };
    savePrefs();
    if (prefs.background) syncNow();
    return status();
  }

  function clear() {
    cache.clearBodies();
    ram.clear();
    recent.clear();
    for (const f of inFlight.values()) f.stale = true;
    inFlight.clear();
    ramBytes = 0;
    return status();
  }

  return { open, warm, dropFromMemory, forgetAccount, forgetFolder, syncNow, start, stop, status, setBudget, setBackground, clear };
}
