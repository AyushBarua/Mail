import crypto from "node:crypto";
import { AwsClient } from "aws4fetch";

const ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";
const ID_CHARS = 16;
const ID_RE = new RegExp(`^\\d{6}-[${ALPHABET}]{${ID_CHARS}}$`);
const TIMEOUT_MS = 30000;

export function newCopyId(date = new Date()) {
  const day = `${String(date.getFullYear()).slice(2)}${String(date.getMonth() + 1).padStart(2, "0")}${String(date.getDate()).padStart(2, "0")}`;
  let out = "";
  while (out.length < ID_CHARS) {
    for (const b of crypto.randomBytes(ID_CHARS)) {

      if (b < 256 - (256 % ALPHABET.length) && out.length < ID_CHARS) out += ALPHABET[b % ALPHABET.length];
    }
  }
  return `${day}-${out}`;
}

export const isCopyId = (id) => typeof id === "string" && ID_RE.test(id);

export const copyUrl = (kit, id) => `${kit.browserCopy.publicBase}${id}/`;

function objectUrl(kit, key) {
  const { accountId, bucket } = kit.browserCopy;
  return `https://${accountId}.r2.cloudflarestorage.com/${bucket}/${key.split("/").map(encodeURIComponent).join("/")}`;
}

async function put(kit, secret, key, body, type) {
  const client = new AwsClient({ accessKeyId: kit.browserCopy.accessKeyId, secretAccessKey: secret, service: "s3", region: "auto" });
  const res = await client.fetch(objectUrl(kit, key), {
    method: "PUT",
    body,
    headers: { "content-type": type, "cache-control": "public, max-age=300" },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) {
    const detail = (await res.text().catch(() => "")).match(/<Message>([^<]+)<\/Message>/)?.[1] || `status ${res.status}`;
    throw new Error(`The browser copy could not be uploaded (${detail}).`);
  }
}

export function uploadCopy(kit, secret, id, html) {
  return put(kit, secret, `${kit.browserCopy.keyPrefix}${id}/index.html`, html, "text/html; charset=utf-8");
}

export function testUpload(kit, secret) {
  return put(kit, secret, `${kit.browserCopy.keyPrefix}.mail-app-check.txt`, `Upload check from Mail, ${new Date().toISOString()}\n`, "text/plain; charset=utf-8");
}
