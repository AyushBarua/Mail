import { domainToUnicode } from "node:url";
import { getDomain, getDomainWithoutSuffix, getPublicSuffix, parse } from "tldts";

const TLD_OPTIONS = { allowPrivateDomains: true };

const BRANDS = [
  { name: "PayPal", words: ["paypal"], domains: ["paypal.com", "paypal.in"] },
  { name: "Google", words: ["google", "gmail", "youtube"], domains: ["google.com", "gmail.com", "googlemail.com", "youtube.com", "googlegroups.com", "google.co.in", "google.co.uk"] },
  { name: "Microsoft", words: ["microsoft", "outlook", "office 365", "onedrive"], domains: ["microsoft.com", "outlookindia.com", "outlook.com", "live.com", "office.com", "office365.com", "hotmail.com", "microsoftonline.com", "onedrive.com"] },
  { name: "Apple", words: ["apple", "icloud"], domains: ["apple.com", "icloud.com"] },
  { name: "Amazon", words: ["amazon"], domains: ["amazon.com", "amazon.in", "amazonaws.com", "amazon.co.uk", "amazon.de", "amazon.fr", "amazon.ca", "amazon.co.jp", "amazon.com.au"] },
  { name: "Netflix", words: ["netflix"], domains: ["netflix.com"] },
  { name: "Facebook", words: ["facebook", "instagram", "whatsapp"], domains: ["facebook.com", "facebookmail.com", "meta.com", "instagram.com", "whatsapp.com"] },
  { name: "LinkedIn", words: ["linkedin"], domains: ["linkedin.com"] },
  { name: "GitHub", words: ["github"], domains: ["github.com"] },
  { name: "Dropbox", words: ["dropbox"], domains: ["dropbox.com", "dropboxmail.com"] },
  { name: "DocuSign", words: ["docusign"], domains: ["docusign.com", "docusign.net"] },
  { name: "Adobe", words: ["adobe"], domains: ["adobe.com"] },
  { name: "DHL", words: ["dhl"], domains: ["dhl.com", "dhl.de"] },
  { name: "FedEx", words: ["fedex"], domains: ["fedex.com"] },
  { name: "Blue Dart", words: ["blue dart", "bluedart"], domains: ["bluedart.com"] },
  { name: "India Post", words: ["india post", "indiapost"], domains: ["indiapost.gov.in"] },
  { name: "HDFC Bank", words: ["hdfc"], domains: ["hdfcbank.com", "hdfcbank.net", "hdfc.com", "hdfc.bank.in", "hdfcbank.bank.in"] },
  { name: "ICICI Bank", words: ["icici"], domains: ["icicibank.com", "icici.bank.in"] },
  { name: "SBI", words: ["sbi", "state bank of india"], domains: ["sbi.co.in", "onlinesbi.sbi", "sbi.bank.in"] },
  { name: "Axis Bank", words: ["axis bank"], domains: ["axisbank.com", "axis.bank.in"] },
  { name: "Kotak", words: ["kotak bank", "kotak mahindra"], domains: ["kotak.com", "kotak.bank.in"] },
  { name: "Paytm", words: ["paytm"], domains: ["paytm.com"] },
  { name: "PhonePe", words: ["phonepe"], domains: ["phonepe.com"] },
  { name: "Income Tax Department", words: ["income tax"], domains: ["incometax.gov.in"] },
  { name: "Flipkart", words: ["flipkart"], domains: ["flipkart.com"] },
];

const CONFUSABLE = new Map(Object.entries({
  "а": "a", "е": "e", "о": "o", "р": "p", "с": "c", "у": "y", "х": "x", "і": "l",
  "ј": "j", "ԁ": "d", "ɡ": "g", "ӏ": "l", "ο": "o", "α": "a", "ν": "v", "ι": "l",
  "0": "o", "1": "l", "3": "e", "5": "s", i: "l",
}));

function orgOf(domain) {
  const d = String(domain || "").toLowerCase().replace(/\.$/, "");
  return d ? getDomain(d, TLD_OPTIONS) || d : "";
}

const BRAND_ORGS = new Map(BRANDS.flatMap((b) => b.domains.map((d) => [orgOf(d), b])));

const domainOfAddress = (address) => {
  const a = String(address || "").toLowerCase().trim();
  return a.includes("@") ? a.slice(a.lastIndexOf("@") + 1) : "";
};

export function skeleton(text) {
  let s = String(text || "").toLowerCase();
  if (s.includes("xn--")) s = domainToUnicode(s) || s;
  s = s.normalize("NFKD").replace(/[̀-ͯ]/g, "");
  s = [...s].map((ch) => CONFUSABLE.get(ch) || ch).join("");
  return s.replace(/rn/g, "m").replace(/vv/g, "w");
}

function oneApart(a, b) {
  if (a === b || Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return a.slice(i + 1) === b.slice(i + 1) || a.slice(i) === b.slice(i + 1) || a.slice(i + 1) === b.slice(i);
}

const nameOf = (org) => {
  const unicode = org.includes("xn--") ? domainToUnicode(org) || org : org;
  return skeleton(getDomainWithoutSuffix(unicode, TLD_OPTIONS) || unicode.split(".")[0]);
};

const MIN_ONE_APART = 6;

function lookAlike(fromOrg, knownOrgs) {
  if (!fromOrg || BRAND_ORGS.has(fromOrg) || knownOrgs.has(fromOrg)) return [];
  const mine = nameOf(fromOrg);
  const suffix = getPublicSuffix(fromOrg, TLD_OPTIONS);
  const out = [];
  for (const org of BRAND_ORGS.keys()) {
    if (nameOf(org) === mine || (mine.length >= MIN_ONE_APART && oneApart(nameOf(org), mine))) {
      out.push(`The sender's address is at ${fromOrg}, which looks like ${org} but is not it.`);
      break;
    }
  }
  for (const org of knownOrgs) {
    const near = nameOf(org) === mine || (mine.length >= MIN_ONE_APART + 1 && getPublicSuffix(org, TLD_OPTIONS) === suffix && oneApart(nameOf(org), mine));
    if (near) { out.push(`The sender's address is at ${fromOrg}, which looks like ${org}, a domain you write to, but is not it.`); break; }
  }
  return out;
}

const AFTER_BRAND = new RegExp(`^(${["support", "security", "team", "service", "services", "alert", "alerts", "billing", "help", "helpdesk", "account", "accounts", "inc", "bank", "india", "care", "notice"].map(skeleton).join("|")})*$`);
const spacedOut = (compact, word) => compact.startsWith(word) && AFTER_BRAND.test(compact.slice(word.length));

function nameClaims(fromName, fromAddress, fromOrg, sender) {

  const name = sender === "pass" ? String(fromName || "").replace(/\(via (google|dropbox|docusign|onedrive|sharepoint)\b[^)]*\)/gi, " ") : String(fromName || "");
  const lower = name.toLowerCase();
  const out = [];
  const inName = (lower.match(/[^\s<>"'()]+@[^\s<>"'()]+\.[a-z]{2,}/) || [""])[0];
  if (inName && inName !== String(fromAddress || "").toLowerCase()) {
    out.push(`The name says ${inName}, but the mail really comes from ${fromAddress}.`);
  }

  const folded = skeleton(lower.replace(/[­​-‏⁠-⁤﻿]/g, ""));
  const compact = folded.replace(/[^a-z0-9]/g, "");
  for (const b of BRANDS) {
    const said = b.words.some((w) => {
      const word = skeleton(w);
      return new RegExp(`(^|[^a-z])${word.replace(/ /g, "\\s+")}([^a-z]|$)`).test(folded)
        || spacedOut(compact, word.replace(/ /g, ""));
    });
    if (said && fromOrg && !b.domains.some((d) => orgOf(d) === fromOrg)) {
      out.push(`The name says ${b.name}, but the mail comes from ${fromOrg}, which is not a ${b.name} address.`);
      break;
    }
  }
  return out;
}

const NAMED = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: " ", colon: ":", sol: "/", tab: "\t", newline: "\n" };

const decode = (s) => String(s).replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8});?/gi, (all, e) => {
  if (e[0] === "#") {
    const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return code > 0 && code < 0x110000 ? String.fromCodePoint(code) : "";
  }
  return NAMED[e.toLowerCase()] ?? all;
});
const SCRIPT_LINK = "A link in this mail runs a script instead of opening a page.";
const BARE_IP = "A link goes to a bare internet address";
const LOOKS_LIKE_ADDRESS = /^(https?:\/\/)?([a-z0-9-]+\.)+[a-z]{2,}(:\d+)?([/?#]\S*)?$/i;
const MAX_HTML = 400000;
const MAX_LINK_PLACES = 500;

function linkProblems(html, fromOrg, sender) {
  const out = [];

  const anchor = /<a\b[^>]{0,2000}?\bhref\s*=\s*(?:"([^"]{0,4000})"|'([^']{0,4000})'|([^\s>]{1,4000}))[^>]{0,2000}>([\s\S]{0,2000}?)<\/a\s*>/gi;
  const seen = new Set();
  let m;
  const text0 = String(html || "").slice(0, MAX_HTML);
  while ((m = anchor.exec(text0)) && seen.size < MAX_LINK_PLACES) {
    const href = decode(m[1] ?? m[2] ?? m[3] ?? "").trim();
    const text = decode(m[4].replace(/<[^>]*>/g, "")).trim();
    const key = `${href.slice(0, 200)}|${text.slice(0, 100)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (/^(javascript|vbscript|data):/i.test(href.replace(/[\s\x00-\x1f]/g, ""))) { out.push(SCRIPT_LINK); continue; }
    if (!/^https?:/i.test(href)) continue;
    const target = parse(href, TLD_OPTIONS);
    if (!target.hostname) continue;
    if (target.isIp) { out.push(`${BARE_IP} (${target.hostname}) instead of a named site.`); continue; }
    if (!LOOKS_LIKE_ADDRESS.test(text)) continue;
    const shown = parse(/^https?:/i.test(text) ? text : `https://${text}`, TLD_OPTIONS);
    const shownOrg = shown.domain || "";
    const realOrg = target.domain || "";
    if (!shownOrg || !realOrg || shownOrg === realOrg) continue;

    const claimsBrand = BRAND_ORGS.has(shownOrg) && shownOrg !== fromOrg;
    if (sender !== "pass" || claimsBrand) out.push(`A link says ${shownOrg} but really goes to ${realOrg}.`);
  }
  return out;
}

function replyToTrap(replyTo, fromOrg, sender) {
  const replyOrg = orgOf(domainOfAddress(replyTo));
  if (sender === "pass" || !replyOrg || !fromOrg || replyOrg === fromOrg) return [];
  return [`Replies would go to ${replyOrg}, not to ${fromOrg} where the mail says it is from.`];
}

export function phishingReasons({ fromName = "", fromAddress = "", replyTo = "", html = "", sender = "unknown", knownDomains = new Set() } = {}) {
  const fromOrg = orgOf(domainOfAddress(fromAddress));
  const knownOrgs = new Set([...knownDomains].map(orgOf).filter(Boolean));
  const links = linkProblems(html, fromOrg, sender);
  const strong = [...lookAlike(fromOrg, knownOrgs), ...nameClaims(fromName, fromAddress, fromOrg, sender),
    ...links.filter((t) => t === SCRIPT_LINK || t.startsWith(BARE_IP))];
  const weak = [...links.filter((t) => t !== SCRIPT_LINK && !t.startsWith(BARE_IP)), ...replyToTrap(replyTo, fromOrg, sender)];
  const out = new Map();
  for (const text of strong) out.set(text, { text, strong: true });
  for (const text of weak) if (!out.has(text)) out.set(text, { text, strong: false });
  return [...out.values()];
}

export function checkPhishing(mail = {}) {
  return phishingReasons(mail).map((r) => r.text);
}
