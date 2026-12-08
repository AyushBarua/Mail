const ON_WROTE_RE = /^[ \t]*On\b(?:[^\n]+\n){0,2}[^\n]*\bwrote:[ \t]*$/gim;
const QUOTE_META_RE = /\b\d{1,2}:\d{2}\b|\b\d{1,4}[-/.]\d{1,2}[-/.]\d{2,4}\b|\b(?:19|20)\d{2}\b|[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+|\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+\d{1,2}\b|\b\d{1,2}\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b/i;
const LINKS_FOOTER_RE = /^Links:\n-{3,}\n(?:\[\d+\][^\n]*(?:\n|$))+$/i;

const QUOTE_STARTS = [
  /^[ \t]*-{2,}\s*Original Message\s*-{2,}[ \t]*$/im,
  /^[ \t]*_{8,}[ \t]*\n[ \t]*From:[^\n]*\n[ \t]*(?:Sent|Date):/im,
  /^[ \t]*From:[^\n]*\n[ \t]*Sent:[^\n]*\n[ \t]*To:/im,
];

function isRealOnWrote(all, m) {
  if (QUOTE_META_RE.test(m[0])) return true;
  return /^(?:\n[ \t]*)*\n[ \t]*>/.test(all.slice(m.index + m[0].length));
}

function splitBottomPost(block) {
  const lines = block.split("\n");
  const firstQ = lines.findIndex((l) => /^>/.test(l));
  if (firstQ < 0) return null;
  let lastQ = firstQ;
  for (let i = firstQ; i < lines.length; i++) {
    if (/^>/.test(lines[i])) lastQ = i;
  }
  const interleaved = lines.slice(firstQ, lastQ + 1).some((l) => l.trim() && !/^>/.test(l));
  if (interleaved) return { fresh: tidy(lines.slice(firstQ).join("\n")), quoted: "" };
  const below = tidy(lines.slice(lastQ + 1).join("\n"));
  if (!below || LINKS_FOOTER_RE.test(below)) return null;
  return { fresh: below, quoted: tidy(lines.slice(0, lastQ + 1).join("\n")) };
}

export function splitQuote(text) {
  const all = String(text || "").replace(/\r\n?/g, "\n");
  let cut = -1;
  ON_WROTE_RE.lastIndex = 0;
  for (let m; (m = ON_WROTE_RE.exec(all)); ) {
    if (isRealOnWrote(all, m)) { cut = m.index; break; }
  }
  for (const re of QUOTE_STARTS) {
    const m = re.exec(all);
    if (m && (cut < 0 || m.index < cut)) cut = m.index;
  }
  if (cut >= 0) {
    const freshAbove = tidy(all.slice(0, cut));
    const rest = all.slice(cut);
    if (!freshAbove) {
      const bottom = splitBottomPost(rest);
      if (bottom) return bottom;
    }
    return { fresh: freshAbove, quoted: tidy(rest) };
  }

  if (/^\s*>/.test(all)) {
    const bottom = splitBottomPost(all);
    if (bottom) return bottom;
  }

  const m = /(?:^|\n)((?:>[^\n]*(?:\n|$))+)\s*$/.exec(all);
  if (m && m.index > 0) return { fresh: tidy(all.slice(0, m.index)), quoted: tidy(all.slice(m.index)) };
  return { fresh: tidy(all), quoted: "" };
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

const FOOTER_RE = /[|@]|https?:|\[\d+\]|\(c\)|©|in your browser|unsubscribe|sent from my/i;

export function quotedReply(quoted) {
  const all = String(quoted || "").replace(/\r\n?/g, "\n");
  const head = /^[ \t]*On\b((?:[^\n]+\n){0,2}?[^\n]*?)\bwrote:[ \t]*$/im.exec(all);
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
  const rawHour = Number(time[1]);
  const minute = Number(time[2]);
  if (minute > 59 || (time[3] ? rawHour < 1 || rawHour > 12 : rawHour > 23)) {
    return { who, date: null };
  }
  let hour = rawHour % (time[3] ? 12 : 24);
  if (time[3] && time[3].toUpperCase() === "P") hour += 12;
  let d = null;
  const iso = /(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/.exec(datePart);
  const numeric = !iso && /(\d{1,2})([-/.])(\d{1,2})\2(\d{4})/.exec(datePart);
  if (iso) {
    d = [Number(iso[1]), Number(iso[2]) - 1, Number(iso[3])];
  } else if (numeric) {
    const a = Number(numeric[1]), sep = numeric[2], b = Number(numeric[3]), year = Number(numeric[4]);
    if (b > 12 && a <= 12) d = [year, a - 1, b];
    else if (a > 12 && b <= 12) d = [year, b - 1, a];
    else if (a <= 12 && b <= 12) {
      const wk = /\b(sun|mon|tue|wed|thu|fri|sat)[a-z]*\b/i.exec(datePart);
      const wantDay = wk ? ["sun", "mon", "tue", "wed", "thu", "fri", "sat"].indexOf(wk[1].toLowerCase()) : -1;
      const dmy = new Date(year, b - 1, a), mdy = new Date(year, a - 1, b);
      if (wantDay >= 0 && mdy.getDay() === wantDay && dmy.getDay() !== wantDay) d = [year, a - 1, b];
      else if (wantDay >= 0 && dmy.getDay() === wantDay && mdy.getDay() !== wantDay) d = [year, b - 1, a];
      else if (sep === "/" && time[3]) d = [year, a - 1, b];
      else d = [year, b - 1, a];
    }
  } else {
    const month = /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b/i.exec(datePart);
    const year = /\b(\d{4})\b/.exec(datePart);
    const day = /\b(\d{1,2})\b/.exec(datePart.replace(/\b\d{4}\b/, ""));
    if (month && year && day) d = [Number(year[1]), MONTHS.indexOf(month[1].toLowerCase()), Number(day[1])];
  }
  const when = d ? new Date(d[0], d[1], d[2], hour, minute) : null;
  const valid = when && !Number.isNaN(when.getTime()) && when.getFullYear() === d[0] && when.getMonth() === d[1] && when.getDate() === d[2];
  return { who, date: valid ? when.toISOString() : null };
}

function trimToLetter(text) {
  let lines = text.split("\n");
  const start = lines.slice(0, GREETING_WITHIN).findIndex((l) => GREETING.test(l.trim()));
  if (start > 0) {
    const above = lines.slice(0, start).filter((l) => l.trim());
    if (above.every((l) => l.trim().length < 60 && !/[.!?]$/.test(l.trim()))) lines = lines.slice(start);
  }
  let end = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (SIGN_OFF.test(lines[i].trim())) { end = i; break; }
  }
  if (end >= 0) {
    const next = lines.slice(end + 1).find((l) => l.trim());
    const nameIdx = next && next.trim().length < 40 && !/[|@[\]]|https?:/.test(next) && !/[.!?]$/.test(next.trim())
      ? lines.indexOf(next, end + 1)
      : -1;
    const cutAt = nameIdx >= 0 ? nameIdx + 1 : end + 1;
    const tail = lines.slice(cutAt).filter((l) => l.trim());
    if (tail.length === 0 || FOOTER_RE.test(tail.join("\n"))) {
      lines = lines.slice(0, cutAt);
    }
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
