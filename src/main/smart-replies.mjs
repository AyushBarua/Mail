import { NO_REPLY_RE } from "./mail-kind.mjs";

const MAX_SUGGESTIONS = 3;

const OFFER_RE = /\b((pleased|happy|delighted|glad|excited) to (offer|inform you that you|let you know that you|extend)|offer letter|you('ve| have) been (selected|shortlisted for the (role|position|internship))|we would like to offer|we'd like to offer|congratulations[^.!\n]{0,40}\b(offer|selected))\b/i;

const REJECT_RE = /\b(unfortunately[^.!\n]{0,60}\b(application|candidate|progress\w*|position|role|internship|offer)|not (be )?(moving|move) forward|not to (move|proceed|go) (forward|ahead)|decided (not )?to (go|proceed|move forward) with (other|another)|go(ing)? with another candidate|chosen (a|another) candidate|not (been )?selected|regret to inform|will not be (moving|proceeding|offering)|won'?t be (progressing|offering|moving)|position has been (filled|closed)|closed the position|can'?t (sponsor|offer))\b/i;

const CALLED_OFF_RE = /\b(cancel(led)?|postpone[d]?|push|reschedule|move)\b[^.!?\n]{0,30}\b(interview|call|meeting|walkthrough|round|session|chat)\b[^.!?\n]{0,40}(?<!\bto \w+ at [^.!?\n]*)(?:$|[.!?\n])|\b(interview|call|meeting|walkthrough|round|position)\b[^.!?\n]{0,40}\b(cancel(led)?|postponed|(put )?on hold)\b/im;
const ASKS_TIMES_RE = /\b(send|share|give)( me)? (two|three|a few|some|your|other) [^.?!\n]{0,30}\b(times|slots|availability)\b/i;

const PROPOSAL_RE = /\b(works? for|would [^.?!\n]{0,40}work|does [^.?!\n]{0,40}work|okay|ok|fine|good for you|theek|chalein|want in|interested|free|can we|shall we|let'?s|how'?s|join|up for)\b/i;
const REQUEST_RE = /\b(can|could|would|will) you (please )?(send|share|forward|mail|upload|bring|sign|pass)\b|\bplease (send|share|sign|upload|transfer|bring)\b|\b(send|bhej)\b[^.?!\n]{0,30}\b(please|de)\b/i;

const SIGNOFF_RE = /^\s*(thanks|thank you|many thanks|thanks again|cheers|regards|best)[,!.]?\s*$/gim;

const TEAM_NAME_RE = /\b(team|support|hr|careers|recruiting|talent|admissions|office|desk|no-?reply|cell|committee|cent(re|er)|department|dept|group|admin|placements?)\b/i;
const HOUR_MS = 60 * 60 * 1000;

const MEET_RE = /\b(interview|call|meeting|meet|chat|catch up|discussion|walkthrough|slot|schedule|reschedule|availability|available|free (on|at|this|next)|works for you|convenient|calendar invite|round)\b/i;
const DEADLINE_RE = /\b(deadline|due (on|by)?|last date|submit (it |this |the \w+ )?by|before|no later than|latest by)\b/i;
const CONFIRM_RE = /\b(please confirm|kindly confirm|confirm (your|the|if|whether|that)|let (me|us) know if (this|that|it) works|can you confirm|could you confirm)\b/i;
const THINGS = String.raw`portfolio|resume|résumé|cv|work samples?|reel|demo reel|showreel|transcripts?|documents?|id proof|aadhaar|pan|photos?|details|availability|bank details|marksheets?|certificates?|case stud(?:y|ies)|links?|github|website`;
const ASK_DOC_RE = new RegExp(String.raw`\b(send|share|attach|provide|submit|forward|upload|email)\b[^.?!\n]{0,50}?\b(${THINGS})\b`, "i");
const AND_THING_RE = new RegExp(String.raw`^\s*(?:,|and|&)\s*(?:your\s+|a\s+|the\s+)?(${THINGS})\b`, "i");
const QUESTION_RE = /\?|\b(could you|can you|would you|will you|do you|are you|please let me know|let me know|let us know|kindly (let|share|send)|i was wondering)\b/i;

const OPEN_QUESTION_RE = /(^|[.!\n]\s*)(what|when|which|where|how|who|why)\b[^?]*\?/i;

const ACK_RE = /\b(thank(s| you) for (applying|your (application|interest|mail|email|message|time|patience|submission)|reaching out|getting in touch|writing|contacting)|we have received your|has been received)\b/i;

const ANSWERED_RE = /\b((regarding|to answer|in answer to|as for|answering|about) your (questions?|quer(y|ies))|hope (this|that) (helps|answers|clarifies)|to clarify)\b/i;
const APPLY_RE = /\b(apply|application|regist\w*)\b/i;
const ASKS_ME_RE = /\b(please|kindly|need|must|should|you have to|(encourage|ask|request|remind) you to|make sure|remember to|don'?t forget)\b/i;
const THANKS_RE = /\b(thank you|thanks|thankyou|grateful|appreciate)\b/i;
const NEWS_RE = /\b(fyi|for your information|just (wanted|a quick note) to (let you know|update)|update|heads up|please note|note that|has been (moved|changed|updated|postponed|cancelled|rescheduled))\b/i;
const ABBR_TITLE_RE = /^(dr|prof|mr|mrs|ms)\.?$/i;
const FULL_TITLE_RE = /^(professor|sir|madam)\.?$/i;
const POST_NOMINAL_RE = /^(?:ph\.?d\.?|m\.?d\.?|m\.?sc\.?|b\.?sc\.?|m\.?tech\.?|b\.?tech\.?|m\.?b\.?a\.?|m\.?a\.?|b\.?a\.?|j\.?d\.?|d\.?d\.?s\.?|ll\.?m\.?|ll\.?b\.?|d\.?phil\.?|ed\.?d\.?|jr\.?|sr\.?|ii|iii|iv|esq\.?|cpa|rn|pe|ret\.?|frs|fieee)$/i;
const NOT_A_PERSON = new Set(["update", "alert"]);
const THE_SHARE_WORDS = new Set(["details", "links", "link"]);
const NOT_ATTACHABLE_RE = /\b(availability|details|links?|github|website)\b/i;

function isNoReplyAddress(address) {
  const local = String(address || "").toLowerCase().split("@")[0];
  return Boolean(local) && (NO_REPLY_RE.test(local) || /no[-_.]?reply|do[-_.]?not[-_.]?reply/i.test(local));
}

function greetingName(p) {
  let name = String(p?.name || "").replace(/["']/g, "").replace(/\(.*?\)/g, "").trim();
  if (!name || TEAM_NAME_RE.test(name)) return "";
  const commaIdx = name.indexOf(",");
  if (commaIdx > 0 && name.slice(0, commaIdx).trim().split(/\s+/).length >= 2) {
    name = name.slice(0, commaIdx).trim();
  }
  const parts = name
    .split(/\s+/)
    .map((w) => w.replace(/^,+|,+$/g, ""))
    .filter(Boolean);
  while (parts.length > 1 && POST_NOMINAL_RE.test(parts[parts.length - 1])) parts.pop();
  if (parts.length > 1 && (ABBR_TITLE_RE.test(parts[0]) || FULL_TITLE_RE.test(parts[0]))) {
    const last = parts[parts.length - 1];
    if (POST_NOMINAL_RE.test(last) || !/^[\p{L}][\p{L}.-]*$/u.test(last)) return "";
    const rawTitle = parts[0].replace(/\.+$/, "");
    const title = `${rawTitle[0].toUpperCase()}${rawTitle.slice(1).toLowerCase()}${ABBR_TITLE_RE.test(parts[0]) ? "." : ""}`;
    return `${title} ${last}`;
  }
  const first = parts[0] || "";
  return /^[\p{L}][\p{L}.-]*$/u.test(first) && first.length > 1
    && !POST_NOMINAL_RE.test(first) && !ABBR_TITLE_RE.test(first) && !FULL_TITLE_RE.test(first)
    ? first : "";
}

export function whenText(event, now = new Date()) {
  const d = new Date(event.start);
  const day = d.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "short", ...(d.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }) });
  if (event.allDay) return day;
  const time = d.toLocaleTimeString("en-US", { hour: "numeric", minute: d.getMinutes() ? "2-digit" : undefined }).toLowerCase().replace(/\s+/g, " ");
  return `${day} at ${time}`;
}

const tidyThing = (t) => {
  const x = t.toLowerCase();
  return x === "cv" ? "CV" : x === "github" ? "GitHub" : x === "pan" ? "PAN" : x;
};

function askedFor(text) {
  const m = String(text).match(ASK_DOC_RE);
  if (!m) return "";
  if (/\b(i|we)('ll| will| shall| can) ?$/i.test(String(text).slice(Math.max(0, m.index - 12), m.index))) return "";
  const thing = tidyThing(m[2]);
  const more = String(text).slice(m.index + m[0].length).match(AND_THING_RE);
  const second = more ? tidyThing(more[1]) : "";
  return second && second !== thing ? `${thing} and ${second}` : thing;
}

const whole = (greet, line) => `${greet}\n\n${line}\n\nRegards,`;

export function suggestReplies(mail) {
  if (!mail || mail.mine || NOT_A_PERSON.has(mail.kind) || NOT_A_PERSON.has(mail.rawKind)) return [];
  if (!mail.personal && isNoReplyAddress(mail.from?.address)) return [];
  const raw = String(mail.text || "").slice(0, 5000);
  const text = raw.replace(SIGNOFF_RE, "");
  if (!raw.trim()) return [];
  const words = `${mail.subject || ""}\n${text}`;
  const name = greetingName(mail.from);
  const greet = name ? `Hello ${name},` : "Hello,";
  const now = mail.now || new Date();
  const events = (mail.events || []).filter((e) => new Date(e.start).getTime() > now.getTime() - HOUR_MS);
  const out = [];
  const add = (line) => {
    if (out.length < MAX_SUGGESTIONS && !out.some((s) => s.label === line)) out.push({ label: line, text: whole(greet, line) });
  };

  if (ANSWERED_RE.test(words)) add("Thank you for the detailed answers, this is very helpful.");
  if (OFFER_RE.test(words) && !REJECT_RE.test(words)) {
    add("Thank you so much! I'm delighted to accept. Please let me know the next steps.");
    add("Thank you! Could you share the offer details and the joining timeline?");
    add("Thank you for the offer. May I take a couple of days to consider it?");
  }
  if (REJECT_RE.test(words) && !OFFER_RE.test(words)) {
    add("Thank you for letting me know and for considering me. I would love to be kept in mind for future openings.");
    add("Thank you for the update. Could you share any feedback on my application?");
    add("Thank you for your time. I hope our paths cross again.");
  }
  const meeting = MEET_RE.test(words);
  const calledOff = CALLED_OFF_RE.test(text);
  if (calledOff) {
    if (ASKS_TIMES_RE.test(text)) add("Sure, I'll send a few times that work for me.");
    add("Thanks for letting me know.");
  } else if (meeting && events.length) {
    add(`${whenText(events[0], now)} works ${events.length > 1 ? "best " : ""}for me. Looking forward to it.`);
    if (events.length > 1) add(`${whenText(events[1], now)} works for me. Looking forward to it.`);
    add("I'm not available then, unfortunately. Could we find another time?");
  } else if (meeting && QUESTION_RE.test(words) && !askedFor(words)) {
    add("I'm available this week. Please let me know a time that suits you.");
    add("Could you share a few time slots that work for you?");
  }

  if (DEADLINE_RE.test(words) && events.length && !meeting && ASKS_ME_RE.test(text)) {
    const applying = APPLY_RE.test(words);
    add(applying ? `I will submit my application before ${whenText(events[0], now)}.` : `Noted, I will do it before ${whenText(events[0], now)}.`);
  }
  const thing = askedFor(words);
  if (thing) {
    const theirs = THE_SHARE_WORDS.has(thing) ? `the ${thing}` : `my ${thing}`;
    add(`Sure, I will share ${theirs} today.`);
    if (!NOT_ATTACHABLE_RE.test(thing)) {
      add(`Please find ${theirs} attached.`);
    } else if (/\bavailability\b/i.test(thing)) {
      add("I'm available this week. Please let me know a time that suits you.");
    } else {
      add(`I'll send ${theirs} over shortly.`);
    }
  }
  if (CONFIRM_RE.test(words)) {
    add("Yes, I confirm. Thank you.");
    add("Confirmed, see you then.");
  }
  if (out.length < 2 && ACK_RE.test(words)) {
    add("Thank you for the update. I look forward to hearing from you.");
    add("Thank you! Please let me know if you need anything else from me.");
  }
  if (out.length < 2 && QUESTION_RE.test(text)) {
    const open = OPEN_QUESTION_RE.test(text);
    if (!open && REQUEST_RE.test(text)) add("Sure, I'll send it today.");
    else if (!open && !PROPOSAL_RE.test(text) && !events.length) {   }
    else add(open ? "Thank you, let me check and send you the details shortly." : "Yes, that works for me.");
    add(open ? "Good question. I will get back to you on this today." : "Thank you for asking. Let me check and get back to you shortly.");
  }
  if (out.length < 2 && NEWS_RE.test(words)) {
    add("Thanks for the update.");
    add("Noted, thank you for letting me know.");
  }
  if (out.length < 2 && THANKS_RE.test(text) && !ACK_RE.test(words)) {
    add("You're welcome! Happy to help.");
    add("Thank you, I appreciate it.");
  }
  if (out.length < 2) {
    add("Thank you for your mail. I will get back to you soon.");
    add("Thanks, noted.");
  }
  return out;
}
