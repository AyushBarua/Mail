import fs from "node:fs";
import path from "node:path";

export const MAX_REMEMBERED = 5000;

export function createPictureMemory(file) {
  let keys = null;

  const load = () => {
    if (keys) return keys;
    try {
      const raw = JSON.parse(fs.readFileSync(file, "utf8"));
      keys = new Set(Array.isArray(raw) ? raw.filter((k) => typeof k === "string") : []);
    } catch {
      keys = new Set();
    }
    return keys;
  };

  const save = () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify([...keys]));
    fs.renameSync(tmp, file);
  };

  return {
    has: (key) => Boolean(key) && load().has(key),
    add(key) {
      if (!key) return;
      const set = load();
      set.delete(key);
      set.add(key);
      while (set.size > MAX_REMEMBERED) set.delete(set.values().next().value);
      save();
    },
  };
}

export function pictureKey(account, parsed, folder, uid) {
  const id = String(parsed?.messageId || "").trim();
  return id ? `${account}|${id}` : `${account}|${folder}#${uid}`;
}

export function senderPictureKey(account, address) {
  const who = String(address || "").trim().toLowerCase();
  return who ? `${account}|from:${who}` : "";
}

export const PICTURE_MODES = ["always", "ask"];

export function createPictureMode(file) {
  let mode = null;
  const read = () => {
    if (mode) return mode;
    try { const saved = JSON.parse(fs.readFileSync(file, "utf8")).mode; mode = PICTURE_MODES.includes(saved) ? saved : "always"; }
    catch { mode = "always"; }
    return mode;
  };
  return {
    get: read,
    set(next) {
      if (!PICTURE_MODES.includes(next)) throw new Error("Unknown picture setting.");
      mode = next;
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify({ mode }));
      return mode;
    },
  };
}
