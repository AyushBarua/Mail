import crypto from "node:crypto";
import { splitQuote } from "./chat-text.mjs";

function pageScript() {
  let last = 0;

  const end = Document.prototype.createElement.call(document, "div");
  end.style.cssText = "clear:both;height:0;margin:0;padding:0;border:0";
  document.body.appendChild(end);
  const size = () => {
    const body = getComputedStyle(document.body);
    const below = parseFloat(body.paddingBottom) + parseFloat(body.marginBottom) + parseFloat(body.borderBottomWidth);
    let bottom = end.getBoundingClientRect().top + scrollY;

    for (const el of document.body.children) bottom = Math.max(bottom, el.getBoundingClientRect().bottom + scrollY);
    const h = Math.ceil(bottom + (below || 0));
    if (Math.abs(h - last) > 2) { last = h; parent.postMessage({ mailViewHeight: h }, "*"); }
  };
  const forwarded = (el) => /-{2,}\s*Forwarded message|Begin forwarded message/i.test(el.textContent.slice(0, 400));

  const fold = (nodes) => { for (const n of nodes) n.classList.add("mv-folded"); };
  const foldQuotes = () => {

    for (const q of document.querySelectorAll(".gmail_quote, blockquote[type='cite'], .yahoo_quoted, .mv-quote")) {
      if (q.closest(".mv-folded") || q.parentElement?.closest(".gmail_quote, blockquote[type='cite'], .mv-quote") || forwarded(q)) continue;
      fold([q]);
    }
    const outlook = document.querySelector("#divRplyFwdMsg, #appendonsend");
    if (outlook && !forwarded(outlook)) {
      const rest = [];
      for (let n = outlook; n; n = n.nextElementSibling) rest.push(n);
      const rule = outlook.previousElementSibling;
      if (rule && rule.tagName === "HR") rest.unshift(rule);
      fold(rest);
    }
  };
  const gone = (img) => {
    if (img.dataset.mvGone) return;
    img.dataset.mvGone = "1";
    const w = img.getAttribute("width") || img.style.width;
    const h = img.getAttribute("height") || img.style.height;
    if (!w || !h || parseInt(w, 10) < 8 || parseInt(h, 10) < 8) { img.style.display = "none"; size(); return; }
    const tile = document.createElement("span");
    tile.className = "mv-gone";
    tile.style.width = /^\d+$/.test(w) ? `${w}px` : w;
    tile.style.height = /^\d+$/.test(h) ? `${h}px` : h;
    img.replaceWith(tile);
    size();
  };
  const checkPictures = () => { for (const i of Array.from(document.images)) if (i.complete && !i.naturalWidth && i.getAttribute("src")) gone(i); };
  addEventListener("error", (e) => { if (e.target && e.target.tagName === "IMG") gone(e.target); }, true);
  addEventListener("click", (e) => {
    if (e.target.closest && e.target.closest("a, button, input, select, textarea, label")) return;
    if (e.detail > 1 || String(getSelection()).trim()) return;
    parent.postMessage({ mailViewClick: 1 }, "*");
  });
  addEventListener("dblclick", (e) => {
    if (e.target.closest && e.target.closest("a, button, input, select, textarea, label")) return;
    getSelection().removeAllRanges();
    parent.postMessage({ mailViewDouble: 1 }, "*");
  });
  addEventListener("load", () => { checkPictures(); size(); });
  const watch = new ResizeObserver(size);
  watch.observe(document.documentElement);
  watch.observe(document.body);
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

export function countRemote(html) {
  const tags = String(html || "").match(/\b(src|background)\s*=\s*["']?\s*https?:/gi) || [];
  const css = String(html || "").match(/url\(\s*["']?\s*https?:/gi) || [];
  return tags.length + css.length;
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
  const pictures = picturesFor(attr(nameTag, "alt").trim()) || {};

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

function stripHeadTags(html) {
  const open = /<(?:meta|base)\b/gi;
  let out = "";
  let from = 0;
  for (let m = open.exec(html); m; m = open.exec(html)) {
    let i = open.lastIndex;
    let quote = "";
    for (; i < html.length; i++) {
      const c = html[i];
      if (quote) { if (c === quote) quote = ""; }
      else if (c === '"' || c === "'") quote = c;
      else if (c === ">") break;
    }

    out += html.slice(from, m.index) + " ";
    from = Math.min(i + 1, html.length);
    open.lastIndex = from;
  }
  return out + html.slice(from);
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

  const withHead = /<head\b[^<>]*>/i.test(html)
    ? html.replace(/<head\b[^<>]*>/i, (m) => m + head)
    : `<!doctype html><html><head>${head}</head><body>${html}</body></html>`;
  const lastBodyEnd = withHead.toLowerCase().lastIndexOf("</body");
  const doc = lastBodyEnd >= 0 ? withHead.slice(0, lastBodyEnd) + tail + withHead.slice(lastBodyEnd) : withHead + tail;
  return { doc, remoteCount };
}
