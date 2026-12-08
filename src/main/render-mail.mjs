import crypto from "node:crypto";
import { splitQuote } from "./chat-text.mjs";

function pageScript() {
  let last = 0;

  const docProto = Document.prototype;
  const elProto = Element.prototype;
  const nodeProto = Node.prototype;
  const bodyGet = Object.getOwnPropertyDescriptor(docProto, "body").get;
  const rootGet = Object.getOwnPropertyDescriptor(docProto, "documentElement").get;
  const childrenGet = Object.getOwnPropertyDescriptor(elProto, "children").get;
  const classListGet = Object.getOwnPropertyDescriptor(elProto, "classList").get;
  const tagNameGet = Object.getOwnPropertyDescriptor(elProto, "tagName").get;
  const nextSibGet = Object.getOwnPropertyDescriptor(elProto, "nextElementSibling").get;
  const prevSibGet = Object.getOwnPropertyDescriptor(elProto, "previousElementSibling").get;
  const parentElGet = Object.getOwnPropertyDescriptor(nodeProto, "parentElement").get;
  const textContentGet = Object.getOwnPropertyDescriptor(nodeProto, "textContent").get;
  const createEl = (tag) => docProto.createElement.call(document, tag);
  const qsa = (sel) => docProto.querySelectorAll.call(document, sel);
  const qs = (sel) => docProto.querySelector.call(document, sel);
  const closestEl = (el, sel) => elProto.closest.call(el, sel);
  const rectOf = (el) => elProto.getBoundingClientRect.call(el);
  const docBody = bodyGet.call(document);
  const docRoot = rootGet.call(document);
  if (!docBody || !docRoot) return;

  const end = createEl("div");
  end.style.cssText = "clear:both;height:0;margin:0;padding:0;border:0";
  nodeProto.appendChild.call(docBody, end);
  const size = () => {
    const body = getComputedStyle(docBody);
    const below = parseFloat(body.paddingBottom) + parseFloat(body.marginBottom) + parseFloat(body.borderBottomWidth);
    let bottom = rectOf(end).top + scrollY;

    for (const el of childrenGet.call(docBody)) bottom = Math.max(bottom, rectOf(el).bottom + scrollY);
    const h = Math.ceil(bottom + (below || 0));
    if (Math.abs(h - last) > 2) { last = h; parent.postMessage({ mailViewHeight: h }, "*"); }
  };
  const forwarded = (el) => /-{2,}\s*Forwarded message|Begin forwarded message/i.test(String(textContentGet.call(el) || "").slice(0, 400));

  const fold = (nodes) => { for (const n of nodes) classListGet.call(n).add("mv-folded"); };
  const foldQuotes = () => {

    for (const q of qsa(".gmail_quote, blockquote[type='cite'], .yahoo_quoted, .mv-quote")) {
      const parentEl = parentElGet.call(q);
      if (closestEl(q, ".mv-folded") || (parentEl && closestEl(parentEl, ".gmail_quote, blockquote[type='cite'], .mv-quote")) || forwarded(q)) continue;
      fold([q]);
    }
    const outlook = qs("#divRplyFwdMsg, #appendonsend");
    if (outlook && !forwarded(outlook)) {
      const rest = [];
      for (let n = outlook; n; n = nextSibGet.call(n)) rest.push(n);
      const rule = prevSibGet.call(outlook);
      if (rule && tagNameGet.call(rule) === "HR") rest.unshift(rule);
      fold(rest);
    }
  };
  const gone = (img) => {
    if (img.dataset.mvGone) return;
    img.dataset.mvGone = "1";
    const w = elProto.getAttribute.call(img, "width") || img.style.width;
    const h = elProto.getAttribute.call(img, "height") || img.style.height;
    if (!w || !h || parseInt(w, 10) < 8 || parseInt(h, 10) < 8) { img.style.display = "none"; size(); return; }
    const tile = createEl("span");
    tile.className = "mv-gone";
    tile.style.width = /^\d+$/.test(w) ? `${w}px` : w;
    tile.style.height = /^\d+$/.test(h) ? `${h}px` : h;
    elProto.replaceWith.call(img, tile);
    size();
  };
  const checkPictures = () => { for (const i of Array.from(qsa("img"))) if (i.complete && !i.naturalWidth && elProto.getAttribute.call(i, "src")) gone(i); };
  addEventListener("error", (e) => { if (e.target instanceof Element && tagNameGet.call(e.target) === "IMG") gone(e.target); }, true);
  addEventListener("click", (e) => {
    if (e.target instanceof Element && closestEl(e.target, "a, button, input, select, textarea, label")) return;
    if (e.detail > 1 || String(getSelection()).trim()) return;
    parent.postMessage({ mailViewClick: 1 }, "*");
  });
  addEventListener("dblclick", (e) => {
    if (e.target instanceof Element && closestEl(e.target, "a, button, input, select, textarea, label")) return;
    getSelection().removeAllRanges();
    parent.postMessage({ mailViewDouble: 1 }, "*");
  });
  addEventListener("load", () => { checkPictures(); size(); });
  const watch = new ResizeObserver(size);
  watch.observe(docRoot);
  watch.observe(docBody);
  foldQuotes();
  checkPictures();
  size();
}

const SIZE_SCRIPT = `(${pageScript.toString().replace(/\r\n?/g, "\n")})();`;
const SCRIPT_HASH = crypto.createHash("sha256").update(SIZE_SCRIPT).digest("base64");

const BASE_STYLE =
  "html{background:#fff;color:#1d2230}body{margin:0;padding:10px 16px 14px;font:15px/1.55 'Segoe UI',system-ui,sans-serif;" +
  "overflow-wrap:anywhere}img{max-width:100%;height:auto}pre.mail-text{white-space:pre-wrap;font:inherit;margin:0}" +

  "blockquote{margin:10px 0 0;padding:0}" +
  ".mv-gone{display:inline-block;max-width:100%;background:#f0f1f4;border-radius:6px;vertical-align:middle}" +

  ".mv-folded{display:none!important}" +
  ".mv-quote{margin-top:10px}";

export function viewCsp(allowRemote) {

  const remote = allowRemote ? " mail-view:" : "";
  return [
    "default-src 'none'",
    `script-src 'sha256-${SCRIPT_HASH}'`,
    "style-src 'unsafe-inline'",
    `img-src data:${remote}`,
    "font-src data:",
    "form-action 'none'",
    "base-uri 'none'",
  ].join("; ");
}

const escapeHtml = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

export function textToHtml(text) {
  const escaped = escapeHtml(text || "");
  const linked = escaped.replace(/\bhttps?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)\]]/g, (url) => `<a href="${url}">${url}</a>`);
  return `<pre class="mail-text">${linked}</pre>`;
}

const NAMED_ENTITIES = { amp: "&", quot: '"', apos: "'", lt: "<", gt: ">" };

export function decodeHtmlEntities(text) {
  const s = String(text || "");
  if (!s.includes("&")) return s;
  return s.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, (whole, body) => {
    if (body[0] === "#") {
      const code = body[1] === "x" || body[1] === "X" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return NAMED_ENTITIES[body.toLowerCase()] ?? whole;
  });
}

const isSpace = (c) => c === " " || c === "\t" || c === "\r" || c === "\n" || c === "\f";
const isIdentChar = (c) => (c >= "a" && c <= "z") || (c >= "A" && c <= "Z") || (c >= "0" && c <= "9") || c === "_" || c === "-";
const ATTR_DQ_ENTITY = /^(?:&quot;|&#0*34;|&#x0*22;)/i;
const ATTR_SQ_ENTITY = /^(?:&apos;|&#0*39;|&#x0*27;)/i;

function rewriteCssUrls(css, onUrl, { isAttr = false } = {}) {
  const s = String(css || "");
  if (!/url\(/i.test(s)) return s;
  let out = "";
  let pos = 0;
  const re = /url\(/gi;
  for (let m = re.exec(s); m; m = re.exec(s)) {
    const start = m.index;
    if (start > 0 && isIdentChar(s[start - 1])) continue;
    let i = start + 4;
    while (i < s.length && isSpace(s[i])) i++;
    if (i >= s.length) break;

    let openLen = 0;
    let closeQuote = "";
    let closeEntityRe = null;
    if (s[i] === '"' || s[i] === "'") {
      openLen = 1;
      closeQuote = s[i];
    } else if (isAttr && s[i] === "&") {
      const rest = s.slice(i, i + 12);
      const dq = ATTR_DQ_ENTITY.exec(rest);
      const sq = dq ? null : ATTR_SQ_ENTITY.exec(rest);
      if (dq) { openLen = dq[0].length; closeEntityRe = ATTR_DQ_ENTITY; closeQuote = '"'; }
      else if (sq) { openLen = sq[0].length; closeEntityRe = ATTR_SQ_ENTITY; closeQuote = "'"; }
    }

    const valStart = i + openLen;
    let valEnd = -1;
    let afterClose = -1;
    if (openLen > 0) {
      let j = valStart;
      while (j < s.length) {
        if (s[j] === "\\" && j + 1 < s.length) { j += 2; continue; }
        if (closeEntityRe && s[j] === "&") {
          const cm = closeEntityRe.exec(s.slice(j, j + 12));
          if (cm) { valEnd = j; afterClose = j + cm[0].length; break; }
        }
        if (s[j] === closeQuote) { valEnd = j; afterClose = j + 1; break; }
        j++;
      }
    } else {
      let j = valStart;
      while (j < s.length) {
        if (s[j] === "\\" && j + 1 < s.length) { j += 2; continue; }
        if (s[j] === ")" || isSpace(s[j]) || s[j] === '"' || s[j] === "'") break;
        j++;
      }
      valEnd = j;
      afterClose = j;
    }
    if (valEnd < 0) continue;
    let closeParen = afterClose;
    while (closeParen < s.length && isSpace(s[closeParen])) closeParen++;
    if (s[closeParen] !== ")") continue;

    const raw = s.slice(valStart, valEnd).replace(/\\(.)/g, "$1");
    const url = (isAttr ? decodeHtmlEntities(raw) : raw).trim();
    if (/^https?:\/\//i.test(url)) {
      const replacement = onUrl(url);
      if (typeof replacement === "string") {
        out += s.slice(pos, valStart) + replacement + s.slice(valEnd, closeParen + 1);
        pos = closeParen + 1;
      }
    }
    re.lastIndex = closeParen + 1;
  }
  return out ? out + s.slice(pos) : s;
}

const SRC_TAGS = new Set(["img", "input", "source", "v:imagedata", "image"]);
const SRCSET_TAGS = new Set(["img", "source"]);
const NO_BG_TAGS = new Set(["a", "script", "style", "link", "meta", "base", "title", "textarea", "xmp"]);
const RAW_TEXT_TAGS = new Set(["script", "style", "textarea", "title", "xmp", "noscript"]);
const isTagStartChar = (c) => (c >= "a" && c <= "z") || (c >= "A" && c <= "Z");
const isTagNameChar = (c) => isTagStartChar(c) || (c >= "0" && c <= "9") || c === "-" || c === ":" || c === "_";

function findCloseTag(html, lower, tag, from) {
  const needle = `</${tag}`;
  let idx = lower.indexOf(needle, from);
  while (idx >= 0) {
    const after = idx + needle.length;
    if (after >= html.length || isSpace(html[after]) || html[after] === ">" || html[after] === "/") return idx;
    idx = lower.indexOf(needle, after);
  }
  return -1;
}

export function transformHtmlMedia(html, { onUrl = () => undefined, stripSrcset = false } = {}) {
  const s = String(html || "");
  const lower = s.toLowerCase();
  let out = "";
  let pos = 0;

  while (pos < s.length) {
    const lt = s.indexOf("<", pos);
    if (lt < 0) { out += s.slice(pos); break; }
    out += s.slice(pos, lt);

    if (s.startsWith("<!--", lt)) {
      const end = s.indexOf("-->", lt + 4);
      if (end < 0) { out += s.slice(lt); break; }
      out += s.slice(lt, end + 3);
      pos = end + 3;
      continue;
    }

    if (lt + 1 >= s.length || !isTagStartChar(s[lt + 1])) {
      out += "<";
      pos = lt + 1;
      continue;
    }

    let i = lt + 1;
    while (i < s.length && isTagNameChar(s[i])) i++;
    const tag = lower.slice(lt + 1, i);
    if (i < s.length && !isSpace(s[i]) && s[i] !== ">" && s[i] !== "/") {
      out += "<";
      pos = lt + 1;
      continue;
    }

    let tagOut = s.slice(lt, i);
    let closed = false;
    while (i < s.length) {
      const wsStart = i;
      while (i < s.length && isSpace(s[i])) i++;
      if (i >= s.length) { tagOut += s.slice(wsStart); break; }
      if (s[i] === ">") { tagOut += s.slice(wsStart, i + 1); i++; closed = true; break; }
      if (s[i] === "/") { tagOut += s.slice(wsStart, i + 1); i++; continue; }

      const nameStart = i;
      while (i < s.length && !isSpace(s[i]) && s[i] !== "=" && s[i] !== ">" && s[i] !== "/") i++;
      const attrName = lower.slice(nameStart, i);
      if (!attrName) { tagOut += s.slice(wsStart, i + 1); i++; continue; }

      let afterName = i;
      while (afterName < s.length && isSpace(s[afterName])) afterName++;
      let hasVal = false;
      let valStart = afterName;
      let valEnd = afterName;
      let attrEnd = i;
      if (s[afterName] === "=") {
        hasVal = true;
        let v = afterName + 1;
        while (v < s.length && isSpace(s[v])) v++;
        if (s[v] === '"' || s[v] === "'") {
          const q = s[v];
          valStart = v + 1;
          const close = s.indexOf(q, valStart);
          if (close < 0) { valEnd = s.length; attrEnd = s.length; }
          else { valEnd = close; attrEnd = close + 1; }
        } else {
          valStart = v;
          while (v < s.length && !isSpace(s[v]) && s[v] !== ">") v++;
          valEnd = v;
          attrEnd = v;
        }
      }

      if (stripSrcset && attrName === "srcset" && SRCSET_TAGS.has(tag)) {

        tagOut += " ";
      } else if (hasVal && ((attrName === "src" && SRC_TAGS.has(tag)) || (attrName === "background" && !NO_BG_TAGS.has(tag)))) {
        const decoded = decodeHtmlEntities(s.slice(valStart, valEnd)).trim();
        const rep = /^https?:\/\//i.test(decoded) ? onUrl(decoded) : undefined;
        tagOut += typeof rep === "string"
          ? s.slice(wsStart, valStart) + rep + s.slice(valEnd, attrEnd)
          : s.slice(wsStart, attrEnd);
      } else if (hasVal && attrName === "style") {
        const rawStyle = s.slice(valStart, valEnd);
        const rewritten = rewriteCssUrls(rawStyle, onUrl, { isAttr: true });
        tagOut += rewritten !== rawStyle
          ? s.slice(wsStart, valStart) + rewritten + s.slice(valEnd, attrEnd)
          : s.slice(wsStart, attrEnd);
      } else {
        tagOut += s.slice(wsStart, attrEnd);
      }
      i = attrEnd;
    }

    out += tagOut;
    pos = i;
    if (!closed) break;

    if (tag === "style") {
      const closeAt = findCloseTag(s, lower, "style", pos);
      const bodyEnd = closeAt >= 0 ? closeAt : s.length;
      out += rewriteCssUrls(s.slice(pos, bodyEnd), onUrl, { isAttr: false });
      pos = bodyEnd;
    } else if (RAW_TEXT_TAGS.has(tag)) {
      const closeAt = findCloseTag(s, lower, tag, pos);
      const bodyEnd = closeAt >= 0 ? closeAt : s.length;
      out += s.slice(pos, bodyEnd);
      pos = bodyEnd;
    }
  }
  return out;
}

export function extractPictureUrls(html) {
  const out = new Set();
  transformHtmlMedia(html, { onUrl: (u) => { out.add(u); } });
  return [...out];
}

export function countRemote(html) {
  let count = 0;
  transformHtmlMedia(html, { onUrl: () => { count++; } });
  return count;
}

const MAX_INLINED_CHARS = 40 * 1024 * 1024;

export function inlineCid(html, attachments = []) {
  const byId = new Map();
  for (const a of attachments) {
    if (!a?.contentId || !a.content) continue;
    const id = String(a.contentId).replace(/^<|>$/g, "");
    byId.set(id.toLowerCase(), `data:${a.contentType || "application/octet-stream"};base64,${Buffer.from(a.content).toString("base64")}`);
  }
  if (!byId.size) return html;

  const decode = (id) => { try { return decodeURIComponent(id); } catch { return id; } };

  let room = MAX_INLINED_CHARS;
  return String(html).replace(/cid:([^"'\s)>]+)/gi, (whole, id) => {
    const data = byId.get(decode(id).toLowerCase());
    if (!data || data.length > room) return whole;
    room -= data.length;
    return data;
  });
}

const PLACEHOLDER_NAME = /^blocked\.(gif|png)$/i;
const PLACEHOLDER_MAX_BYTES = 2048;
const PLACEHOLDER_URL = /url\(\s*(['"]?)[^)'"]*blocked\.(?:gif|png)\1\s*\)/i;

const classesOf = (tag) => (/\bclass\s*=\s*["']([^"']*)["']/i.exec(tag)?.[1] || "").split(/\s+/).map((c) => c.replace(/^v\d+/, ""));
const attr = (tag, name) => new RegExp(`\\b${name}\\s*=\\s*["']?([^"'>]*)`, "i").exec(tag)?.[1] || "";

export function fixBlockedPlaceholders(html, attachments = [], picturesFor = () => null) {
  const marks = attachments
    .filter((a) => a?.content && PLACEHOLDER_NAME.test(a.filename || "") && (a.size || a.content.length) <= PLACEHOLDER_MAX_BYTES)
    .map((a) => ({ data: Buffer.from(a.content).toString("base64").toLowerCase(), cid: String(a.contentId || "").replace(/^<|>$/g, "").toLowerCase() }));
  const text = String(html);
  if (!marks.length && !PLACEHOLDER_URL.test(text)) return text;
  const isPlaceholder = (src) => { const s = src.toLowerCase(); return marks.some((m) => (m.data && s.includes(m.data)) || (m.cid && s === `cid:${m.cid}`)); };

  const tags = text.match(/<[a-z][^<>]*>/gi) || [];
  const nameTag = tags.find((t) => /^<img\b/i.test(t) && classesOf(t).includes("wm"));
  if (!nameTag || !tags.some((t) => classesOf(t).includes("wrap"))) return text;
  const senderName = attr(nameTag, "alt").trim();
  if (!senderName) return text;
  const pictures = picturesFor(senderName);
  if (!pictures || typeof pictures !== "object") return text;

  const withImages = text.replace(/<img\b[^<>]*>/gi, (tag) => {
    if (!isPlaceholder(attr(tag, "src"))) return tag;
    const role = classesOf(tag).includes("wm") ? "wordmark" : attr(tag, "width") === "600" ? "signatureTop" : "";
    const url = pictures[role];
    return url ? tag.replace(/\bsrc\s*=\s*(["']?)[^"'\s>]+\1/i, `src="${url}"`) : tag;
  });
  return withImages.replace(/<[a-z][a-z0-9]*\b[^<>]*>/gi, (tag) => {
    if (!/blocked\.(?:gif|png)/i.test(tag)) return tag;
    const classes = classesOf(tag);
    const role = classes.includes("wrap") ? "hero" : classes.includes("pad") ? "watermark" : /repeat-x/i.test(tag) ? "signatureTexture" : "";
    const url = pictures[role];
    return url ? tag.replace(new RegExp(PLACEHOLDER_URL.source, "gi"), `url('${url}')`) : tag;
  });
}

const STRIP_TAGS = new Set(["meta", "base", "plaintext"]);

function stripHeadTags(html) {
  const s = String(html || "");
  const lower = s.toLowerCase();
  let out = "";
  let pos = 0;

  while (pos < s.length) {
    const lt = s.indexOf("<", pos);
    if (lt < 0) { out += s.slice(pos); break; }
    out += s.slice(pos, lt);

    if (s.startsWith("<!--", lt)) {
      const end = s.indexOf("-->", lt + 4);
      if (end < 0) { out += s.slice(lt); break; }
      out += s.slice(lt, end + 3);
      pos = end + 3;
      continue;
    }

    if (lt + 1 >= s.length || !isTagStartChar(s[lt + 1])) {
      out += "<";
      pos = lt + 1;
      continue;
    }

    let i = lt + 1;
    while (i < s.length && isTagNameChar(s[i])) i++;
    const tag = lower.slice(lt + 1, i);
    if (i < s.length && !isSpace(s[i]) && s[i] !== ">" && s[i] !== "/") {
      out += "<";
      pos = lt + 1;
      continue;
    }

    let quote = "";
    for (; i < s.length; i++) {
      const c = s[i];
      if (quote) { if (c === quote) quote = ""; }
      else if (c === '"' || c === "'") quote = c;
      else if (c === ">") break;
    }
    const end = Math.min(i + 1, s.length);
    if (STRIP_TAGS.has(tag)) {

      out += " ";
      pos = end;
      continue;
    }
    out += s.slice(lt, end);
    pos = end;
    if (i >= s.length) break;

    if (RAW_TEXT_TAGS.has(tag)) {
      const closeAt = findCloseTag(s, lower, tag, pos);
      const bodyEnd = closeAt >= 0 ? closeAt : s.length;
      out += s.slice(pos, bodyEnd);
      pos = bodyEnd;
    }
  }
  return out;
}

function findRealHeadEnd(html) {
  const s = String(html || "");
  const lower = s.toLowerCase();
  let pos = 0;

  while (pos < s.length) {
    const lt = s.indexOf("<", pos);
    if (lt < 0) return -1;
    if (s.startsWith("<!--", lt)) {
      const end = s.indexOf("-->", lt + 4);
      if (end < 0) return -1;
      pos = end + 3;
      continue;
    }
    if (lt + 1 >= s.length || !isTagStartChar(s[lt + 1])) { pos = lt + 1; continue; }
    let i = lt + 1;
    while (i < s.length && isTagNameChar(s[i])) i++;
    const tag = lower.slice(lt + 1, i);
    if (i < s.length && !isSpace(s[i]) && s[i] !== ">" && s[i] !== "/") { pos = lt + 1; continue; }
    let quote = "";
    for (; i < s.length; i++) {
      const c = s[i];
      if (quote) { if (c === quote) quote = ""; }
      else if (c === '"' || c === "'") quote = c;
      else if (c === ">") break;
    }
    if (i >= s.length) return -1;
    if (tag === "head") return i + 1;
    if (tag === "body") return -1;
    pos = i + 1;
    if (RAW_TEXT_TAGS.has(tag)) {
      const closeAt = findCloseTag(s, lower, tag, pos);
      if (closeAt < 0) return -1;
      pos = closeAt;
    }
  }
  return -1;
}

function findTailPlacement(html) {
  const s = String(html || "");
  const lower = s.toLowerCase();
  let pos = 0;
  let lastBodyClose = -1;
  let unclosedSuffix = "";

  while (pos < s.length) {
    const lt = s.indexOf("<", pos);
    if (lt < 0) break;

    if (s.startsWith("<!--", lt)) {
      const end = s.indexOf("-->", lt + 4);
      if (end < 0) { unclosedSuffix = "-->"; break; }
      pos = end + 3;
      continue;
    }

    if (s[lt + 1] === "/") {
      let i = lt + 2;
      while (i < s.length && isTagNameChar(s[i])) i++;
      const tag = lower.slice(lt + 2, i);
      let j = i;
      while (j < s.length && s[j] !== ">") j++;
      if (tag === "body" && j < s.length && (i === j || isSpace(s[i]))) lastBodyClose = lt;
      if (j >= s.length) { unclosedSuffix = ">"; break; }
      pos = j + 1;
      continue;
    }

    if (lt + 1 >= s.length || !isTagStartChar(s[lt + 1])) { pos = lt + 1; continue; }
    let i = lt + 1;
    while (i < s.length && isTagNameChar(s[i])) i++;
    const tag = lower.slice(lt + 1, i);
    if (i < s.length && !isSpace(s[i]) && s[i] !== ">" && s[i] !== "/") { pos = lt + 1; continue; }

    let quote = "";
    for (; i < s.length; i++) {
      const c = s[i];
      if (quote) { if (c === quote) quote = ""; }
      else if (c === '"' || c === "'") quote = c;
      else if (c === ">") break;
    }
    if (i >= s.length) { unclosedSuffix = `${quote}>`; break; }
    pos = i + 1;
    if (RAW_TEXT_TAGS.has(tag)) {
      const closeAt = findCloseTag(s, lower, tag, pos);
      if (closeAt < 0) { unclosedSuffix = `</${tag}>`; break; }
      pos = closeAt;
    }
  }
  return { lastBodyClose, unclosedSuffix };
}

export function trimQuoteBreaks(html) {

  return html.replace(/(?:<br\s*\/?>\s*)+/gi, (run, at, all) => {
    const before = all.slice(Math.max(0, at - 600), at).trimEnd();
    const after = all.slice(at + run.length, at + run.length + 14);
    const opensQuote = before.endsWith(">") && /^<blockquote\b[^<>]*>$/i.test(before.slice(before.lastIndexOf("<")));
    return opensQuote || /^<\/?blockquote\b/i.test(after) ? "" : run;
  });
}

export function buildViewDoc(parsed, { picturesFor } = {}) {
  const head = `<meta charset="utf-8"><base target="_blank"><style>${BASE_STYLE}</style>`;
  const tail = `<script>${SIZE_SCRIPT}</script>`;
  if (!parsed?.html) {

    const { fresh, quoted } = splitQuote(parsed?.text || "");
    const body = quoted ? `${textToHtml(fresh)}<div class="mv-quote">${textToHtml(quoted)}</div>` : textToHtml(parsed?.text);
    return { doc: `<!doctype html><html><head>${head}</head><body>${body}${tail}</body></html>`, remoteCount: 0 };
  }
  let html = inlineCid(fixBlockedPlaceholders(String(parsed.html), parsed.attachments, picturesFor), parsed.attachments);
  html = stripHeadTags(html);
  html = trimQuoteBreaks(html);
  const remoteCount = countRemote(html);

  const headEnd = findRealHeadEnd(html);
  const withHead = headEnd >= 0
    ? html.slice(0, headEnd) + head + html.slice(headEnd)
    : `<!doctype html><html><head>${head}</head><body>${html}</body></html>`;
  const { lastBodyClose, unclosedSuffix } = findTailPlacement(withHead);
  const doc = lastBodyClose >= 0
    ? withHead.slice(0, lastBodyClose) + tail + withHead.slice(lastBodyClose)
    : withHead + unclosedSuffix + tail;
  return { doc, remoteCount };
}
