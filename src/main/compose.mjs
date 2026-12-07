export const FORMATS = { letter: "Letter", poster: "Poster" };

const cssUrl = (u) => /^data:[\w/+.-]+;base64,[A-Za-z0-9+/=]+$/.test(String(u)) ? String(u) : esc(String(u).replace(/['"()\\;\s]/g, (c) => "%" + c.charCodeAt(0).toString(16).padStart(2, "0")));

export const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const LINK_RE = /\[([^\]\n]+)\]\(((?:https?:\/\/|mailto:)[^)\s]+)\)/g;

export const formatDate = (d) => new Date(d).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });

const HERO_FADE = 48;

const transparent = (hex) => {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(String(hex));
  return m ? `rgba(${parseInt(m[1], 16)},${parseInt(m[2], 16)},${parseInt(m[3], 16)},0)` : "transparent";
};
export const titleLines =(t) => String(t || "").split("/").map((x) => x.trim()).filter(Boolean).slice(0, 3);
const fillYear = (s, d) => String(s).replaceAll("{year}", String(new Date(d).getFullYear()));

function parts(kit) {
  const c = kit.colors, f = kit.fonts;
  const a = (href, text) => `<a href="${esc(href)}" style="color:${c.link};text-decoration:underline;">${text}</a>`;
  const inline = (s) => {
    let out = "", last = 0;
    for (const m of String(s).matchAll(LINK_RE)) { out += esc(s.slice(last, m.index)) + a(m[2], esc(m[1])); last = m.index + m[0].length; }
    return out + esc(s.slice(last));
  };
  const wrap = "word-wrap:break-word;overflow-wrap:anywhere;word-break:break-word;";
  return {
    inline,
    para: (html) => `<p class="bp" style="margin:0 0 18px;font:400 16px/1.7 ${f.sans};color:${c.text};${wrap}">${html}</p>`,
    listItem: (html) => `<p class="bp" style="margin:0 0 12px;padding-left:20px;text-indent:-14px;font:400 16px/1.65 ${f.sans};color:${c.text};${wrap}">&bull;&nbsp;${html}</p>`,
    label: (t) => `<p class="bp" style="margin:28px 0 12px;font:700 12px/1.4 ${f.sans};letter-spacing:0.16em;text-transform:uppercase;color:${c.link};">${t}</p>`,
    cardHeading: (t, atTop) => `<h2 style="margin:${atTop ? 0 : 28}px 0 14px;font:700 24px/1.25 ${f.sans};letter-spacing:-0.01em;color:${c.headline[0]};">${t}</h2>`,
    subHeading: (t) => `<h3 style="margin:26px 0 10px;font:700 18px/1.3 ${f.sans};letter-spacing:-0.005em;color:${c.headline[0]};">${t}</h3>`,
    headline: (lines) => `<h1 class="h1" style="margin:0;font:800 42px/1.05 ${f.sans};letter-spacing:-0.025em;">${lines.map((l, i) => `<span style="color:${c.headline[Math.min(i, 2)]};">${esc(l)}</span>`).join("<br>")}</h1>`,
    cap: (t) => `<span style="font:700 10px/1.4 ${f.mono};letter-spacing:0.18em;text-transform:uppercase;color:${c.caption};">${esc(t)}</span>`,
  };
}

export function bodyParts(text, p, { poster = true } = {}) {
  const intro = [], sections = [], closing = [];
  let cur = null, ended = false;
  const put = (html) => (cur ? cur.parts : ended ? closing : intro).push(html);
  const take = (chunk) => chunk.split("\n").slice(1).join("\n").trim();
  for (let chunk of String(text || "").split(/\n\s*\n/).map((x) => x.trim()).filter(Boolean)) {
    let first = chunk.split("\n")[0];
    if (poster && /^###(\s|$)/.test(first)) {
      const t = first.replace(/^###\s*/, "").trim();
      if (t) { cur = { title: p.inline(t), parts: [] }; sections.push(cur); ended = false; } else { cur = null; ended = true; }
      chunk = take(chunk);
      if (!chunk) continue;
      first = chunk.split("\n")[0];
    }
    if (poster && /^####\s+\S/.test(first)) { put(p.subHeading(p.inline(first.replace(/^####\s+/, "")))); chunk = take(chunk); if (!chunk) continue; first = chunk.split("\n")[0]; }
    if (/^##\s+\S/.test(first)) { put(p.label(p.inline(first.replace(/^##\s+/, "")))); chunk = take(chunk); if (!chunk) continue; }
    const lines = chunk.split("\n").map((l) => l.trim()).filter(Boolean);
    if (lines.every((l) => /^-\s+\S/.test(l))) lines.forEach((l) => put(p.listItem(p.inline(l.replace(/^-\s+/, "")))));
    else put(p.para(lines.map(p.inline).join("<br>")));
  }
  return { intro, sections, closing };
}

export function plainFromBody(text) {
  const conv = (s) => s.replace(LINK_RE, (_, t, u) => (u.startsWith("mailto:") ? u.slice(7) : `${t} (${u})`));
  const out = [];
  for (const chunk of String(text || "").split(/\n\s*\n/).map((x) => x.trim()).filter(Boolean)) {
    const lines = chunk.split("\n").map((l) => l.trim()).filter((l) => l && !/^###\s*$/.test(l));
    if (!lines.length) continue;
    const rows = lines.map((l) => { const m = l.match(/^#{2,4}\s+(\S.*)$/); return m ? conv(m[1]).toUpperCase() : conv(l); });
    out.push(rows.join(rows.every((r) => /^- /.test(r)) ? "\n\n" : "\n"));
  }
  return out.join("\n\n").trim();
}

function signature(kit, img) {
  const c = kit.colors, f = kit.fonts;
  const sep = `&nbsp;<span style="color:${c.signatureLine};padding:0 3px;">|</span> `;
  const row = kit.links.map((l) => `<a href="${esc(l.url)}" style="color:${c.signatureText};text-decoration:none;">${esc(l.label)}</a>`).join(sep);
  const top = img("signatureTop")
    ? `<td style="padding:0;line-height:0;font-size:0;background:${c.sky};"><img src="${esc(img("signatureTop"))}" width="600" alt="" style="display:block;border:0;width:100%;height:auto;"></td>`

    : `<td height="36" style="padding:0;line-height:36px;font-size:1px;background-color:${c.signature};background-image:linear-gradient(180deg,${c.sky} 0%,${c.signature} 100%);">&nbsp;</td>`;
  const texture = img("signatureTexture") ? `background-image:url('${cssUrl(img("signatureTexture"))}');background-repeat:repeat-x;background-position:center bottom;` : "";
  const name = kit.senderName || kit.name;
  const mark = img("wordmark")
    ? `<img class="wm" src="${esc(img("wordmark"))}" width="${kit.wordmark.width}" height="${kit.wordmark.height}" alt="${esc(name)}" style="display:block;margin:0 auto;border:0;width:${kit.wordmark.width}px;height:${kit.wordmark.height}px;font:600 18px/1.25 ${f.sans};color:${c.signatureText};">`
    : `<div style="font:700 22px/1.3 ${f.sans};letter-spacing:0.01em;color:${c.signatureText};">${esc(name)}</div>`;
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;">
  <tr>${top}</tr>
  <tr>
    <td align="center" bgcolor="${c.signature}" style="padding:6px 14px 30px;text-align:center;background-color:${c.signature};${texture}">
      <div style="line-height:0;font-size:0;">${mark}</div>
      ${row ? `<div class="lk" style="font:400 12px/1.7 ${f.sans};color:${c.signatureText};padding-top:14px;">${row}</div>` : ""}
    </td>
  </tr>
</table>`;
}

export const BROWSER_COPY_DAYS = 30;
const copyUntil = (date) => new Date(date.getTime() + BROWSER_COPY_DAYS * 24 * 3600 * 1000)
  .toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });

function smallPrint(kit, { notes, browserUrl, until }) {
  const c = kit.colors, f = kit.fonts;
  const small = `font:400 12.5px/1.7 ${f.sans};color:${c.dim};`;
  const wrap = "word-wrap:break-word;overflow-wrap:anywhere;word-break:break-word;";
  const row = kit.links.map((l) => `<a href="${esc(l.url)}" style="color:${c.ink};text-decoration:none;">${esc(l.label)}</a>`).join(`&nbsp;<span style="color:${c.dim};padding:0 3px;">|</span> `);
  const fallback = browserUrl
    ? `<p class="lk" style="margin:0 0 10px;font:600 12.5px/1.7 ${f.sans};color:${c.body};">${esc(kit.browserCopy.title)}</p><p class="lk" style="margin:0;font:500 13px/1.7 ${f.sans};${wrap}"><a href="${esc(browserUrl)}" style="color:${c.ink};text-decoration:underline;">${esc(browserUrl.replace(/^https?:\/\//, ""))}</a></p><p class="lk" style="margin:6px 0 0;${small}">This copy stays online until ${esc(until)}.</p>`
    : "";
  const blocks = [
    row && ["34px 34px 4px", `font:400 12px/1.7 ${f.sans};color:${c.ink};text-align:center;`, `<div class="lk">${row}</div>`, "center"],
    notes.length && ["18px 34px 0", "", notes.map((n) => `<p class="lk" style="margin:0 0 12px;${small}${wrap}">${esc(n)}</p>`).join("\n"), ""],
    fallback && ["20px 34px 0", "", fallback, ""],
  ].filter(Boolean);
  if (!blocks.length) return "";
  const rows = blocks.map(([pad, style, inner, align], i) =>
    `<tr><td class="pad"${align ? ` align="${align}"` : ""} style="padding:${i === blocks.length - 1 ? pad.replace(/ 0$/, " 44px") : pad};${style}">${inner}</td></tr>`);
  return `<table role="presentation" class="wrap" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;">\n${rows.join("\n")}\n</table>`;
}

function page(kit, { title, preheader, content, noindex }) {
  const c = kit.colors;
  const bg = `background-color:${c.page};background-image:linear-gradient(180deg,${c.page} 0%,${c.pageEnd} 100%);`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<meta name="supported-color-schemes" content="light">
<title>${esc(title)}</title>${noindex ? '\n<meta name="robots" content="noindex, nofollow">' : ""}
<style>
  @media (max-width:620px) { .wrap { width:100% !important; border-radius:22px !important; overflow:hidden !important; } .outer { padding:12px 12px 16px !important; } .hp, .pad { padding-left:20px !important; padding-right:20px !important; } .h1 { font-size:34px !important; } }
  @media (min-width:621px) { .outer { padding:32px 16px !important; } .wrap { max-width:680px !important; border-radius:22px !important; overflow:hidden !important; } .hp, .pad { padding-left:48px !important; padding-right:48px !important; } .h1 { font-size:56px !important; } .bp { font-size:17px !important; } .wm { width:${Math.round(kit.wordmark.width * 1.21)}px !important; height:${Math.round(kit.wordmark.height * 1.21)}px !important; } .lk { font-size:13.5px !important; } }
</style>
</head>
<body style="margin:0;padding:0;${bg}">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;">${esc(preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${c.page}" style="${bg}">
  <tr><td class="outer" align="center" style="padding:0;">
<!--[if mso]><table role="presentation" width="600" align="center" cellpadding="0" cellspacing="0" border="0"><tr><td><![endif]-->
${content}
<!--[if mso]></td></tr></table><![endif]-->
  </td></tr>
</table>
</body>
</html>
`;
}

export function renderMail({ kit, format = "letter", title = "", body, subject = "", date = new Date(), image = () => null, browserUrl = "", web = false }) {
  const c = kit.colors;
  const p = parts(kit);
  const { intro, sections, closing } = bodyParts(body, p, { poster: format === "poster" });
  const lines = format === "poster" ? titleLines(title) : [];
  const name = kit.senderName || kit.name;
  const heroImg = image("hero");
  const hero = `background-color:${c.sky};${heroImg ? `background-image:url('${cssUrl(heroImg)}');background-repeat:no-repeat;background-position:left top;background-size:100% auto;` : ""}`;
  const watermark = image("watermark");

  const cards = sections.length
    ? sections.map((s, i) => [...(i === 0 ? intro : []), p.cardHeading(s.title, i === 0 && !intro.length), ...s.parts, ...(i === sections.length - 1 ? closing : [])].join("\n"))
    : [[...intro, ...closing].join("\n")];

  const card = (inner, i) => {
    const first = i === 0, last = i === cards.length - 1;
    const rows = [];
    if (first) {
      rows.push(`<tr><td class="hp" style="padding:26px 34px 0;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td>${p.cap(name)}</td><td align="right">${p.cap(formatDate(date))}</td></tr></table></td></tr>`);
      if (lines.length) rows.push(`<tr><td class="hp" style="padding:34px 34px 0;">${p.headline(lines)}</td></tr>`);
      rows.push(`<tr><td class="hp" style="padding:0;line-height:${lines.length ? 44 : 30}px;font-size:1px;">&nbsp;</td></tr>`);
    }
    const wm = first && watermark ? `background-image:url('${cssUrl(watermark)}');background-repeat:no-repeat;background-position:center center;background-size:92% auto;` : "";
    rows.push(`<tr><td class="pad" valign="top" style="padding:${first ? 6 : 36}px 34px ${last ? 26 : 30}px;vertical-align:top;${wm}">\n${inner}\n</td></tr>`);

    if (last && heroImg && image("signatureTop")) rows.push(`<tr><td style="padding:0;height:${HERO_FADE}px;line-height:${HERO_FADE}px;font-size:1px;background-image:linear-gradient(180deg,${transparent(c.sky)} 0%,${c.sky} 100%);">&nbsp;</td></tr>`);
    if (last) rows.push(`<tr><td style="padding:0;">\n${signature(kit, image)}\n</td></tr>`);
    return `<table role="presentation" class="wrap" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${c.sky}" style="width:100%;max-width:600px;${hero}">\n${rows.join("\n")}\n</table>`;
  };

  const gap = `<div style="height:14px;line-height:14px;font-size:1px;">&nbsp;</div>`;
  const notes = kit.smallPrint.map((s) => fillYear(s, date));
  const until = copyUntil(date);
  const foot = smallPrint(kit, { notes, browserUrl: web ? "" : browserUrl, until });
  const content = cards.map(card).join(`\n${gap}\n`) + (foot ? `\n${gap}\n${foot}` : "");
  const html = page(kit, { title: subject || "Mail", preheader: subject, content, noindex: web });

  const sigText = ["--", name, ...kit.links.map((l) => (l.url.startsWith("mailto:") ? l.url.slice(7) : l.label === l.url.replace(/^https?:\/\//, "").replace(/\/$/, "") ? l.url : `${l.label}: ${l.url}`))].join("\n");
  const text = [
    lines.length ? lines.join(" ") : "",
    plainFromBody(body),
    sigText,
    notes.join("\n\n"),
    !web && browserUrl ? `${kit.browserCopy.title}\n${browserUrl}\nThis copy stays online until ${until}.` : "",
  ].filter(Boolean).join("\n\n") + "\n";
  return { html, text };
}

export function leftovers(...texts) {
  const found = texts.join("\n").replace(LINK_RE, "$2").match(/\[[A-Za-z][^\]\n]{0,90}\]/g) || [];
  return [...new Set(found)];
}
