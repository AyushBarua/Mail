import { app, safeStorage, shell } from "electron";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { cleanKit, IMAGE_ROLES } from "./kit-schema.mjs";
import { readJson, writeJson as safeWriteJson } from "./safe-json.mjs";

const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
const TYPES = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp" };

const root = () => path.join(app.getPath("userData"), "brands");
const secretsFile = () => path.join(app.getPath("userData"), "kit-secrets.json");
const ID = /^[a-z0-9-]{1,40}$/;

function dirOf(id) {
  if (!ID.test(String(id))) throw new Error("Bad brand kit id.");
  return path.join(root(), id);
}

function writeJson(file, data) {
  safeWriteJson(file, data);
}

function readKit(id) {
  const raw = JSON.parse(fs.readFileSync(path.join(dirOf(id), "brand.json"), "utf8"));
  return { id, ...cleanKit(raw), hasSecret: Boolean(readSecrets()[id]) };
}

export function list() {
  let ids = [];
  try { ids = fs.readdirSync(root()).filter((d) => ID.test(d) && fs.existsSync(path.join(root(), d, "brand.json"))); } catch {   }
  return ids.map((id) => { try { return readKit(id); } catch (e) { return { id, name: id, broken: e.message }; } });
}

export function exists(id) {
  try { return fs.existsSync(path.join(dirOf(id), "brand.json")); } catch { return false; }
}

export function get(id) {
  try { return readKit(id); } catch { throw new Error("That brand kit could not be read."); }
}

const slug = (name) => String(name).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 30) || "kit";

export function save(id, raw) {
  const clean = cleanKit(raw);
  let kitId = id;
  if (!kitId) {
    kitId = slug(clean.name);
    while (fs.existsSync(dirOf(kitId))) kitId = `${slug(clean.name).slice(0, 24)}-${crypto.randomBytes(2).toString("hex")}`;
  } else if (!fs.existsSync(path.join(dirOf(kitId), "brand.json"))) throw new Error("That brand kit no longer exists.");

  const images = Object.fromEntries(Object.entries(clean.images).filter(([, f]) => fs.existsSync(path.join(dirOf(kitId), f))));
  writeJson(path.join(dirOf(kitId), "brand.json"), { ...clean, images });
  if (raw.secret) setSecret(kitId, String(raw.secret));
  return readKit(kitId);
}

export function setImage(id, role, source) {
  if (!Object.hasOwn(IMAGE_ROLES, role)) throw new Error("Unknown picture.");
  const ext = path.extname(source).toLowerCase();
  if (!TYPES[ext]) throw new Error("Pictures must be PNG, JPEG, GIF or WebP.");
  const size = fs.statSync(source).size;
  if (size > MAX_IMAGE_BYTES) throw new Error("That picture is larger than 2 MB. Mail pictures should be small.");
  const kit = readKit(id);

  const base = path.basename(source, path.extname(source)).replace(/[^\w.-]/g, "-").replace(/^[^\w]+/, "").slice(0, 60) || role;
  const taken = new Set(Object.entries(kit.images).filter(([r]) => r !== role).map(([, f]) => f));
  const name = taken.has(`${base}${ext}`) ? `${base}-${role}${ext}` : `${base}${ext}`;
  const old = kit.images[role];
  fs.copyFileSync(source, path.join(dirOf(id), name));
  if (old && old !== name && !taken.has(old)) fs.rmSync(path.join(dirOf(id), old), { force: true });
  return save(id, { ...kit, images: { ...kit.images, [role]: name } });
}

export function removeImage(id, role) {
  const kit = readKit(id);
  const file = kit.images[role];
  const images = { ...kit.images };
  delete images[role];
  const saved = save(id, { ...kit, images });
  if (file && !Object.values(images).includes(file)) fs.rmSync(path.join(dirOf(id), file), { force: true });
  return saved;
}

export async function remove(id) {
  await shell.trashItem(dirOf(id));
  const s = readSecrets({ strict: true });
  if (Object.hasOwn(s, id)) {
    delete s[id];
    writeJson(secretsFile(), s);
  }
  return true;
}

export function importFolder(folder) {
  const raw = JSON.parse(fs.readFileSync(path.join(folder, "brand.json"), "utf8"));
  const clean = cleanKit(raw);
  const created = save("", { ...clean, images: {} });
  try {
    for (const [role, file] of Object.entries(clean.images)) {
      const src = path.join(folder, file);
      if (fs.existsSync(src)) setImage(created.id, role, src);
    }
    return readKit(created.id);
  } catch (e) {
    try { fs.rmSync(dirOf(created.id), { recursive: true, force: true }); } catch {   }
    throw e;
  }
}

export function exportFolder(id, dest) {
  const kit = readKit(id);
  const out = path.join(dest, kit.id);
  fs.mkdirSync(out, { recursive: true });
  const { id: _id, hasSecret: _s, ...data } = kit;
  writeJson(path.join(out, "brand.json"), data);
  for (const file of Object.values(kit.images)) fs.copyFileSync(path.join(dirOf(id), file), path.join(out, file));
  return out;
}

export function imageData(kit, role) {
  const file = kit.images[role];
  if (!file) return null;
  const type = TYPES[path.extname(file).toLowerCase()];
  return `data:${type};base64,${fs.readFileSync(path.join(dirOf(kit.id), file)).toString("base64")}`;
}

export function imageAttachments(kit) {
  return Object.entries(kit.images).map(([role, file]) => ({
    filename: file, path: path.join(dirOf(kit.id), file), cid: `${role}@brand.kit`, contentDisposition: "inline",
  }));
}

export function imageResolver(kit, mode) {
  return (role) => {
    if (!kit.images[role]) return null;
    if (mode === "online" && kit.assetBaseUrl) return kit.assetBaseUrl + kit.images[role];
    if (mode === "attached") return `cid:${role}@brand.kit`;
    return imageData(kit, role);
  };
}

function readSecrets({ strict = false } = {}) {
  const isMap = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);
  try {
    const data = readJson(secretsFile(), isMap);
    if (data) return data;
    if (strict && fs.existsSync(secretsFile())) throw new Error("Saved upload secrets could not be read; refusing to overwrite them.");
    return {};
  } catch (e) {
    if (strict) throw e;
    return {};
  }
}

export function setSecret(id, secret) {
  if (!safeStorage.isEncryptionAvailable()) throw new Error("This computer's protected storage is not available, so the secret cannot be saved safely.");
  writeJson(secretsFile(), { ...readSecrets({ strict: true }), [id]: safeStorage.encryptString(secret).toString("base64") });
}

export function secretFor(id) {
  const enc = readSecrets()[id];
  if (!enc) throw new Error("The browser copy upload secret is not saved for this brand kit. Add it under Settings, Brand kits.");
  if (!safeStorage.isEncryptionAvailable()) throw new Error("This computer's protected storage is not available.");
  try {
    return safeStorage.decryptString(Buffer.from(enc, "base64"));
  } catch {
    throw new Error("The browser copy upload secret could not be unlocked. Re-enter it under Settings, Brand kits.");
  }
}
