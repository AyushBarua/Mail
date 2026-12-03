const QUOTE_STARTS = [
  /^[ \t]*On\b(?:[^\n]*\n){0,2}[^\n]*\bwrote:[ \t]*$/im,
  /^[ \t]*-{2,}\s*Original Message\s*-{2,}[ \t]*$/im,
  /^[ \t]*_{8,}[ \t]*\n[ \t]*From:[^\n]*\n[ \t]*(?:Sent|Date):/im,
  /^[ \t]*From:[^\n]*\n[ \t]*Sent:[^\n]*\n[ \t]*To:/im,
];

export function splitQuote(text) {
  const all = String(text || "").replace(/\r\n?/g, "\n");
  let cut = -1;
  for (const re of QUOTE_STARTS) {
    const m = re.exec(all);
    if (m && (cut < 0 || m.index < cut)) cut = m.index;
  }

  if (cut < 0) {
    const m = /(?:^|\n)((?:>[^\n]*(?:\n|$))+)\s*$/.exec(all);
    if (m && m.index > 0) cut = m.index;
  }
  if (cut < 0) return { fresh: tidy(all), quoted: "" };
  return { fresh: tidy(all.slice(0, cut)), quoted: tidy(all.slice(cut)) };
}

function tidy(s) {
  return s.split("\n").map(trimLineEnd).join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

function trimLineEnd(line) {
  let end = line.length;
  while (end > 0 && (line[end - 1] === " " || line[end - 1] === "\t")) end--;
  return line.slice(0, end);
}

export function isDesigned(html) {
  const s = String(html || "");
  if (!s) return false;
  const own = s.slice(0, firstQuoteIndex(s));
  const coloredTable = /<table\b/i.test(own) && /(?:bgcolor\s*=|background(?:-color|-image)?\s*:)/i.test(own);
  const pictures = (own.match(/<img\b[^<>]*>/gi) || []).filter((tag) => !/\b(?:width|height)\s*=\s*["']?1["'\s>]/i.test(tag));
  return coloredTable || pictures.length > 0;
}

export function firstQuoteIndex(html) {
  const marks = [/<blockquote\b/i, /class\s*=\s*["'][^"']*gmail_quote/i, /id\s*=\s*["']divRplyFwdMsg/i, /id\s*=\s*["']?appendonsend/i];
  let at = html.length;
  for (const re of marks) {
    const m = re.exec(html);
    if (m && m.index < at) at = m.index;
  }
  return at;
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const SIGN_OFF = /^(regards|best regards|kind regards|warm regards|best|thanks|thank you|many thanks|cheers|sincerely|yours sincerely|yours truly)[,.!]?$/i;
const GREETING = /^(hello|hi|hey|dear|good (morning|afternoon|evening))\b/i;
const GREETING_WITHIN = 8;

export function quotedReply(quoted) {
  const all = String(quoted || "").replace(/\r\n?/g, "\n");
  const head = /^[ \t]*On\b((?:[^\n]*\n){0,2}?[^\n]*?)\bwrote:[ \t]*$/im.exec(all);
  if (!head) return null;
  const { who, date } = readHeader(head[1].replace(/\s+/g, " ").trim());
  const after = all.slice(head.index + head[0].length).split("\n");
  const lines = [];
  for (const line of after) {
    if (/^>/.test(line)) lines.push(line.replace(/^> ?/, ""));
    else if (lines.length && line.trim()) break;
  }
  const own = splitQuote(lines.join("\n")).fresh;
  return { who, date, text: trimToLetter(own), browserCopy: browserCopyOf(all) };
}

function readHeader(s) {
  const time = /\b(\d{1,2}):(\d{2})(?:\s*([AP])\.?M\.?)?/i.exec(s);
  if (!time) return { who: s.replace(/^[,\s]+|[,\s]+$/g, ""), date: null };
  const who = s.slice(time.index + time[0].length).replace(/^[,\s]+|[,\s]+$/g, "");
  const datePart = s.slice(0, time.index);
  let hour = Number(time[1]) % (time[3] ? 12 : 24);
  if (time[3] && time[3].toUpperCase() === "P") hour += 12;
  let d = null;
  const numeric = /(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})/.exec(datePart);
  if (numeric) d = [Number(numeric[3]), Number(numeric[2]) - 1, Number(numeric[1])];
  else {
    const month = /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b/i.exec(datePart);
    const year = /\b(\d{4})\b/.exec(datePart);
    const day = /\b(\d{1,2})\b/.exec(datePart.replace(/\b\d{4}\b/, ""));
    if (month && year && day) d = [Number(year[1]), MONTHS.indexOf(month[1].toLowerCase()), Number(day[1])];
  }
  const when = d ? new Date(d[0], d[1], d[2], hour, Number(time[2])) : null;
  return { who, date: when && !Number.isNaN(when.getTime()) ? when.toISOString() : null };
}

function trimToLetter(text) {
  let lines = text.split("\n");
  const start = lines.slice(0, GREETING_WITHIN).findIndex((l) => GREETING.test(l.trim()));
  if (start > 0) lines = lines.slice(start);
  const end = lines.findIndex((l) => SIGN_OFF.test(l.trim()));
  if (end >= 0) {
    const next = lines.slice(end + 1).find((l) => l.trim());
    const name = next && next.trim().length < 40 && !/[|@[\]]|https?:/.test(next) ? next : null;
    lines = lines.slice(0, name ? lines.indexOf(next, end + 1) + 1 : end + 1);
  }
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

function browserCopyOf(all) {
  const m = /in your browser:?\s*\n(?:>\s*\n)*>?\s*(\S+)(?:\s*\[(\d+)\])?/i.exec(all);
  if (!m) return "";
  if (m[2]) {
    const ref = new RegExp(`^\\[${m[2]}\\]\\s*(https?://\\S+)`, "m").exec(all);
    if (ref) return ref[1];
  }
  return /^https?:\/\//.test(m[1]) ? m[1] : `https://${m[1]}`;
}

export function isBlank({ text, html } = {}) {
  if (String(text || "").trim()) return false;
  if (String(html || "").length > 20000) return false;
  const body = String(html || "").replace(/<!--[^]*?-->|<(style|script|head|title)\b[^]*?<\/\1\s*>/gi, "");
  const pictures = (body.match(/<(img|svg|video)\b[^<>]*>/gi) || []).filter((tag) => !/\b(?:width|height)\s*=\s*["\x27]?1["\x27\s>]/i.test(tag));
  if (pictures.length || /background-image\s*:/i.test(body)) return false;
  return !body.replace(/<[^<>]*>/g, "").replace(/&(nbsp|#160|zwnj|#8203);|[​-‍﻿]/gi, "").trim();
}
