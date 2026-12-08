import fs from "node:fs";
import path from "node:path";
import { renameWithRetry } from "./safe-json.mjs";

export function isSpam({ choice = "", sender = "unknown", warnings = [] } = {}) {
  if (choice === "spam") return true;
  if (choice === "ok") return false;
  return sender === "fail" && warnings.length > 0;
}

const MAX_CHOICES = 5000;
const MAX_MOVED = 2000;
export const RECENT_DAYS = 3;

export function createSpamMemory(file) {

  let { choices, moved } = load();

  function load() {
    const empty = { choices: {}, moved: {} };
    if (!file) return empty;
    try {
      const raw = JSON.parse(fs.readFileSync(file, "utf8"));
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) return empty;
      return { choices: raw.choices && typeof raw.choices === "object" ? raw.choices : {}, moved: raw.moved && typeof raw.moved === "object" ? raw.moved : {} };
    } catch {
      return empty;
    }
  }

  function save() {
    if (!file) return;
    const tmp = `${file}.${process.pid}.tmp`;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify({ choices, moved }));
    renameWithRetry(tmp, file);
  }

  return {

    mark(acc, address, choice) {
      const who = String(address || "").toLowerCase().trim();
      if (!who) return;
      const { [who]: _old, ...rest } = choices[acc] || {};
      const next = choice === "spam" || choice === "ok" ? { ...rest, [who]: choice } : rest;
      const keys = Object.keys(next);
      const kept = keys.length > MAX_CHOICES ? Object.fromEntries(keys.slice(-MAX_CHOICES).map((k) => [k, next[k]])) : next;
      choices = { ...choices, [acc]: kept };
      save();
    },

    choiceOf(acc, address) {
      const c = choices[acc]?.[String(address || "").toLowerCase().trim()];
      return c === "spam" || c === "ok" ? c : "";
    },

    noteMoved(acc, messageId) {
      const id = String(messageId || "");
      if (!id) return;
      moved = { ...moved, [acc]: [...(moved[acc] || []).filter((x) => x !== id), id].slice(-MAX_MOVED) };
      save();
    },
    wasMoved(acc, messageId) { return Boolean(messageId) && (moved[acc] || []).includes(String(messageId)); },
    forget(acc) {
      const { [acc]: _c, ...restChoices } = choices;
      const { [acc]: _m, ...restMoved } = moved;
      choices = restChoices; moved = restMoved;
      save();
    },
  };
}
