import fs from "node:fs";
import path from "node:path";

const MB = 1024 * 1024;
export const BUDGET_CHOICES_MB = [250, 500, 1000, 2000, 5000];
export const DEFAULT_PREFS = { budgetMB: 500, background: true };

const RAM_MAX_MESSAGES = 40;
const RAM_MAX_BYTES = 80 * MB;
const WARM_MAX = 8;
const FIRST_SYNC_DELAY_MS = 20 * 1000;
const SYNC_EVERY_MS = 10 * 60 * 1000;

export const SYNC_COUNTS = { "\\Inbox": 300, "\\Sent": 150, "\\Archive": 150 };

export function createStorage({ box, cache, listAccounts, prefsFile, log = () => {} }) {

  let prefs = { ...DEFAULT_PREFS };
  try {
    const saved = JSON.parse(fs.readFileSync(prefsFile, "utf8"));
    if (BUDGET_CHOICES_MB.includes(saved.budgetMB)) prefs.budgetMB = saved.budgetMB;
    if (typeof saved.background === "boolean") prefs.background = saved.background;
  } catch {   }
  const savePrefs = () => {
    fs.mkdirSync(path.dirname(prefsFile), { recursive: true });
    fs.writeFileSync(prefsFile, JSON.stringify(prefs));
  };

  const ram = new Map();
  let ramBytes = 0;
  const keyOf = (id, folder, uid) => `${id}\n${folder}\n${uid}`;
  const sizeOf = (parsed) => Buffer.byteLength(String(parsed.html || "")) + Buffer.byteLength(String(parsed.text || ""))
    + (parsed.attachments || []).reduce((n, a) => n + (a.size || a.content?.length || 0), 0);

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

  async function open(id, folder, uid, { peek = false } = {}) {
    const key = keyOf(id, folder, uid);
    const hit = ram.get(key);
    if (hit) {
      ram.delete(key); ram.set(key, hit);
      if (!peek && !hit.seen) {
        hit.seen = true;
        box.setSeen(id, folder, [uid], true).catch((e) => log(`marking read failed: ${e.message}`));
      }
      return hit.parsed;
    }
    const parsed = await box.message(id, folder, uid, { peek });
    remember(key, parsed, !peek);
    return parsed;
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
        if (ram.has(keyOf(id, folder, uid))) continue;
        try { remember(keyOf(id, folder, uid), await box.message(id, folder, uid, { peek: true }), false); }
        catch (e) { log(`warming ${folder} ${uid} failed: ${e.message}`); }
      }
    }
  }

  function dropFromMemory(id, folder, uids) { for (const uid of uids) forget(keyOf(id, folder, uid)); }
  function forgetFolder(id, folder) { for (const key of [...ram.keys()]) if (key.startsWith(`${id}\n${folder}\n`)) forget(key); }
  function forgetAccount(id) { for (const key of [...ram.keys()]) if (key.startsWith(`${id}\n`)) forget(key); }

  let timer = null, syncing = null, lastSync = null, lastError = "";

  async function syncAll() {
    if (!prefs.background) return 0;
    let saved = 0;
    let failed = null;
    for (const account of listAccounts()) {
      try {
        let folders = box.cachedFolders(account.id);
        if (!Array.isArray(folders)) folders = await box.folders(account.id);
        for (const f of folders.filter((x) => SYNC_COUNTS[x.special])) {
          if (!prefs.background) return saved;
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
    if (!syncing) {
      syncing = syncAll()
        .then((saved) => { lastError = ""; if (saved) log(`downloaded ${saved} messages ahead`); })
        .catch((e) => { lastError = e.message; log(`background download stopped: ${e.message}`); })
        .finally(() => { applyBudget(); lastSync = new Date(); syncing = null; });
    }
    return syncing;
  }

  function applyBudget() {
    const removed = cache.enforceBudget(prefs.budgetMB * MB);
    if (removed) log(`removed ${removed} older messages from this computer to stay within ${prefs.budgetMB} MB`);
    return removed;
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
    ramBytes = 0;
    return status();
  }

  return { open, warm, dropFromMemory, forgetAccount, forgetFolder, syncNow, start, stop, status, setBudget, setBackground, clear };
}
