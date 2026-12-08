const MONTH = "jan(uary)?|feb(ruary)?|mar(ch)?|apr(il)?|may|june?|july?|aug(ust)?|sep(t(ember)?)?|oct(ober)?|nov(ember)?|dec(ember)?";
const NOT_NAMES = new RegExp(`^(${MONTH}|(mon|tues?|wed(nes)?|thu(rs)?|fri|sat(ur)?|sun)(day)?|today|tomorrow|tonight|ist|pst|pdt|est|gmt|utc|cet|am|pm|ok|eod|aoe|move|moving|push|shift|cancel|reschedule)$`, "i");
const NOT_ACRONYMS = /^(hi|hey|dear|all|fyi|asap|urgent|rsvp|tbd|tba|tbc|eta|eob|cob|ooo|wfh|pto|faq|re|fw|fwd|cc|bcc|ps|pps|nb|dm|im|yes|no|not|now|new|due|end|day|date|time|info|note|id|ref|ext|url|pdf|doc|zip|csv|png|jpg|bst|edt|cst|cdt|mst|mdt|cest|eet|eest|wet|west|aest|aedt|acst|awst|jst|kst|sgt|hkt|nzst|nzdt|pt|et|ct|mt|inr|usd|eur|gbp|aud|cad|jpy|sgd|aed|chf|rs|mr|mrs|ms|dr|prof|phd|md)$/i;
const SMALL_WORDS = /^(the|a|an|our|your|my|this|that|next|quick|short|first|same|to|for|of|and|or|we|you|i|is|be|will|at|on|in|by|after|before|during|until|till|from|do|can|could|have|had|schedule|set|book|join|attend|hop|get|let|lets|plan|arrange|shall|would|should|any|some|up|us|me|him|her|them|it|go|see|catch)$/i;
const LINK_WORDS = /^(through|via|by|before|on|at|in|with|to|for|from)$/i;
const TEAM_RE = /\b(team|support|hr|careers|no-?reply|talent|recruiting|admissions|office|cell|desk)\b/i;
const GROUP_RE = /\b(lab|team|class|group|staff|department|batch|club)\b/i;

const KINDS = [
  { kind: "deadline", re: /\b(deadline|due date|last date|closing date|closes)\b/i },
  { kind: "interview", re: /\b(interview|round)\b/i, word: "Interview" },
  { kind: "meeting", re: /\b(call|meeting|meet|catch ?up|chat|talk|walkthrough|discussion|review|sync)\b/i, word: "Call" },
  { kind: "event", re: /\b(webinar|workshop|session|lecture|class|seminar|orientation|exam|test|quiz|viva|presentation|demo|hackathon|jam)\b/i },
  { kind: "due", re: /\b(due|pay(ment)? by|payable)\b/i },
  { kind: "trip", re: /\b(flight|train|journey|departure|check-?in|boarding)\b/i },
  { kind: "task", re: /\b(send|submit|share|complete|finish|upload|sign|return)\b/i },
  { kind: "social", re: /\b(dinner|lunch|breakfast|coffee|party|movie|hangout|birthday|wedding|match|trek|drinks)\b/i },
];

const SENTENCE_END = /[.?!](\s|$)|\n/;

export function sentencesAt(text, index) {
  const lastEnd = (t) => Math.max(t.lastIndexOf(". "), t.lastIndexOf("? "), t.lastIndexOf("! "), t.lastIndexOf("\n")) + 1;
  const start = lastEnd(text.slice(0, index));
  const after = text.slice(index).search(SENTENCE_END);
  const end = after < 0 ? text.length : index + after + 1;
  const prevText = text.slice(0, Math.max(0, start - 1));
  const tidy = (t) => t.replace(/\s+/g, " ").trim();
  return { sentence: tidy(text.slice(start, end)), previous: tidy(prevText.slice(lastEnd(prevText))) };
}

const cap = (t) => (t ? t[0].toUpperCase() + t.slice(1) : t);

function acronym(text) {
  return (text.match(/\b[A-Z]{2,6}\b/g) || []).find((w) => !NOT_NAMES.test(w) && !SMALL_WORDS.test(w) && !NOT_ACRONYMS.test(w)) || "";
}

function dueThing(text) {
  const m = text.match(/\b(submit|send|complete|finish|apply|register|upload|pay|file|book)\b((?:\s+(?:your|the|my|our|a|an))*)\s+([a-z][\w-]*)(?:\s+([a-z][\w-]*))?/i);
  if (!m) return "";
  const verb = m[1].toLowerCase();
  if (verb === "apply") return "application";
  if (verb === "register") return "registration";
  const word = /^[A-Z]{2,6}$/.test(m[3]) && m[4] && !LINK_WORDS.test(m[4]) && !SMALL_WORDS.test(m[4]) ? m[4] : m[3];
  return LINK_WORDS.test(word) || SMALL_WORDS.test(word) ? "" : word.toLowerCase();
}

const UNIT_WORDS = /^(min|mins|minute|minutes|hour|hours|hr|hrs|day|days|week|weeks)$/i;
const FILLER_WORDS = /^(with|like|about|over|via|per|just|also|then|than|very|really|one|two|three|another|other|new|more)$/i;

function leadWords(text) {
  return text.split(/[^A-Za-z-]+|-/).filter((w) => w.length >= 3 && !SMALL_WORDS.test(w) && !UNIT_WORDS.test(w)
    && !FILLER_WORDS.test(w) && !/(ed|ing|ly)$/i.test(w) && !NOT_NAMES.test(w));
}

function namedAs(sentence, re) {

  for (const word of re.source.replace(/^\\b\(|\)\\b$/g, "").split("|")) {
    const m = sentence.match(new RegExp(`(?:^|[^A-Za-z'’])((?:[A-Za-z'’-]+\\s+){0,2})(${word})\\b`, "i"));
    if (!m) continue;
    const lead = leadWords(m[1]);

    if (!lead.length && /^round$/i.test(m[2])) continue;
    return `${lead.join(" ")} ${m[2]}`.trim().toLowerCase();
  }
  return "";
}

function paymentOf(text) {
  const m = text.match(/\b((?:[A-Za-z]+\s+){0,2})(payment|bill|fees?|rent|emi|premium|invoice|subscription|renewal)\b/i);
  if (!m) return "";
  const lead = m[1].trim().split(/\s+/).filter((w) => w && !SMALL_WORDS.test(w) && !/^[A-Z]{2,6}$/.test(w));
  return `${lead.join(" ")} ${m[2]}`.trim().toLowerCase();
}

function topicOf(sentence, word) {
  const m = sentence.match(new RegExp(`\\b${word}\\s+(?:on|about)\\s+([a-z][a-z -]{2,40}?)(?=\\s+(?:on|at|this|next|from|by)\\b|[,.!?]|$)`, "i"));
  return m && !NOT_NAMES.test(m[1].split(" ")[0]) ? ` on ${m[1].trim()}` : "";
}

export function eventTitle(text, index, fallback, sender = "") {
  const { sentence, previous } = sentencesAt(String(text), index);
  const found = KINDS.find((k) => k.re.test(sentence)) || KINDS.find((k) => k.kind !== "event" && k.re.test(previous));
  if (!found) return { title: fallback, sentence };
  const where = found.re.test(sentence) ? sentence : previous;
  const who = String(sender || "").replace(/["']/g, "").replace(/\(.*?\)/g, "").trim();
  const tag = acronym(`${previous} ${sentence}`);
  let title;
  if (found.kind === "deadline" || found.kind === "due") {
    const thing = (found.kind === "due" && paymentOf(sentence)) || dueThing(sentence) || dueThing(previous);
    const body = thing && tag && thing.toLowerCase() === tag.toLowerCase() ? "" : thing;
    title = body || tag ? [tag, body, found.kind === "due" ? "due" : "deadline"].filter(Boolean).join(" ") : `Deadline: ${fallback}`;
  } else if (found.kind === "interview" || found.kind === "meeting") {
    title = (namedAs(sentence, found.re) || namedAs(previous, found.re) || found.word).replace(/\bmeet$/i, "meeting").replace(/^talk$/i, "call");
    if (who && !TEAM_RE.test(who) && !GROUP_RE.test(title)) title = `${title} with ${who}`;
  } else if (found.kind === "task") {

    const m = where.match(/\b(send|submit|share|complete|finish|upload|sign|return)\b(?:\s+(?:your|the|my|our|a|an|us|me|new|updated|revised|final|signed|completed|over))*\s+([a-z][\w-]*(?:\s+and\s+[a-z][\w-]*)?)/i);
    title = m && !SMALL_WORDS.test(m[2]) ? `${m[1].toLowerCase()} ${m[2].toLowerCase()}` : fallback;
  } else if (found.kind === "social") {
    title = where.match(found.re)[0].toLowerCase();
    if (who && !TEAM_RE.test(who)) title = `${title} with ${who}`;
  } else {
    const word = where.match(found.re)[0];
    let named = (namedAs(where, found.re) || word.toLowerCase()) + topicOf(where, word);
    if (tag) named = named.replace(new RegExp(`^${tag}\\s+`, "i"), "");
    const prefix = tag && !new RegExp(`\\b${tag}\\b`, "i").test(named) ? tag : "";
    title = [prefix, named].filter(Boolean).join(" ");
  }

  return { title: cap(title).slice(0, 120), sentence: (previous && previous.length < 200 ? `${previous} ${sentence}` : sentence).slice(0, 400) };
}
