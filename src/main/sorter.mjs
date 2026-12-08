import fs from "node:fs";
import path from "node:path";
import { findCode } from "./extract.mjs";

export const KINDS = ["person", "update", "alert"];
const SURE = 0.85;
const MIN_EXAMPLES = 5;
const RETRAIN_MS = 5 * 60 * 1000;
const MAX_SUBJECT_WORDS = 20;

const senderOf = (m) => String(m.from?.[0]?.address || "").toLowerCase();

export function features(m) {
  const address = senderOf(m);
  const [local = "", domain = ""] = address.split("@");
  const out = new Set();
  if (address) out.add(`from:${address}`);
  if (domain) out.add(`dom:${domain}`);
  for (const t of local.split(/[._+-]+/)) { const w = t.replace(/\d+/g, ""); if (w.length > 1) out.add(`local:${w}`); }
  const words = String(m.subject || "").toLowerCase().match(/\p{L}{3,}/gu) || [];
  for (const w of words.slice(0, MAX_SUBJECT_WORDS)) out.add(`w:${w}`);
  if (m.attachment) out.add("file");
  return [...out];
}

export function train(examples) {
  const docs = Object.fromEntries(KINDS.map((k) => [k, 0]));
  const counts = Object.fromEntries(KINDS.map((k) => [k, new Map()]));
  const totals = Object.fromEntries(KINDS.map((k) => [k, 0]));
  const vocab = new Set();
  let n = 0;
  for (const e of examples) {
    if (!(e.label in docs)) continue;
    n++;
    docs[e.label]++;
    for (const f of e.features) {
      counts[e.label].set(f, (counts[e.label].get(f) || 0) + 1);
      totals[e.label]++;
      vocab.add(f);
    }
  }
  return { docs, counts, totals, vocab: vocab.size, n };
}

export function predict(model, feats) {
  if (!model || KINDS.some((k) => model.docs[k] < MIN_EXAMPLES)) return null;
  const logs = KINDS.map((k) => {
    let s = Math.log(model.docs[k] / model.n);
    for (const f of feats) s += Math.log(((model.counts[k].get(f) || 0) + 1) / (model.totals[k] + model.vocab + 1));
    return s;
  });
  const top = Math.max(...logs);
  const exp = logs.map((x) => Math.exp(x - top));
  const sum = exp.reduce((a, b) => a + b, 0);
  return Object.fromEntries(KINDS.map((k, i) => [k, exp[i] / sum]));
}

const ALERT_SUBJECT_RE = /\b(otp|one[- ]time (password|pass ?code|code|pin)|security code|verification code|passcode|(log ?in|sign-?in) code|confirmation code|verify your|confirm your (email|account)|receipt|your order|order (confirmed|placed|#)|has (been )?shipped|out for delivery|delivered|(account|bank|credit card|card|monthly|billing|e-?account|consolidated|mini) statement|booking confirm\w*|e-?ticket|ticket (booked|confirmed)|application received|thank you for (applying|your application)|new (sign-?in|login)|sign-?in attempt|security alert|password reset|reset your password|payment (received|successful|failed|declined|unsuccessful|overdue)|(failed|declined) payment|card declined|charge failed|unable to process (your )?payment|transaction alert|(payment|order|booking|transaction|transfer|recharge|application|registration|account|request|verification|submission) (was |has been )?(completed )?successfully|(submitted|registered|booked|verified|processed|activated|updated|completed|paid|delivered|received) successfully|\w+ successful|your\b[^.!?\n]{0,25}\binvoice\b|\binvoice (is ready|generated|paid|due|#|no\.?|number|\d{3,})|(tax|billing|monthly|payment) invoice|bill (generated|for)|(your|e-?|qr|train|flight|bus|movie|metro|match) tickets?|reservation confirmed|your application (to|for|was)|application sent|email verification|credited|debited|acknowledge?ment|renewed|expiring|pickup scheduled)\b/i;

const OTP_RE = /\b(otp|one[- ]time (password|pass ?code|code|pin)|verification code|security code|(log ?in|sign-?in) code|passcode)\b/i;
const PAYMENT_RE = /\b(payments?|paid|debit(ed)?|credit(ed)?|transactions?|receipt|invoice|bill|refund|statement|upi|emi|autopay|mandate|recharge|purchase|card declined|charge failed)\b|₹|\b(rs|inr)\.? ?\d/i;
const STATUS_RE = /\b(booking|e-?tickets?|tickets? (booked|confirmed)|reservation|pnr|itinerary|appointment|check-?in|your order|order (confirmed|placed|#)|shipped|out for delivery|delivered|pickup scheduled|your application|application (received|sent)|thank you for applying|sign-?in|log ?in attempt|new login|password|verify your|confirm your (email|account)|email verification|(case|ticket|request) ?#? ?\d{4,})/i;

export function tabFor(m, kind, choices = {}) {
  if (kind !== "alert" || KINDS.includes(choices[senderOf(m)])) return kind;
  const subject = String(m.subject || "");
  if (OTP_RE.test(subject) || findCode("", subject)) return "person";
  if (PAYMENT_RE.test(subject)) return "alert";
  return STATUS_RE.test(subject) ? "person" : "alert";
}

function certainKind(m, choices, wroteTo) {
  const sender = senderOf(m);
  const subject = String(m.subject || "");
  if (KINDS.includes(choices[sender])) return choices[sender];
  if (m.auto) return "alert";
  if (/^(support|help|care|billing|accounts|noreply|no-reply)@/.test(sender) && ALERT_SUBJECT_RE.test(subject) && !/^\s*(re|fwd?):/i.test(subject)) return "alert";
  if (wroteTo.has(sender) && m.kind !== "update") return "person";
  if (m.kind === "update" && ALERT_SUBJECT_RE.test(subject)) return "alert";
  if (m.kind === "update" || m.kind === "alert") return m.kind;
  if (m.personal) return "person";
  if (ALERT_SUBJECT_RE.test(subject) && !/^\s*(re|fwd?):/i.test(subject)) return "alert";
  return null;
}

export function kindOf(m, know) {
  const sure = certainKind(m, know.choices, know.wroteTo);
  if (sure) return sure;
  const p = predict(know.model, features(m));
  if (!p) return "person";
  const best = p.update > p.alert ? "update" : "alert";
  return p[best] >= SURE ? best : "person";
}

export function examplesFrom(items, choices, wroteTo) {
  const out = [];
  for (const m of items) {
    const label = certainKind(m, choices, wroteTo);
    if (label) out.push({ features: features(m), label });
  }
  return out;
}

export function createSorter(dir, cache) {
  const file = path.join(dir, "sorting.json");
  let choices = {};
  try { const o = JSON.parse(fs.readFileSync(file, "utf8")); if (o && typeof o === "object") choices = o; } catch {   }
  const known = new Map();

  function save() {
    fs.mkdirSync(dir, { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(choices));
    fs.renameSync(tmp, file);
  }

  function learn(acc, own) {
    const was = known.get(acc);
    if (was && Date.now() - was.at < RETRAIN_MS) return was;
    const folders = cache?.readFolders(acc);
    const items = [];
    const wroteTo = new Set();
    for (const f of Array.isArray(folders) ? folders : []) {
      if (f.special === "\\Junk" || f.special === "\\Trash" || f.special === "\\Drafts") continue;
      for (const m of cache.readIndex(acc, f.path).values()) {
        if (f.special === "\\Sent") {
          for (const p of [...(m.to || []), ...(m.cc || [])]) if (p?.address && p.address.toLowerCase() !== own) wroteTo.add(p.address.toLowerCase());
        } else if (senderOf(m) !== own) {
          items.push(m);
        }
      }
    }
    const next = { at: Date.now(), wroteTo, model: train(examplesFrom(items, choices[acc] || {}, wroteTo)) };
    known.set(acc, next);
    return next;
  }

  function sortPage(acc, own, page) {
    if (!page?.threads) return page;
    const k = learn(acc, String(own || "").toLowerCase());
    const know = { choices: choices[acc] || {}, wroteTo: k.wroteTo, model: k.model };
    return {
      ...page,
      threads: page.threads.map((t) => ({
        ...t,
        messages: t.messages.map((m) => {
          const rawKind = kindOf(m, know);
          const tab = tabFor(m, rawKind, know.choices);
          return { ...m, kind: tab, tab, rawKind };
        }),
      })),
    };
  }

  function choose(acc, address, kind) {
    const who = String(address || "").toLowerCase();
    const { [who]: _old, ...rest } = choices[acc] || {};
    choices = { ...choices, [acc]: KINDS.includes(kind) ? { ...rest, [who]: kind } : rest };
    save();
    known.delete(acc);
  }

  function domainsWrittenTo(acc, own) {
    const out = new Set();
    for (const address of learn(acc, String(own || "").toLowerCase()).wroteTo) {
      const domain = address.split("@")[1];
      if (domain) out.add(domain);
    }
    return out;
  }

  return { sortPage, choose, domainsWrittenTo };
}
