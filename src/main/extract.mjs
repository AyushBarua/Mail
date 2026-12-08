import * as chrono from "chrono-node";
import { eventTitle, sentencesAt } from "./event-title.mjs";

const PLAN_WORDS_RE = /\b(by|due|deadline|before|until|submit|send|call|meet(ing)?|interview|chat|class|exam|test|session|see you|come|join|plan|free|available|let'?s|shall|can we|could we|will be|is on|at \d)\b/i;

const CODE_WORDS = /\b(otp|one[- ]time (pass(word|code)|code)|verification|verify|security code|passcode|login code|sign[- ]?in code|auth(entication)? code|confirmation code|pin)\b/i;
const MAX_EVENTS = 3;
const DAY_MS = 24 * 60 * 60 * 1000;
const YEAR_MS = 366 * DAY_MS;
const RECENT_PAST_MS = 150 * DAY_MS;
const MEETING_HOSTS = [
  [/https:\/\/meet\.google\.com\/[a-z]{3}-[a-z]{4}-[a-z]{3}\b/i, "Join Google Meet"],
  [/https:\/\/([\w-]+\.)?zoom\.us\/(j|my|w)\/[\w?=.&%-]+/i, "Join Zoom"],
  [/https:\/\/teams\.(microsoft|live)\.com\/(l\/meetup-join|meet)\/[^\s<>")]+/i, "Join Teams"],
  [/https:\/\/[\w-]+\.webex\.com\/[^\s<>")]+/i, "Join Webex"],
];

const CODE_TOKEN = /(?<!\d:)(?<!::)(?<![\w₹$€£.,/-])(?:[A-Z]-)?(\d{4,8}|(?=[A-Z0-9]*\d[A-Z0-9]*\d)[A-Z0-9]{5,8})(?![\w%/:-]|[.,]\d)/g;
const looksLikeYear = (t) => /^(19|20)\d\d$/.test(t);

const GROUPED_CODE = /(?<!\d:)(?<!::)(?<![\w₹$€£.,/-])(\d{1,3}(?:[ -]\d{1,3}){1,5})(?![\w%/:-]|[.,]\d|[ -]\d)/g;
const CODE_WORD_AT = /\b(otp|one[- ]time (pass(word|code)|code)|verification|verify|security code|passcode|login code|sign[- ]?in code|auth(entication)? code|confirmation code|pin|code)\b/gi;

export function findCode(text, subject = "") {
  for (const raw of [String(subject), String(text || "").slice(0, 4000)]) {
    const source = withoutDecoys(raw);
    if (!CODE_WORDS.test(source) && !/\bcode\b/i.test(source)) continue;
    const cands = [...source.matchAll(CODE_TOKEN)].map((m) => ({ token: m[1], index: m.index, len: m[0].length }));
    for (const m of source.matchAll(GROUPED_CODE)) {
      const groups = m[1].split(/[ -]/);
      const digits = groups.join("");
      const even = groups.every((g) => g.length >= 2) || groups.every((g) => g.length === 1);
      if (digits.length >= 4 && digits.length <= 9 && even) cands.push({ token: digits, index: m.index, len: m[1].length });
    }
    const keys = [...source.matchAll(CODE_WORD_AT)].map((k) => k.index);
    const ok = [];
    for (const c of cands) {
      if (looksLikeYear(c.token)) continue;
      if (/^X{2,}/i.test(c.token)) continue;
      const near = source.slice(Math.max(0, c.index - 80), c.index + c.len + 80);
      if (!CODE_WORDS.test(near) && !/\bcode\b/i.test(near)) continue;
      const before = source.slice(Math.max(0, c.index - 35), c.index);
      if (/(order|invoice|ticket|pnr|booking|account|a\/c|txn|transaction|ref(?:erence)?|tracking|shipment|awb|case|receipt|customer|member|user|policy|claim|phone|mobile|tel(?:ephone)?|helpline|support|toll[- ]?free|fax|whatsapp|sms|dial|ext\.?|rs\.?|inr|usd|eur|gbp|aud|cad|amount|total|price|paid|fee|cost|balance|[₹$€£])\s*(?:no\.?|number|id)?\s*(?:[:#-]\s*)*$/i.test(before)) continue;
      if (/(?:meeting|conference|dial[- ]?in)\s+(?:id|code|pin)\s*(?:[:#-]\s*)*$/i.test(before)) continue;
      if (/\b[A-Z]{2}\s?\d{1,2}\s?[A-Z]{1,3}\s?$/.test(before)) continue;

      if (source[c.index + c.len] === "#" || /\bdial\b/i.test(source.slice(Math.max(0, c.index - 80), c.index))) continue;
      ok.push({ ...c, dist: Math.min(...keys.map((k) => Math.abs(k - c.index))) });
    }
    if (!ok.length) continue;

    ok.sort((a, b) => a.dist - b.dist);
    return ok[0].token;
  }
  return "";
}

function withoutDecoys(s) {
  const blank = (m) => " ".repeat(m.length);
  return s
    .replace(/\b(?:https?:\/\/|www\.)\S+/gi, blank)
    .replace(/\b(?:pin\s?code|postal\s?code|zip(?:\s?code)?|post\s?code)\b\s*[:-]?\s*\d{5,6}\b/gi, blank)
    .replace(/\b(?:pin\s?code|postal\s?code|zip(?:\s?code)?|post\s?code)\b/gi, blank)
    .replace(/(?:\b(?:rs\.?|inr|usd|eur|gbp|aud|cad)\s*|[₹$€£]\s*)\d[\d,]*(?:\.\d{1,2})?\b/gi, blank)
    .replace(/\+\d{1,3}(?:[\s.-]?\(?\d{2,5}\)?){2,4}\b/g, blank)
    .replace(/\(\d{3}\)\s*\d{3}[\s.-]\d{4}\b/g, blank)
    .replace(/\b(?:1[- ]?(?:800|888|877|866)|0\d{2,4})[\s-]\d{3,4}[\s-]\d{3,4}\b/g, blank)
    .replace(/\b\d{5}[\s-]\d{5}\b|\b\d{3}[\s-]\d{3}[\s-]\d{4}\b/g, blank);
}

export function findLinks(text) {
  const out = [];
  for (const [re, label] of MEETING_HOSTS) {
    const m = String(text || "").match(re);
    if (m) out.push({ label, url: m[0].replace(/[.,)]+$/, "") });
  }
  return out;
}

const MONTH = "jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?";
const WEEKDAY_RES = [
  /\b(?:sun|sunday)\b/i,
  /\b(?:mon|monday)\b/i,
  /\b(?:tue|tues|tuesday)\b/i,
  /\b(?:wed|wednesday)\b/i,
  /\b(?:thu|thur|thurs|thursday)\b/i,
  /\b(?:fri|friday)\b/i,
  /\b(?:sat|saturday)\b/i,
];
const HOUR_MS = 60 * 60 * 1000;

function ordinal(n) {
  const d = Number(n);
  const mod100 = d % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${d}th`;
  return `${d}${["th", "st", "nd", "rd"][d % 10] || "th"}`;
}

function prepare(text) {
  let t = text;

  t = t.replace(new RegExp(String.raw`\b(${MONTH})\.?\s+(\d{1,2})(?:st|nd|rd|th)?(\s*[-–]\s*\d{1,2})?(?!\s*[:.]\d)\b(,?\s+\d{4})?`, "gi"),
    (m, mon, d, range = "", year = "") => `${d}${range} ${mon}${year.replace(",", "")}`);

  t = t.replace(/\bbetween (\d{1,2}(?:[:.]\d\d)?\s*(?:am|pm)?) and (\d{1,2}(?:[:.]\d\d)?\s*(?:am|pm)?)/gi, "from $1 to $2");

  t = t.replace(/\b(\d{1,2})h(\d\d)\b/g, "$1:$2");

  t = t.replace(/\bkal\b/gi, "tomorrow").replace(/\bparso[n]?\b/gi, "the day after tomorrow")
    .replace(/\b(\d{1,2})\s*baje\b/gi, "$1:00").replace(/\bshaam\b/gi, "evening").replace(/\bsubah\b/gi, "morning")
    .replace(/\b(\d{1,2})\s+tarikh\b/gi, (_, d) => `the ${ordinal(d)}`);
  return t;
}

const ORDINAL_DAY = {
  pattern: () => new RegExp(String.raw`\bthe (\d{1,2})(?:st|nd|rd|th)\b(?!\s+(?:of\s+)?(?:${MONTH})\b)`, "i"),
  extract: (context, match) => {
    const day = Number(match[1]);
    if (day < 1 || day > 31) return null;
    const ref = context.reference?.instant || context.refDate;
    const first = new Date(ref.getFullYear(), ref.getMonth() + (day < ref.getDate() ? 1 : 0), 1);
    const lastDay = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
    return { day: Math.min(day, lastDay), month: first.getMonth() + 1, year: first.getFullYear() };
  },
};
const PARSER = chrono.en.GB.clone();
PARSER.parsers.unshift(ORDINAL_DAY);

function slashWeekdayFix(r, start, text, when) {
  if (!/\b\d{1,2}[/.-]\d{1,2}\b(?![/.-]\d)/.test(r.text) || r.start.isCertain("year")) return start;
  const around = text.slice(Math.max(0, r.index - 30), r.index + r.text.length + 60);
  const named = r.start.isCertain("weekday") ? r.start.get("weekday") : WEEKDAY_RES.findIndex((re) => re.test(around));
  if (named < 0) return start;
  const day = r.start.get("month"), month = r.start.get("day");
  if (month > 12) return start;
  let alt = new Date(when.getFullYear(), month - 1, day, start.getHours(), start.getMinutes());
  if (alt.getTime() < when.getTime() - DAY_MS) alt = new Date(alt.setFullYear(alt.getFullYear() + 1));

  if (alt.getDay() !== named) return start;
  return start.getDay() !== named || alt < start ? alt : start;
}

export function findEvents(text, subject = "", sent = new Date(), sender = "") {
  const ref = new Date(sent);
  const when = Number.isNaN(ref.getTime()) ? new Date() : ref;
  const words = prepare(`${subject}\n${String(text || "").slice(0, 6000)}`);
  const found = PARSER.parse(words, when, { forwardDate: true });
  const fallback = String(subject || "").replace(/^\s*((re|fwd?|fw)\s*:\s*)+/i, "").trim() || "From a mail";
  const cands = [];
  let lastDate = null;
  for (const r of found) {
    const s = r.start;
    const tags = r.tags();

    if (((tags.has("result/relativeDate") && !/tomorrow/i.test(r.text)) || tags.has("casualReference/now"))) continue;
    let start = s.date();
    let end = r.end ? r.end.date() : null;
    let allDay = !s.isCertain("hour");
    const hasDay = s.isCertain("day") || s.isCertain("weekday");

    if (!hasDay) {
      if (s.isCertain("hour") && lastDate && r.index - lastDate.endIndex <= 60
        && !/[.!]\s+[A-Z]/.test(words.slice(lastDate.endIndex, r.index))) {
        const base = lastDate.cand;

        const at = (c) => {
          const d = new Date(base.start.getFullYear(), base.start.getMonth(), base.start.getDate(), c.get("hour"), c.get("minute") || 0);
          return c.isCertain("timezoneOffset") ? new Date(d.getTime() + (-d.getTimezoneOffset() - c.get("timezoneOffset")) * 60000) : d;
        };
        base.start = at(s);
        base.end = r.end ? at(r.end) : null;
        base.allDay = false;
        base.words = words.slice(base.index, r.index + r.text.length).replace(/\s+/g, " ").trim();
        lastDate = null;
      }
      continue;
    }

    const explicit24h = /\b0\d[:.]\d\d\b|\b\d{1,2}[:.]\d\d\s*hrs?\b/i.test(r.text);
    if (!allDay && !s.isCertain("meridiem") && !explicit24h && !/morning|subah/i.test(r.text) && s.get("hour") >= 1 && s.get("hour") <= 7) {
      start = new Date(start.getTime() + 12 * HOUR_MS);
      if (end) end = new Date(end.getTime() + 12 * HOUR_MS);
    }

    if (!s.isCertain("day") && start.getTime() < when.getTime() - 12 * HOUR_MS) {
      start = new Date(start.getTime() + 7 * DAY_MS);
      if (end) end = new Date(end.getTime() + 7 * DAY_MS);
    }
    start = slashWeekdayFix(r, start, words, when);
    const cand = { start, end, allDay, words: r.text.trim(), index: r.index, s };
    const bare = allDay && /^(on |this |next )?(sun|mon|tues?|wed(nes)?|thu(rs)?|fri|sat(ur)?)(day)?,?$/i.test(cand.words);

    if (allDay && /^(on |this |the )?(weekend|end of (this|the) week|tonight),?$/i.test(cand.words)) { lastDate = null; continue; }

    if (/^['’]s\b/.test(words.slice(r.index + r.text.length))) { lastDate = null; continue; }

    if (allDay && /^(today|tomorrow|the day after tomorrow)$/i.test(cand.words) && !PLAN_WORDS_RE.test(sentencesAt(words, r.index).sentence)) {
      lastDate = null;
      continue;
    }
    cand.bare = bare;
    cands.push(cand);
    lastDate = allDay ? { cand, endIndex: r.index + r.text.length } : null;
  }
  const seen = new Set();
  const out = [];
  for (const c of cands) {
    const { s, start, allDay } = c;

    if (s.isCertain("month") && !s.isCertain("year")) {
      const sameYear = new Date(start);
      sameYear.setFullYear(when.getFullYear());
      if (sameYear.getTime() < when.getTime() - DAY_MS && when.getTime() - sameYear.getTime() < RECENT_PAST_MS) continue;
    }
    if (start.getTime() < when.getTime() - DAY_MS || start.getTime() > when.getTime() + YEAR_MS) continue;

    if (!allDay && start.getTime() < when.getTime() - 5 * 60 * 1000) continue;

    if (c.bare && cands.some((o) => o !== c && !o.bare)) continue;

    if (allDay && cands.some((o) => !o.allDay && o.start.toDateString() === start.toDateString())) continue;
    const key = allDay ? start.toDateString() : start.toISOString();
    if (seen.has(key)) continue;
    seen.add(key);
    const nextDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, d.getHours(), d.getMinutes());
    const end = allDay
      ? nextDay(c.end && c.end.getTime() > start.getTime() ? c.end : start)
      : (c.end && c.end.getTime() > start.getTime() ? c.end : new Date(start.getTime() + HOUR_MS));

    const { title, sentence } = eventTitle(words, c.index, fallback, sender);
    out.push({ title, start: start.toISOString(), end: end.toISOString(), allDay, words: c.words, sentence });
    if (out.length >= MAX_EVENTS) break;
  }
  return out;
}

const pad = (n) => String(n).padStart(2, "0");
const utcStamp = (d) => `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}00Z`;
const dayStamp = (d) => `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`;

export function calendarUrl(event, details = "") {
  const start = new Date(event.start);
  const end = new Date(event.end);
  const nextStart = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 1);
  const endDay = !Number.isNaN(end.getTime()) && dayStamp(end) > dayStamp(start) ? end : nextStart;
  const dates = event.allDay
    ? `${dayStamp(start)}/${dayStamp(endDay)}`
    : `${utcStamp(start)}/${utcStamp(end)}`;
  const q = new URLSearchParams({ action: "TEMPLATE", text: String(event.title || "").slice(0, 200), dates, details: String(details).slice(0, 500) });
  return `https://calendar.google.com/calendar/render?${q}`;
}

const HTML_TAG_RE = /<\/?(p|br|div|span|a|table|tr|td|strong|b|em|i|ul|ol|li|h\d|img)\b[^>]*>/gi;
const HTML_TAGS_MEANS_HTML = 2;

export function plainText(parsed, max = 50000) {
  const text = String(parsed?.text || "").slice(0, max);
  if (!text.trim()) return htmlWords(parsed?.html).slice(0, max);
  if ((text.match(HTML_TAG_RE) || []).length < HTML_TAGS_MEANS_HTML) return text;

  return htmlWords(text).replace(/(\w)(mdash|ndash|lsquo|rsquo|ldquo|rdquo|hellip)(?=\w)/g, (m, before, name) => before + BARE_ENTITIES[name]);
}

const BARE_ENTITIES = { mdash: " - ", ndash: "-", lsquo: "'", rsquo: "'", ldquo: '"', rdquo: '"', hellip: "..." };

export function htmlWords(html) {
  return String(html || "")
    .replace(/<(script|style|head)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>|<\/(p|div|tr|li|h\d)>/gi, "\n")
    .replace(/<\/?[a-z][^>]*>/gi, " ")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#39;|&apos;|&[lr]squo;/g, "'").replace(/&quot;|&[lr]dquo;/g, '"').replace(/&mdash;/g, " - ").replace(/&ndash;/g, "-").replace(/&hellip;/g, "...")
    .replace(/[ \t]+/g, " ")
    .split("\n").map((line) => line.trim()).join("\n")
    .replace(/\n\s*\n+/g, "\n")
    .trim();
}
