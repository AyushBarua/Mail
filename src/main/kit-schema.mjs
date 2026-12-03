export const IMAGE_ROLES = {
  hero: "Background behind the writing (starry sky, texture, photo). Wide, about 1200 px.",
  watermark: "Soft mark behind the opening paragraph. Transparent PNG.",
  signatureTop: "Top edge of the signature, blending the writing area into the signature colour. 1200 px wide.",
  signatureTexture: "Small repeating texture along the bottom of the signature. Transparent PNG.",
  wordmark: "Your name or logo in the signature. Transparent PNG, about twice the shown size.",
};

export const DEFAULT_KIT = Object.freeze({
  version: 1,
  name: "New brand kit",
  senderName: "",
  colors: {
    page: "#eef2f7", pageEnd: "#f3f5f9",
    sky: "#2b4a8b",
    signature: "#1f376b",
    text: "#f3f6fb", link: "#d6e4ff",
    headline: ["#ffffff", "#dfe8f7", "#b8cbea"],
    caption: "#c9d7ef",
    ink: "#0d1b33", body: "#26364d", dim: "#5b6b82",
    signatureText: "#ffffff", signatureLine: "#6f86bd",
  },
  fonts: {
    sans: "'Segoe UI',Helvetica,Arial,sans-serif",
    mono: "Consolas,'Courier New',monospace",
  },
  wordmark: { width: 280, height: 51 },
  images: {},
  assetBaseUrl: "",
  links: [],
  smallPrint: [],
  browserCopy: {
    enabled: false,
    publicBase: "",
    keyPrefix: "mail/",
    accountId: "", bucket: "", accessKeyId: "",
    title: "If this email does not display properly, you can read it in your browser:",
  },
});

const HEX = /^#[0-9a-f]{6}$/i;
const SAFE_FONT = /^[\w\s,'-]{1,200}$/;
const FILE = /^[\w][\w.-]{0,80}\.(png|jpe?g|gif|webp)$/i;

function cleanUrl(u, what, { allowMailto = true } = {}) {
  const s = String(u || "").trim();
  if (!s) return "";
  if (allowMailto && /^mailto:[^\s<>"]+@[^\s<>"]+$/i.test(s)) return s;
  let parsed;
  try { parsed = new URL(s); } catch { throw new Error(`${what} is not a web address.`); }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") throw new Error(`${what} must start with https://.`);
  return parsed.href;
}

const text = (v, max, what) => {
  const s = String(v ?? "").trim();
  if (s.length > max) throw new Error(`${what} is too long (at most ${max} characters).`);
  return s;
};

function cleanColors(c = {}) {
  const out = {};
  for (const [k, def] of Object.entries(DEFAULT_KIT.colors)) {
    if (Array.isArray(def)) {
      const list = Array.isArray(c[k]) ? c[k] : def;
      out[k] = def.map((d, i) => (HEX.test(list[i] || "") ? list[i].toLowerCase() : d));
    } else {
      const v = c[k];
      if (v !== undefined && v !== "" && !HEX.test(v)) throw new Error(`The colour "${k}" must look like #1f4eb9.`);
      out[k] = (v || def).toLowerCase();
    }
  }
  return out;
}

function pattern(v, re, message) {
  const s = String(v || "").trim();
  if (!re.test(s)) throw new Error(message);
  return s;
}

export function cleanKit(raw = {}) {
  const fonts = { ...DEFAULT_KIT.fonts, ...(raw.fonts || {}) };
  for (const [k, v] of Object.entries(fonts)) if (!SAFE_FONT.test(v)) throw new Error(`The ${k} font list has characters that are not allowed.`);
  const images = {};
  for (const [role, file] of Object.entries(raw.images || {})) {
    if (!Object.hasOwn(IMAGE_ROLES, role) || !file) continue;
    if (!FILE.test(file)) throw new Error(`The picture file name "${file}" is not allowed.`);
    images[role] = file;
  }
  const links = (raw.links || []).slice(0, 8).map((l, i) => ({
    label: text(l?.label, 60, `Link ${i + 1}`),
    url: cleanUrl(l?.url, `Link ${i + 1}`),
  })).filter((l) => l.label && l.url);
  const bc = { ...DEFAULT_KIT.browserCopy, ...(raw.browserCopy || {}) };
  const slash = (u) => (u && !u.endsWith("/") ? u + "/" : u);
  const wm = raw.wordmark || {};
  const num = (v, d) => { const n = Math.round(Number(v)); return n >= 20 && n <= 600 ? n : d; };
  return {
    version: 1,
    name: text(raw.name, 60, "The kit name") || DEFAULT_KIT.name,
    senderName: text(raw.senderName, 80, "The name"),
    colors: cleanColors(raw.colors),
    fonts,
    wordmark: { width: num(wm.width, DEFAULT_KIT.wordmark.width), height: num(wm.height, DEFAULT_KIT.wordmark.height) },
    images,
    assetBaseUrl: slash(cleanUrl(raw.assetBaseUrl, "The picture address", { allowMailto: false })),
    links,
    smallPrint: (raw.smallPrint || []).map((s, i) => text(s, 400, `Small print line ${i + 1}`)).filter(Boolean).slice(0, 8),
    browserCopy: {
      enabled: Boolean(bc.enabled),
      publicBase: slash(cleanUrl(bc.publicBase, "The browser copy address", { allowMailto: false })),
      keyPrefix: slash(String(bc.keyPrefix || "").replace(/[^\w/-]/g, "").replace(/^\/+/, "").slice(0, 60)),
      accountId: pattern(bc.accountId, /^[0-9a-f]{0,64}$/i, "The Cloudflare account id should be 32 letters and numbers."),
      bucket: pattern(bc.bucket, /^[a-z0-9-]{0,63}$/, "The bucket name may only use small letters, numbers and dashes."),
      accessKeyId: pattern(bc.accessKeyId, /^\w{0,128}$/, "The access key id has characters that are not allowed."),
      title: text(bc.title, 200, "The browser copy sentence") || DEFAULT_KIT.browserCopy.title,
    },
  };
}

export const browserCopyReady = (kit) =>
  Boolean(kit.browserCopy.enabled && kit.browserCopy.publicBase && kit.browserCopy.accountId && kit.browserCopy.bucket && kit.browserCopy.accessKeyId);
