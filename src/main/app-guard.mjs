import path from "node:path";
import { fileURLToPath } from "node:url";

const MAX_LINK = 2048;
const MAILTO_KEYS = new Set(["subject", "body", "cc", "bcc"]);
const CONTROL_CHARS = /[\x00-\x1f\x7f]/;
const MAILTO_ADDR = /^[^\s@,;<>:"/\\-][^\s@,;<>:"/\\]*@[^\s@,;<>:"/\\]+\.[^\s@,;<>:"/\\]{2,}$/;

function filePathOf(url) {
  if (typeof url !== "string" || !url || CONTROL_CHARS.test(url)) return "";
  try {
    const u = new URL(url);

    if (u.protocol !== "file:" || u.hostname || u.search || u.href.includes("?")) return "";
    u.hash = "";
    const p = path.resolve(fileURLToPath(u));
    if (p.includes("\0")) return "";
    return process.platform === "win32" ? p.toLowerCase() : p;
  } catch {
    return "";
  }
}

const samePage = (url, appUrl) => {
  const a = filePathOf(url);
  return Boolean(a) && a === filePathOf(appUrl);
};

export function isAppPage(frame, appUrl) {
  if (!frame || frame.parent || (frame.top && frame.top !== frame)) return false;
  return samePage(frame.url, appUrl);
}

export function isSafeExternal(url) {
  if (typeof url !== "string") return false;
  if (!url || url.length > MAX_LINK || url !== url.trim() || CONTROL_CHARS.test(url)) return false;
  let u;
  try { u = new URL(url); } catch { return false; }
  if (u.protocol === "mailto:") {

    if (u.hash || /^mailto:\/\//i.test(url) || !u.pathname) return false;
    const recipients = u.pathname.split(",");
    if (!recipients.every((r) => MAILTO_ADDR.test(r.trim()))) return false;
    return [...u.searchParams.keys()].every((k) => MAILTO_KEYS.has(k.toLowerCase()));
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return false;
  if (!/^https?:\/\//i.test(url)) return false;
  return Boolean(u.hostname) && !u.username && !u.password;
}

const ALLOWED = new Set(["clipboard-sanitized-write"]);

export function allowPermission(permission, requestingUrl, appUrl) {
  return typeof permission === "string" && ALLOWED.has(permission) && samePage(requestingUrl, appUrl);
}
