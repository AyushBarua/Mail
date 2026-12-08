export const NO_REPLY_RE = /(^|[._-])(no[-_]?reply|do[-_]?not[-_]?reply|mailer-daemon|postmaster|bounce|notifications?|alerts?)($|[._+-])/i;

const BULK_SERVICE_HEADERS = ["feedback-id", "x-ses-outgoing", "x-mailgun-sid", "x-mandrill-user", "x-sg-eid", "x-campaign-id", "x-mc-user", "x-sib-id"];
export const KIND_HEADERS = ["list-id", "list-unsubscribe", "precedence", "auto-submitted", "reply-to", "x-github-reason", ...BULK_SERVICE_HEADERS];

export const KIND_VERSION = 5;

const NEWS_RE = /(^|[._-])(news|newsletters?|updates?|offers?|marketing|promos?|promotions?|deals|digest|announce(ments?)?)($|[._+-])/i;
const NOTICE_RE = /^(transactions?|billing|statements?|receipts?|orders?|invoices?|security|verify|verification|otp)($|[._+-])/i;
const DESK_RE = /^(support|help|care|service|accounts?|admin)($|[._+-])/i;
const HELP_DESK_RE = /^(support|help|helpdesk|customer(care|service|support))($|[._+-])/i;
const NO_REPLY_ANYWHERE_RE = /no[-_.]?reply|do[-_.]?not[-_.]?reply/i;
const TXN_RE = /(^|[._-])txn($|[._+-])/i;
const COUNTER_RE = /ticket|booking|catering|mailer|(admin)($|[._+-])/i;
const HIRING_RE = /(^|[.@-])(greenhouse(-mail)?|lever|ashbyhq|workable(mail)?|smartrecruiters|myworkday)./i;

function namedAfterDomain(address) {
  const [local = "", domain = ""] = String(address).toLowerCase().split("@");
  const parts = local.split(/[._-]+/);
  return parts.length > 1 && domain.split(".").slice(0, -1).some((d) => d.length > 2 && parts.includes(d));
}

const AUTO_SUBJECT_RE = /^\s*(automatic reply|auto(matic)?[- ]?reply|out of (the )?office(?=\s*([:(-]|$))|read:|read receipt|accepted:|declined:|tentative(ly accepted)?:|undeliverable|delivery status notification)/i;
const URGENT_ALERT_SUBJECT_RE = /\b(otp|one[- ]time (password|pass ?code|code|pin)|verification code|security code|passcode|(log ?in|sign-?in) code|auth(entication)? code|confirmation code|2fa|two[- ]factor|verify your (email|account|identity)|email verification|password reset|reset your password|security alert|unusual (sign-?in|login|activity)|new (sign-?in|login)|sign-?in attempt|payment (failed|declined|unsuccessful|overdue|issue|returned)|(failed|declined) payment|card declined|billing (failed|issue|problem)|charge failed|unable to process (your )?payment)\b/i;
const SHARE_NAME_RE = /\(via (google (docs|drive|sheets|slides)|figma|dropbox|notion|onedrive)\)/i;
const GITHUB_PERSON = new Set(["mention", "comment", "author", "review_requested", "assign", "team_mention", "subscribed"]);

export function headerMap(text) {
  const out = {};
  for (const line of String(text || "").replace(/\r?\n[ \t]+/g, " ").split(/\r?\n/)) {
    const i = line.indexOf(":");
    if (i > 0) out[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
  }
  return out;
}

const localOf = (address) => String(address || "").toLowerCase().split("@")[0];
const firstAddress = (value) => (String(value || "").match(/[^\s<>,"]+@[^\s<>,"]+/) || [""])[0].toLowerCase();

export function classify({ fromAddress = "", fromName = "", headerText = "", subject = "" } = {}) {
  const local = localOf(fromAddress);
  const hd = headerMap(headerText);
  const autoHeader = (hd["auto-submitted"] || "").toLowerCase();
  const unsubscribe = Boolean(hd["list-unsubscribe"]);
  const noReply = NO_REPLY_RE.test(local) || NO_REPLY_ANYWHERE_RE.test(local);
  const out = (kind, auto = false, personal = false) => ({ kind, auto, unsubscribe, personal });

  if ((autoHeader && autoHeader !== "no") || AUTO_SUBJECT_RE.test(subject)) return out("alert", true);
  if (SHARE_NAME_RE.test(fromName)) return out("person", false, true);

  if (/^\s*(updated )?invitation:/i.test(subject) && !NO_REPLY_RE.test(local)) return out("person", false, true);
  if (/\b(sent you a message|messaged you|mentioned you|invited you|commented on|replied to (you|your)|wants to chat)\b/i.test(subject)) return out("person", false, true);
  if (/\b(sent (you )?a message|new message from)\b/i.test(subject)) return out("person", false, true);
  if (GITHUB_PERSON.has((hd["x-github-reason"] || "").toLowerCase())) return out("person", false, true);
  if (hd["x-github-reason"]) return out("alert");
  const replyTo = firstAddress(hd["reply-to"]);
  if (noReply && HIRING_RE.test(String(fromAddress)) && replyTo && replyTo !== String(fromAddress).toLowerCase() && !NO_REPLY_RE.test(localOf(replyTo))) return out("person", false, true);
  if ((unsubscribe || noReply || NOTICE_RE.test(local) || TXN_RE.test(local)) && URGENT_ALERT_SUBJECT_RE.test(subject)) return out("alert");
  if (unsubscribe && !/^notifications?$/.test(local)) return out("update");
  if (noReply || /dmarc/i.test(local) || (HELP_DESK_RE.test(local) && !NEWS_RE.test(localOf(replyTo)))) return out("alert");
  const precedence = (hd.precedence || "").toLowerCase();
  if (hd["list-id"] || precedence === "bulk" || precedence === "list") return out("update");
  if (NEWS_RE.test(local)) return out("update");
  if (NOTICE_RE.test(local) || TXN_RE.test(local) || COUNTER_RE.test(local)) return out("alert");
  const bulkService = BULK_SERVICE_HEADERS.some((h) => hd[h]);
  if (bulkService || (replyTo && NO_REPLY_RE.test(localOf(replyTo)))) {
    if (replyTo && NEWS_RE.test(localOf(replyTo))) return out("update");
    return out(DESK_RE.test(local) || !bulkService ? "alert" : "update");
  }
  if (namedAfterDomain(fromAddress)) return out("alert");
  return out("person");
}

export const mailKind = (fromAddress, headerText, subject = "", fromName = "") => classify({ fromAddress, fromName, headerText, subject }).kind;
