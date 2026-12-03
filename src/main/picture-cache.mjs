import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import net from "node:net";
import dns from "node:dns";
import { Agent, fetch as undiciFetch } from "undici";

export const MAX_PICTURE_BYTES = 5 * 1024 * 1024;
const DEFAULT_BUDGET_BYTES = 500 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 15000;
const PRUNE_EVERY = 50;
const MAX_REDIRECTS = 3;
export const MAX_PICTURES_PER_MAIL = 40;

const v4 = (ip) => ip.split(".").map(Number);
const inV4 = (ip, base, bits) => {
  const a = v4(ip), b = v4(base);
  const n = (x) => ((x[0] << 24) | (x[1] << 16) | (x[2] << 8) | x[3]) >>> 0;
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return (n(a) & mask) === (n(b) & mask);
};
const PRIVATE_V4 = [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16],
  ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["224.0.0.0", 4], ["240.0.0.0", 4]];

const v4FromHex = (hi, lo) => {
  const a = parseInt(hi, 16), b = parseInt(lo, 16);
  return [a >> 8, a & 255, b >> 8, b & 255].join(".");
};

export function isPrivateAddress(ip) {
  const s = String(ip || "").replace(/^\[|\]$/g, "").toLowerCase();
  if (net.isIPv4(s)) return PRIVATE_V4.some(([base, bits]) => inV4(s, base, bits));
  if (!net.isIPv6(s)) return true;
  const mapped = /^(?:0*:)*:?ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(s) || /^::(\d+\.\d+\.\d+\.\d+)$/.exec(s);
  if (mapped) return isPrivateAddress(mapped[1]);

  const hex = /^(?:0*:)*:?ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(s);
  if (hex) return isPrivateAddress(v4FromHex(hex[1], hex[2]));

  if (/^64:ff9b:/.test(s) || /^2002:/.test(s)) return true;
  if (s === "::" || s === "::1") return true;
  return /^f[cd]/.test(s) || /^fe[89ab]/.test(s) || /^ff/.test(s);
}

async function systemLookup(host) {
  return (await dns.promises.lookup(host, { all: true })).map((a) => a.address);
}

const PRIVATE_NETWORK = "That picture is on a private network and is not loaded.";

export function makePublicLookup(resolve = (host) => dns.promises.lookup(host, { all: true })) {
  return (hostname, options, callback) => {
    const cb = typeof options === "function" ? options : callback;
    const all = typeof options === "object" && options?.all;
    resolve(hostname).then((list) => {
      if (!list.length || list.some((a) => isPrivateAddress(a.address))) throw new Error(PRIVATE_NETWORK);
      if (all) cb(null, list);
      else cb(null, list[0].address, list[0].family);
    }).catch((err) => cb(err));
  };
}

export function publicOnlyFetch(resolve) {
  const dispatcher = new Agent({ connect: { lookup: makePublicLookup(resolve) } });
  return (url, init = {}) => undiciFetch(url, { ...init, dispatcher, headers: { "user-agent": "Mozilla/5.0", ...(init.headers || {}) } });
}

async function checkPublic(url, lookupFn) {
  const u = new URL(url);
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error("Not a picture address.");
  const host = u.hostname.replace(/^\[|\]$/g, "");
  const ips = net.isIP(host) ? [host] : await lookupFn(host);
  if (!ips.length || ips.some(isPrivateAddress)) throw new Error(PRIVATE_NETWORK);
}

export function sniffPicture(buf) {
  const b = Buffer.from(buf || []);
  const at = (i, hex) => b.subarray(i, i + hex.length / 2).toString("hex") === hex;
  if (at(0, "89504e470d0a1a0a")) return "image/png";
  if (at(0, "ffd8ff")) return "image/jpeg";
  if (at(0, "474946383761") || at(0, "474946383961")) return "image/gif";
  if (at(0, "52494646") && at(8, "57454250")) return "image/webp";
  if (at(4, "66747970") && /^(avif|avis)$/.test(b.subarray(8, 12).toString("latin1"))) return "image/avif";
  if (at(0, "424d")) return "image/bmp";
  if (at(0, "00000100")) return "image/x-icon";
  return "";
}

async function readCapped(res, max) {
  const announced = Number(res.headers.get("content-length"));
  if (announced > max) throw new Error("The picture is too large to keep.");
  if (!res.body) return Buffer.alloc(0);
  const reader = res.body.getReader();
  const parts = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) { await reader.cancel().catch(() => {}); throw new Error("The picture is too large to keep."); }
    parts.push(Buffer.from(value));
  }
  return Buffer.concat(parts);
}

const IMAGE_TYPE_RE = /^image\/(png|jpe?g|pjpeg|gif|webp|avif|bmp|x-icon|vnd\.microsoft\.icon)$/i;

export function pictureUrls(html) {
  const s = String(html || "");
  const out = new Set();
  for (const m of s.matchAll(/\b(?:src|background)\s*=\s*["']?\s*(https?:\/\/[^"'\s>]+)/gi)) out.add(m[1]);
  for (const m of s.matchAll(/url\(\s*["']?\s*(https?:\/\/[^"')\s]+)/gi)) out.add(m[1]);
  return [...out].map((u) => u.replace(/&amp;/g, "&"));
}

const keyOf = (url) => crypto.createHash("sha256").update(url).digest("hex");

export function createPictureCache(dir, { fetchFn = publicOnlyFetch(), budgetBytes = DEFAULT_BUDGET_BYTES, lookupFn = systemLookup } = {}) {
  const fileOf = (url) => { const k = keyOf(url); return path.join(dir, k.slice(0, 2), k); };
  const pending = new Map();
  let writes = 0;

  setTimeout(() => prune(), 30 * 1000).unref?.();

  function read(url) {
    const file = fileOf(url);
    try {
      const body = fs.readFileSync(file);
      const type = fs.readFileSync(`${file}.type`, "utf8");
      const now = new Date();
      fs.utimesSync(file, now, now);
      return { body, type };
    } catch {
      return null;
    }
  }

  function write(url, body, type) {
    const file = fileOf(url);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, body);
    fs.renameSync(tmp, file);
    fs.writeFileSync(`${tmp}t`, type);
    fs.renameSync(`${tmp}t`, `${file}.type`);
    if (++writes % PRUNE_EVERY === 0) prune();
  }

  function prune() {
    const files = [];
    try {
      for (const sub of fs.readdirSync(dir)) {
        for (const name of fs.readdirSync(path.join(dir, sub))) {
          if (name.endsWith(".type")) continue;
          const file = path.join(dir, sub, name);
          const st = fs.statSync(file);
          files.push({ file, size: st.size, used: st.mtimeMs });
        }
      }
    } catch { return; }
    let total = files.reduce((n, f) => n + f.size, 0);
    for (const f of files.sort((a, b) => a.used - b.used)) {
      if (total <= budgetBytes) break;
      fs.rmSync(f.file, { force: true });
      fs.rmSync(`${f.file}.type`, { force: true });
      total -= f.size;
    }
  }

  async function download(url) {
    const signal = AbortSignal.timeout(FETCH_TIMEOUT_MS);
    let at = url;
    let res = null;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      await checkPublic(at, lookupFn);
      res = await fetchFn(at, { redirect: "manual", signal, headers: { accept: "image/*" }, referrerPolicy: "no-referrer" });
      const next = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
      if (!next) break;
      if (hop === MAX_REDIRECTS) throw new Error("The picture address redirects too many times.");
      at = new URL(next, at).href;
    }
    if (!res.ok) throw new Error(`The picture could not be loaded (${res.status}).`);
    const said = String(res.headers.get("content-type") || "").split(";")[0].trim();

    const vague = !said || /^(application\/octet-stream|binary\/octet-stream|application\/x-download)$/i.test(said);
    if (!IMAGE_TYPE_RE.test(said) && !vague) throw new Error("That address is not a picture.");
    const body = await readCapped(res, MAX_PICTURE_BYTES);
    const type = IMAGE_TYPE_RE.test(said) ? said : sniffPicture(body);
    if (!type) throw new Error("That address is not a picture.");
    write(url, body, type);
    return { body, type };
  }

  async function get(url) {
    if (!/^https?:\/\//i.test(url)) throw new Error("Not a picture address.");
    const kept = read(url);
    if (kept) return kept;
    if (!pending.has(url)) pending.set(url, download(url).finally(() => pending.delete(url)));
    return pending.get(url);
  }

  async function warm(urls, parallel = 3) {
    const todo = [...new Set(urls)].slice(0, MAX_PICTURES_PER_MAIL).filter((u) => /^https?:\/\//i.test(u) && !fs.existsSync(fileOf(u)));
    let saved = 0;
    for (let i = 0; i < todo.length; i += parallel) {
      const results = await Promise.allSettled(todo.slice(i, i + parallel).map(get));
      saved += results.filter((r) => r.status === "fulfilled").length;
    }
    return saved;
  }

  return { get, warm, prune, has: (url) => fs.existsSync(`${fileOf(url)}.type`) };
}
