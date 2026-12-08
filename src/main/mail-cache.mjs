import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { renameWithRetry } from "./safe-json.mjs";

export const MAX_ITEMS = 5000;

const ID = /^[a-z0-9-]{1,40}$/;

export function createCache(root, { onWipe, renameOpts } = {}) {
  const accountDir = (acc) => {
    if (!ID.test(String(acc))) throw new Error("Bad account id.");
    return path.join(root, acc);
  };
  const folderKey = (folder) => crypto.createHash("sha1").update(String(folder)).digest("hex").slice(0, 16);
  const folderDir = (acc, folder) => path.join(accountDir(acc), folderKey(folder));

  const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; } };
  const atomicWrite = (file, content) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    try {
      fs.writeFileSync(tmp, content);
    } catch (e) {
      try { fs.rmSync(tmp, { force: true }); } catch {   }
      throw e;
    }
    renameWithRetry(tmp, file, renameOpts);
  };
  const writeJson = (file, data) => atomicWrite(file, JSON.stringify(data));
  const ensureFolderName = (acc, folder) => {
    const file = path.join(folderDir(acc, folder), "folder.json");
    if (!fs.existsSync(file)) writeJson(file, String(folder));
  };

  function readFolders(acc) { return readJson(path.join(accountDir(acc), "folders.json")); }
  function writeFolders(acc, folders) { writeJson(path.join(accountDir(acc), "folders.json"), folders); }

  function readIndex(acc, folder, uidValidity) {
    const dir = folderDir(acc, folder);

    if (uidValidity !== undefined && checkValidity(acc, folder, uidValidity)) return new Map();
    const data = readJson(path.join(dir, "index.json"));
    return new Map((data?.items || []).map((m) => [m.uid, m]));
  }

  function writeIndex(acc, folder, uidValidity, map, { complete = false } = {}) {
    const dir = folderDir(acc, folder);
    const prev = readJson(path.join(dir, "index.json"))?.items || [];
    const items = [...map.values()].sort((a, b) => a.uid - b.uid).slice(-MAX_ITEMS);
    const kept = new Set(items.map((m) => m.uid));
    const dropped = new Set();
    for (const m of prev) if (!kept.has(m.uid)) dropped.add(m.uid);
    for (const uid of map.keys()) if (!kept.has(uid)) dropped.add(uid);
    writeJson(path.join(dir, "index.json"), { uidValidity: String(uidValidity), folder: String(folder), items });
    writeJson(path.join(dir, "validity.json"), String(uidValidity));
    ensureFolderName(acc, folder);
    if (complete) pruneBodies(acc, folder, kept);
    else if (dropped.size) removeBodies(acc, folder, [...dropped]);
  }

  function checkValidity(acc, folder, uidValidity) {
    if (uidValidity === undefined || uidValidity === null || uidValidity === "") return false;
    const dir = folderDir(acc, folder);
    const known = readJson(path.join(dir, "validity.json")) ?? readJson(path.join(dir, "index.json"))?.uidValidity;
    let wiped = false;
    if (known !== null && known !== undefined && String(known) !== String(uidValidity)) {
      fs.rmSync(dir, { recursive: true, force: true });
      onWipe?.(acc, folder);
      wiped = true;
    }
    if (wiped || known === null || known === undefined) {
      writeJson(path.join(dir, "validity.json"), String(uidValidity));
      ensureFolderName(acc, folder);
    }
    return wiped;
  }

  function updateItems(acc, folder, fn) {
    const file = path.join(folderDir(acc, folder), "index.json");
    const data = readJson(file);
    if (!data) return;
    const prev = data.items || [];
    const next = fn(prev);
    const kept = new Set(next.map((m) => m.uid));
    const dropped = prev.filter((m) => !kept.has(m.uid)).map((m) => m.uid);
    writeJson(file, { ...data, items: next });
    if (dropped.length) removeBodies(acc, folder, dropped);
  }

  const bodyFile = (acc, folder, uid) => path.join(folderDir(acc, folder), "bodies", `${Number(uid)}.eml`);

  function getBody(acc, folder, uid) {
    const file = bodyFile(acc, folder, uid);
    try {
      const buf = fs.readFileSync(file);
      const now = new Date();
      fs.utimesSync(file, now, now);
      return buf;
    } catch { return null; }
  }

  function readBody(acc, folder, uid) {
    try { return fs.readFileSync(bodyFile(acc, folder, uid)); } catch { return null; }
  }

  const hasBody = (acc, folder, uid) => fs.existsSync(bodyFile(acc, folder, uid));

  function putBody(acc, folder, uid, raw) {
    const file = bodyFile(acc, folder, uid);
    atomicWrite(file, raw);
    ensureFolderName(acc, folder);
  }

  function folderHashMap(accName) {
    const map = new Map();
    const folders = readJson(path.join(root, accName, "folders.json"));
    if (Array.isArray(folders)) {
      for (const f of folders) if (typeof f?.path === "string" && f.path) map.set(folderKey(f.path), f.path);
    }
    return map;
  }

  function resolveFolder(accName, dirName, indexData, hashMap) {
    const fromItems = indexData?.items?.[0]?.path;
    if (typeof fromItems === "string" && fromItems) return fromItems;
    if (typeof indexData?.folder === "string" && indexData.folder) return indexData.folder;
    const fromMeta = readJson(path.join(root, accName, dirName, "folder.json"));
    if (typeof fromMeta === "string" && fromMeta) return fromMeta;
    return hashMap.get(dirName) || "";
  }

  function allBodies() {
    const out = [];
    const list = (dir) => { try { return fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; } };
    for (const acc of list(root).filter((d) => d.isDirectory() && ID.test(d.name))) {
      let hashMap = null;
      for (const folder of list(path.join(root, acc.name)).filter((d) => d.isDirectory())) {
        const dir = path.join(root, acc.name, folder.name, "bodies");
        const files = list(dir).filter((d) => d.isFile() && d.name.endsWith(".eml"));
        if (!files.length) continue;
        const fromMeta = readJson(path.join(root, acc.name, folder.name, "folder.json"));
        let folderName = typeof fromMeta === "string" ? fromMeta : "";
        if (!folderName) {
          const indexData = readJson(path.join(root, acc.name, folder.name, "index.json"));
          hashMap ||= folderHashMap(acc.name);
          folderName = resolveFolder(acc.name, folder.name, indexData, hashMap);
        }
        for (const f of files) {
          const m = /^(\d+)\.eml$/.exec(f.name);
          const uid = m ? Number(m[1]) : NaN;
          try {
            const st = fs.statSync(path.join(dir, f.name));
            out.push({ file: path.join(dir, f.name), acc: acc.name, folder: folderName, uid, bytes: st.size, used: st.mtimeMs });
          } catch {   }
        }
      }
    }
    return out;
  }

  function savedFolders() {
    const out = [];
    const list = (dir) => { try { return fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; } };
    for (const acc of list(root).filter((d) => d.isDirectory() && ID.test(d.name))) {
      const hashMap = folderHashMap(acc.name);
      for (const dir of list(path.join(root, acc.name)).filter((d) => d.isDirectory())) {
        const indexData = readJson(path.join(root, acc.name, dir.name, "index.json"));
        const items = Array.isArray(indexData?.items) ? indexData.items : [];
        const bodies = list(path.join(root, acc.name, dir.name, "bodies"))
          .map((f) => /^(\d+)\.eml$/.exec(f.name)).filter(Boolean).map((m) => Number(m[1]));
        if (!items.length && !bodies.length) continue;
        const folder = resolveFolder(acc.name, dir.name, indexData, hashMap);
        if (!folder) continue;
        out.push({ acc: acc.name, folder, items, bodies });
      }
    }
    return out;
  }

  function usage() {
    const all = allBodies();
    return { messages: all.length, bytes: all.reduce((n, b) => n + b.bytes, 0) };
  }

  function enforceBudget(maxBytes, opts) {
    const isProtected = typeof opts === "function" ? opts : opts?.isProtected;
    const all = allBodies().sort((a, b) => a.used - b.used);
    let total = all.reduce((n, b) => n + b.bytes, 0);
    let removed = 0;
    for (const b of all) {
      if (total <= maxBytes) break;
      if (isProtected) {
        let skip = false;
        try { skip = Boolean(isProtected(b.acc, b.folder, b.uid)); } catch { skip = false; }
        if (skip) continue;
      }
      fs.rmSync(b.file, { force: true });
      total -= b.bytes;
      removed++;
    }
    return removed;
  }

  function clearBodies() {
    for (const b of allBodies()) fs.rmSync(b.file, { force: true });
  }

  function removeBodies(acc, folder, uids) {
    for (const uid of uids) fs.rmSync(bodyFile(acc, folder, uid), { force: true });
  }

  function pruneBodies(acc, folder, validUids) {
    if (validUids == null) return [];
    const valid = validUids instanceof Set ? validUids : new Set(validUids);
    const dir = path.join(folderDir(acc, folder), "bodies");
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; }
    const removed = [];
    for (const f of entries) {
      const m = f.isFile() && /^(\d+)\.eml$/.exec(f.name);
      if (!m) continue;
      const uid = Number(m[1]);
      if (!valid.has(uid)) {
        fs.rmSync(path.join(dir, f.name), { force: true });
        removed.push(uid);
      }
    }
    return removed;
  }

  function clearAccount(acc) { fs.rmSync(accountDir(acc), { recursive: true, force: true }); }

  return { readFolders, writeFolders, readIndex, writeIndex, checkValidity, updateItems, getBody, readBody, hasBody, putBody, removeBodies, pruneBodies, clearAccount, usage, enforceBudget, clearBodies, savedFolders };
}

export function matchesQuery(m, query) {
  const q = String(query || "").trim().toLowerCase();
  if (!q) return true;
  const people = [...(m.from || []), ...(m.to || []), ...(m.cc || [])].map((p) => `${p.name} ${p.address}`).join(" ");
  return `${m.subject} ${people}`.toLowerCase().includes(q);
}
