import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

export const MAX_ITEMS = 5000;

const ID = /^[a-z0-9-]{1,40}$/;

export function createCache(root, { onWipe } = {}) {
  const accountDir = (acc) => {
    if (!ID.test(String(acc))) throw new Error("Bad account id.");
    return path.join(root, acc);
  };
  const folderDir = (acc, folder) => path.join(accountDir(acc), crypto.createHash("sha1").update(String(folder)).digest("hex").slice(0, 16));

  const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; } };
  const writeJson = (file, data) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data));
    fs.renameSync(tmp, file);
  };

  function readFolders(acc) { return readJson(path.join(accountDir(acc), "folders.json")); }
  function writeFolders(acc, folders) { writeJson(path.join(accountDir(acc), "folders.json"), folders); }

  function readIndex(acc, folder, uidValidity) {
    const dir = folderDir(acc, folder);

    if (uidValidity !== undefined && checkValidity(acc, folder, uidValidity)) return new Map();
    const data = readJson(path.join(dir, "index.json"));
    return new Map((data?.items || []).map((m) => [m.uid, m]));
  }

  function writeIndex(acc, folder, uidValidity, map) {
    const items = [...map.values()].sort((a, b) => a.uid - b.uid).slice(-MAX_ITEMS);
    writeJson(path.join(folderDir(acc, folder), "index.json"), { uidValidity: String(uidValidity), items });
    writeJson(path.join(folderDir(acc, folder), "validity.json"), String(uidValidity));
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
    if (wiped || known === null || known === undefined) writeJson(path.join(dir, "validity.json"), String(uidValidity));
    return wiped;
  }

  function updateItems(acc, folder, fn) {
    const file = path.join(folderDir(acc, folder), "index.json");
    const data = readJson(file);
    if (!data) return;
    writeJson(file, { ...data, items: fn(data.items || []) });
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
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, raw);
    fs.renameSync(tmp, file);
  }

  function allBodies() {
    const out = [];
    const list = (dir) => { try { return fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; } };
    for (const acc of list(root).filter((d) => d.isDirectory() && ID.test(d.name))) {
      for (const folder of list(path.join(root, acc.name)).filter((d) => d.isDirectory())) {
        const dir = path.join(root, acc.name, folder.name, "bodies");
        for (const f of list(dir).filter((d) => d.isFile() && d.name.endsWith(".eml"))) {
          try {
            const st = fs.statSync(path.join(dir, f.name));
            out.push({ file: path.join(dir, f.name), bytes: st.size, used: st.mtimeMs });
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
      for (const dir of list(path.join(root, acc.name)).filter((d) => d.isDirectory())) {
        const items = readJson(path.join(root, acc.name, dir.name, "index.json"))?.items || [];
        const folder = items[0]?.path;
        if (!folder) continue;
        const bodies = list(path.join(root, acc.name, dir.name, "bodies"))
          .map((f) => /^(\d+)\.eml$/.exec(f.name)).filter(Boolean).map((m) => Number(m[1]));
        out.push({ acc: acc.name, folder, items, bodies });
      }
    }
    return out;
  }

  function usage() {
    const all = allBodies();
    return { messages: all.length, bytes: all.reduce((n, b) => n + b.bytes, 0) };
  }

  function enforceBudget(maxBytes) {
    const all = allBodies().sort((a, b) => a.used - b.used);
    let total = all.reduce((n, b) => n + b.bytes, 0);
    let removed = 0;
    for (const b of all) {
      if (total <= maxBytes) break;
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

  function clearAccount(acc) { fs.rmSync(accountDir(acc), { recursive: true, force: true }); }

  return { readFolders, writeFolders, readIndex, writeIndex, checkValidity, updateItems, getBody, readBody, hasBody, putBody, removeBodies, clearAccount, usage, enforceBudget, clearBodies, savedFolders };
}

export function matchesQuery(m, query) {
  const q = String(query || "").trim().toLowerCase();
  if (!q) return true;
  const people = [...(m.from || []), ...(m.to || []), ...(m.cc || [])].map((p) => `${p.name} ${p.address}`).join(" ");
  return `${m.subject} ${people}`.toLowerCase().includes(q);
}
