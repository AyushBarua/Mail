import { protocol } from "electron";
import crypto from "node:crypto";
import { buildViewDoc, transformHtmlMedia, viewCsp } from "./render-mail.mjs";

export const SCHEME = "mail-view";

const MAX_DOCS = 400;

const MAX_DOC_BYTES = 150 * 1024 * 1024;

const MAX_PREVIEWS = 24;
const MAX_PREVIEW_BYTES = 30 * 1024 * 1024;

const docBucket = { map: new Map(), bytes: 0, maxCount: MAX_DOCS, maxBytes: MAX_DOC_BYTES };
const previewBucket = { map: new Map(), bytes: 0, maxCount: MAX_PREVIEWS, maxBytes: MAX_PREVIEW_BYTES };

function putInBucket(bucket, id, entry) {
  bucket.map.set(id, entry);
  bucket.bytes += entry.doc.length;
  while (bucket.map.size > 1 && (bucket.map.size > bucket.maxCount || bucket.bytes > bucket.maxBytes)) {
    const oldest = bucket.map.keys().next().value;
    bucket.bytes -= bucket.map.get(oldest).doc.length;
    bucket.map.delete(oldest);
  }
}

export function registerScheme() {
  protocol.registerSchemesAsPrivileged([{ scheme: SCHEME, privileges: { standard: true, secure: true } }]);
}

let pictures = null;

export function usePictureCache(cache) { pictures = cache; }

const PIC_PREFIX = `${SCHEME}://pic/`;

export const DOC_PREFIX = `${SCHEME}://doc/`;

export const PICTURE_CSP = "default-src 'none'; sandbox";
const picAddress = (url) => PIC_PREFIX + Buffer.from(url).toString("base64url");

export function throughPictureStore(doc) {
  if (!pictures) return doc;

  return transformHtmlMedia(doc, { onUrl: picAddress, stripSrcset: true });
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
    const d = docBucket.map.get(id) || previewBucket.map.get(id);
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

export function add(parsed, { pictures = false, key = "", senderKey = "", picturesFor, source = null, preview = false } = {}) {
  const id = crypto.randomBytes(12).toString("hex");
  const built = buildViewDoc(parsed, { picturesFor });
  const { remoteCount } = built;
  const doc = throughPictureStore(built.doc);
  const files = (parsed.attachments || []).map((a) => ({ filename: a.filename || "attachment", contentType: a.contentType || "", size: a.size || a.content?.length || 0 }));
  const entry = { doc, allowRemote: Boolean(pictures), key, senderKey, files, source };
  const isPreview = Boolean(preview || (!source && !key));
  putInBucket(isPreview ? previewBucket : docBucket, id, entry);
  return { id, url: `${SCHEME}://doc/${id}`, remoteCount };
}

export function allowRemote(id) {
  const bucket = docBucket.map.has(id) ? docBucket : previewBucket.map.has(id) ? previewBucket : null;
  if (!bucket) throw new Error("This message is no longer open. Open it again.");
  const d = bucket.map.get(id);
  bucket.map.set(id, { ...d, allowRemote: true });
  return { url: `${SCHEME}://doc/${id}?pictures=1`, key: d.key, senderKey: d.senderKey };
}

export function attachment(id, index) {
  const d = docBucket.map.get(id);
  const a = d?.files?.[index];
  if (!a || !d.source) throw new Error("This attachment is no longer open. Open the message again.");
  return { ...a, source: d.source, index };
}
