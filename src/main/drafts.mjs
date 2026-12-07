import crypto from "node:crypto";
import MailComposer from "nodemailer/lib/mail-composer/index.js";
import { formatAddress } from "../renderer/address-format.js";

export const DRAFT_HEADER = "x-mail-draft";
const MAX_HEADER_CHARS = 4000;
const ID_RE = /^<draft-[a-f0-9]{24}@[A-Za-z0-9.-]{1,200}>$/;

export const newDraftId = (email) => `<draft-${crypto.randomBytes(12).toString("hex")}@${String(email).split("@")[1] || "mail.local"}>`;
export const isDraftId = (id) => typeof id === "string" && ID_RE.test(id);

const text = (v, max) => String(v ?? "").slice(0, max);

export function draftMessage(acc, draft, draftId) {
  const extra = { format: text(draft?.format, 20), title: text(draft?.title, 300), copyId: text(draft?.copyId, 40) };
  const head = Buffer.from(JSON.stringify(extra)).toString("base64").slice(0, MAX_HEADER_CHARS);
  const inReplyTo = text(draft?.inReplyTo, 1000).trim();
  const references = text(draft?.references, 4000).trim();
  return {
    from: { name: acc.name, address: acc.email },
    to: text(draft?.to, 4000), cc: text(draft?.cc, 4000), bcc: text(draft?.bcc, 4000),
    subject: text(draft?.subject, 300),
    text: text(draft?.body, 100000),
    date: new Date(),
    messageId: draftId,
    ...(inReplyTo ? { inReplyTo } : {}),
    ...(references ? { references } : {}),
    headers: { "X-Mail-Draft": head },
  };
}

export function draftRaw(acc, draft, draftId) {
  const mail = new MailComposer(draftMessage(acc, draft, draftId)).compile();
  mail.keepBcc = true;
  return mail.build();
}

const flat = (a) => (a?.value || []).flatMap((x) => (Array.isArray(x?.group) ? x.group : [x])).filter((x) => x?.address);
const list = (a) => flat(a).map(formatAddress).filter(Boolean).join(", ");

export function draftFromParsed(parsed, isDraftsFolder, fallbackText = "") {
  const raw = parsed?.headers?.get?.(DRAFT_HEADER);
  if (!raw && !isDraftsFolder) return null;
  let extra = {};
  try { extra = raw ? JSON.parse(Buffer.from(String(raw), "base64").toString("utf8")) : {}; } catch { extra = {}; }
  return {
    to: list(parsed.to), cc: list(parsed.cc), bcc: list(parsed.bcc),
    subject: String(parsed.subject || ""),
    body: String(parsed.text || fallbackText || "").replace(/\s+$/, ""),
    format: extra.format === "poster" ? "poster" : "letter",
    title: typeof extra.title === "string" ? extra.title : "",
    copyId: typeof extra.copyId === "string" ? extra.copyId : "",
    inReplyTo: String(parsed.inReplyTo || ""),
    references: [].concat(parsed.references || []).join(" "),
    draftId: isDraftId(parsed.messageId) ? parsed.messageId : "",
  };
}
