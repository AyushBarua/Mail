import path from "node:path";
import { fileURLToPath } from "node:url";

const MAX_LINK = 2048;
const MAILTO_KEYS = new Set(["subject", "body", "cc", "bcc"]);

function filePathOf(url) {
  try {
    const u = new URL(String(url || ""));
    if (u.protocol !== "file:" || u.search) return "";
    u.hash = "";
    const p = path.resolve(fileURLToPath(u));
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
  if (!frame || frame.parent) return false;
  return samePage(frame.url, appUrl);
}

export function isSafeExternal(url) {
  const text = String(url || "");
  if (!text || text.length > MAX_LINK) return false;
  let u;
  try { u = new URL(text); } catch { return false; }
  if (u.protocol === "mailto:") return Boolean(u.pathname) && [...u.searchParams.keys()].every((k) => MAILTO_KEYS.has(k.toLowerCase()));
  if (u.protocol !== "https:" && u.protocol !== "http:") return false;
  return Boolean(u.hostname) && !u.username && !u.password;
}

const ALLOWED = new Set(["clipboard-sanitized-write"]);

export function allowPermission(permission, requestingUrl, appUrl) {
  return ALLOWED.has(permission) && samePage(requestingUrl, appUrl);
}
