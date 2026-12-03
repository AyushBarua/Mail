import { protocol } from "electron";
import crypto from "node:crypto";
import { buildViewDoc, viewCsp } from "./render-mail.mjs";

export const SCHEME = "mail-view";

const MAX_DOCS = 400;

const MAX_DOC_BYTES = 150 * 1024 * 1024;

const docs = new Map();
let docBytes = 0;

export function registerScheme() {
  protocol.registerSchemesAsPrivileged([{ scheme: SCHEME, privileges: { standard: true, secure: true } }]);
}

let pictures = null;

export function usePictureCache(cache) { pictures = cache; }

const PIC_PREFIX = `${SCHEME}://pic/`;

export const DOC_PREFIX = `${SCHEME}://doc/`;

export const PICTURE_CSP = "default-src 'none'; sandbox";
const picAddress = (url) => PIC_PREFIX + Buffer.from(url.replace(/&amp;/g, "&")).toString("base64url");

export function throughPictureStore(doc) {
  if (!pictures) return doc;
  return doc

    .replace(/\ssrcset\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/(\b(?:src|background)\s*=\s*["']?\s*)(https?:\/\/[^"'\s>]+)/gi, (m, lead, url) => lead + picAddress(url))
    .replace(/(url\(\s*["']?\s*)(https?:\/\/[^"')\s]+)/gi, (m, lead, url) => lead + picAddress(url));
}

async function servePicture(encoded) {
  try {
    const url = Buffer.from(encoded, "base64url").toString("utf8");
    const { body, type } = await pictures.get(url);
    return new Response(body, { headers: { "content-type": type, "cache-control": "private, max-age=86400", "x-content-type-options": "nosniff", "content-security-policy": PICTURE_CSP } });
  } catch {
    return new Response("", { status: 404 });
  }
}

export function serve() {
  protocol.handle(SCHEME, (req) => {
    const where = new URL(req.url);
    if (where.host === "pic" && pictures) return servePicture(where.pathname.replace(/^\//, ""));
    const id = where.pathname.replace(/^\//, "");
    const d = docs.get(id);
    if (!d) return new Response("This message is no longer open.", { status: 404, headers: { "content-type": "text/plain" } });
    return new Response(d.doc, {
      headers: {
        "content-type": "text/html; charset=utf-8",
        "content-security-policy": viewCsp(d.allowRemote),
        "referrer-policy": "no-referrer",
        "x-content-type-options": "nosniff",
      },
    });
  });
}

export function add(parsed, { pictures = false, key = "", senderKey = "", picturesFor, source = null } = {}) {
  const id = crypto.randomBytes(12).toString("hex");
  const built = buildViewDoc(parsed, { picturesFor });
  const { remoteCount } = built;
  const doc = throughPictureStore(built.doc);
  const files = (parsed.attachments || []).map((a) => ({ filename: a.filename || "attachment", contentType: a.contentType || "", size: a.size || a.content?.length || 0 }));
  docs.set(id, { doc, allowRemote: Boolean(pictures), key, senderKey, files, source });
  docBytes += doc.length;
  while (docs.size > 1 && (docs.size > MAX_DOCS || docBytes > MAX_DOC_BYTES)) {
    const oldest = docs.keys().next().value;
    docBytes -= docs.get(oldest).doc.length;
    docs.delete(oldest);
  }
  return { id, url: `${SCHEME}://doc/${id}`, remoteCount };
}

export function allowRemote(id) {
  const d = docs.get(id);
  if (!d) throw new Error("This message is no longer open. Open it again.");
  docs.set(id, { ...d, allowRemote: true });
  return { url: `${SCHEME}://doc/${id}?pictures=1`, key: d.key, senderKey: d.senderKey };
}

export function attachment(id, index) {
  const d = docs.get(id);
  const a = d?.files?.[index];
  if (!a || !d.source) throw new Error("This attachment is no longer open. Open the message again.");
  return { ...a, source: d.source, index };
}
