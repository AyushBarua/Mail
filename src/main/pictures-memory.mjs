import fs from "node:fs";
import path from "node:path";
import { readJson, writeJson, renameWithRetry } from "./safe-json.mjs";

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
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify([...keys]));
    renameWithRetry(tmp, file);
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
  const base = `${account}|${folder}#${uid}`;
  return id ? `${base}|${id}` : base;
}

export function senderPictureKey(account, address) {
  const who = String(address || "").trim().toLowerCase();
  return who ? `${account}|from:${who}` : "";
}

export const PICTURE_MODES = ["always", "ask"];

const isModeRecord = (v) => Boolean(v && typeof v === "object" && !Array.isArray(v) && PICTURE_MODES.includes(v.mode));

export function createPictureMode(file) {
  let mode = null;
  const read = () => {
    if (mode) return mode;
    try {
      const saved = readJson(file, isModeRecord);
      mode = saved ? saved.mode : "always";
    } catch { mode = "always"; }
    return mode;
  };
  return {
    get: read,
    set(next) {
      if (!PICTURE_MODES.includes(next)) throw new Error("Unknown picture setting.");
      mode = next;
      writeJson(file, { mode }, isModeRecord);
      return mode;
    },
  };
}
