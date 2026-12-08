import fs from "node:fs";
import path from "node:path";
import { getDomain } from "tldts";
import { renameWithRetry } from "./safe-json.mjs";

const CR_LF_FOLD = /\r?\n[ \t]+/g;
const MIN_LEARN = 10;
const LEARN_SHARE = 0.8;
const INBOX_KEY = /^INBOX:/i;
const MAX_SEEN = 1000;
const SAVE_DELAY_MS = 5000;

const orgOf = (domain) => {
  const d = String(domain || "").toLowerCase().replace(/^@/, "").replace(/\.$/, "");
  return d ? getDomain(d, { allowPrivateDomains: true }) || d : "";
};

const domainOf = (value) => {
  const v = String(value || "").trim().replace(/^<|>$/g, "").trim().toLowerCase();
  return v.includes("@") ? v.slice(v.lastIndexOf("@") + 1) : v;
};

function topValue(headerText) {
  const lines = String(headerText || "").replace(CR_LF_FOLD, " ").split(/\r?\n/);
  let seenHeader = false;
  for (const l of lines) {
    if (!l) {
      if (seenHeader) break;
      continue;
    }
    seenHeader = true;
    if (/^authentication-results\s*:/i.test(l)) return l.slice(l.indexOf(":") + 1);
  }
  return "";
}

function parseValue(value) {
  const clauses = [];
  let cur = "";
  let depth = 0;
  let inQuote = false;
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    if (inQuote) {
      if (ch === "\\") {
        if (i + 1 >= value.length) return { by: "", methods: [] };
        if (depth === 0) cur += ch + value[i + 1];
        i++;
        continue;
      }
      if (depth === 0) cur += ch;
      if (ch === "\"") inQuote = false;
      continue;
    }
    if (depth > 0) {
      if (ch === "\\") {
        if (i + 1 >= value.length) return { by: "", methods: [] };
        i++;
        continue;
      }
      if (ch === "\"") { inQuote = true; continue; }
      if (ch === "(") { depth++; continue; }
      if (ch === ")") { depth--; if (depth === 0) cur += " "; continue; }
      continue;
    }
    if (ch === "(") { depth = 1; continue; }
    if (ch === ")") return { by: "", methods: [] };
    if (ch === "\"") { inQuote = true; cur += ch; continue; }
    if (ch === ";") { clauses.push(cur); cur = ""; continue; }
    cur += ch;
  }
  if (depth !== 0 || inQuote) return { by: "", methods: [] };
  clauses.push(cur);

  const [first = "", ...parts] = clauses;
  const by = first.trim().split(/\s+/)[0].toLowerCase();
  const methods = [];
  for (const part of parts) {
    const m = part.trim().match(/^([a-z0-9-]+)\s*=\s*([a-z0-9-]+)(.*)$/i);
    if (!m) continue;
    const props = {};

    for (const p of m[3].matchAll(/(?:([a-z0-9-]+(?:\.[a-z0-9-]+)?)\s*=\s*)?((?:"(?:[^"\\]|\\.)*"|[^\s";])+)/gi)) {
      if (!p[1] || !p[1].includes(".")) continue;
      const key = p[1].toLowerCase();
      const val = p[2].replace(/"((?:[^"\\]|\\.)*)"/g, (_, inner) => inner.replace(/\\(.)/g, "$1"));
      props[key] = key in props && props[key] !== val ? "" : val;
    }
    methods.push({ method: m[1].toLowerCase(), result: m[2].toLowerCase(), props });
  }
  return { by, methods };
}

const domainFor = ({ method, props }) => {
  if (method === "dkim") return domainOf(props["header.d"] || props["header.i"]);
  if (method === "spf") return domainOf(props["smtp.mailfrom"] || props["smtp.helo"]);
  if (method === "dmarc") return domainOf(props["header.from"]);
  return "";
};

export function readAuth(headerText, fromAddress) {
  const value = topValue(headerText);
  if (!value) return null;
  const { by, methods } = parseValue(value);
  if (!by) return null;
  const fromDomain = domainOf(fromAddress);
  const fromOrg = orgOf(fromDomain);
  const out = (verdict, reasons = []) => ({ by, verdict, reasons });
  if (!fromOrg) return out("none");

  const dmarcs = methods.filter((m) => m.method === "dmarc");
  const failed = [`The mail says it is from ${fromDomain}, but ${fromDomain} did not confirm it sent it (DMARC failed).`];
  if (dmarcs.some((m) => m.result === "fail")) return out("fail", failed);
  if (dmarcs.length > 1 || methods.filter((m) => m.method === "spf").length > 1) return out("none");
  const dmarc = dmarcs[0];
  if (dmarc?.result === "pass") {
    const said = domainFor(dmarc);
    return out(Boolean(said) && orgOf(said) === fromOrg ? "pass" : "none");
  }

  const aligned = (m) => orgOf(domainFor(m)) === fromOrg;
  if (methods.some((m) => (m.method === "dkim" || m.method === "spf") && m.result === "pass" && aligned(m))) return out("pass");
  const spfFail = methods.find((m) => m.method === "spf" && m.result === "fail" && aligned(m));
  if (spfFail) return out("fail", [`${fromDomain} does not allow the server that sent this mail (SPF failed).`]);
  const dkimFail = methods.find((m) => m.method === "dkim" && m.result === "fail" && aligned(m));
  if (dkimFail) return out("fail", [`The signature for ${fromDomain} on this mail is broken (DKIM failed).`]);
  return out("none");
}

export function senderVerdict(auth, verifier) {
  if (!auth || !verifier || auth.by !== verifier) return "unknown";
  if (auth.verdict === "pass") return "pass";
  if (auth.verdict === "fail") return "fail";
  return "unknown";
}

export function createVerifierMemory(file) {

  const seen = load();
  let timer = null;

  function load() {
    const out = new Map();
    if (!file) return out;
    try {
      const raw = JSON.parse(fs.readFileSync(file, "utf8"));
      for (const [acc, pairs] of Object.entries(raw || {})) {
        if (Array.isArray(pairs)) out.set(acc, new Map(pairs.filter((p) => Array.isArray(p) && typeof p[0] === "string").map(([k, v]) => [k, String(v || "")])));
      }
    } catch {   }
    return out;
  }

  function saveNow() {
    if (timer) { clearTimeout(timer); timer = null; }
    if (!file) return;
    const data = Object.fromEntries([...seen].map(([acc, m]) => [acc, [...m]]));
    const tmp = `${file}.${process.pid}.tmp`;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(tmp, JSON.stringify(data));
      renameWithRetry(tmp, file);
    } catch {
      try { fs.rmSync(tmp, { force: true }); } catch {   }
    }
  }

  const saveSoon = () => {
    if (!file || timer) return;
    timer = setTimeout(saveNow, SAVE_DELAY_MS);
    timer.unref?.();
  };

  return {

    see(acc, summaries) {
      if (!seen.has(acc)) seen.set(acc, new Map());
      const m = seen.get(acc);
      let changed = false;
      for (const s of summaries) {

        if (!s?.key || !INBOX_KEY.test(s.key) || s.auth === undefined) continue;
        const by = s.auth?.by || "";
        if (m.has(s.key) && (m.get(s.key) || !by)) continue;
        m.set(s.key, by);
        changed = true;
      }
      while (m.size > MAX_SEEN) m.delete(m.keys().next().value);
      if (changed) saveSoon();
    },

    verifierOf(acc) {
      const m = seen.get(acc);
      if (!m?.size) return null;
      const counts = new Map();

      for (const by of m.values()) if (by) counts.set(by, (counts.get(by) || 0) + 1);
      let best = null, most = 0;
      for (const [by, n] of counts) if (n > most) { best = by; most = n; }
      return most >= MIN_LEARN && most >= m.size * LEARN_SHARE ? best : null;
    },

    forgetFolder(acc, folder) {
      const m = seen.get(acc);
      if (!m || !folder) return;
      const prefix = `${String(folder).toLowerCase()}:`;
      let changed = false;
      for (const key of [...m.keys()]) {
        if (key.toLowerCase().startsWith(prefix)) {
          m.delete(key);
          changed = true;
        }
      }
      if (changed) saveSoon();
    },
    forget(acc) { seen.delete(acc); saveSoon(); },
    saveNow,
  };
}
