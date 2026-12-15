import { app, safeStorage } from "electron";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { cleanAccount, canReusePassword } from "./validate.mjs";
import { createTokenCache, refreshAccess, postForm, createSignInWatch } from "./google-oauth.mjs";
import { readJson, writeJson } from "./safe-json.mjs";

export const PRESETS = {
  spacemail: {
    label: "Spacemail",
    imap: { host: "mail.spacemail.com", port: 993, secure: true },
    smtp: { host: "mail.spacemail.com", port: 465, secure: true },
  },
  gmail: {
    label: "Gmail (app password)",
    note: "Gmail needs an app password, made in your Google account under Security, App passwords.",
    imap: { host: "imap.gmail.com", port: 993, secure: true },
    smtp: { host: "smtp.gmail.com", port: 465, secure: true },
  },
  custom: {
    label: "Other (enter the server settings)",
    imap: { host: "", port: 993, secure: true },
    smtp: { host: "", port: 465, secure: true },
  },
};

const file = () => path.join(app.getPath("userData"), "accounts.json");

const isList = (v) => Array.isArray(v) && v.every((a) => a && typeof a.id === "string");
const readAll = () => readJson(file(), isList) ?? [];
const writeAll = (list) => writeJson(file(), list, isList);

const publicView = ({ passwordEnc, ...rest }) => ({ ...rest, hasPassword: Boolean(passwordEnc) });

export const list = () => readAll().map(publicView);

function encrypt(password) {
  if (!safeStorage.isEncryptionAvailable()) throw new Error("This computer's protected storage is not available, so the password cannot be saved safely.");
  return safeStorage.encryptString(password).toString("base64");
}

export function passwordFor(id) {
  const acc = readAll().find((a) => a.id === id);
  if (!acc?.passwordEnc) throw new Error("No password is saved for this account.");
  if (!safeStorage.isEncryptionAvailable()) throw new Error("This computer's protected storage is not available.");
  try {
    return safeStorage.decryptString(Buffer.from(acc.passwordEnc, "base64"));
  } catch {
    throw new Error("The saved sign-in for this account could not be unlocked. Re-enter it under Settings.");
  }
}

export function keepGoogleClient() {
  const bundled = path.join(app.getAppPath(), "config", "google-oauth.json");
  try {
    if (fs.existsSync(bundled)) fs.writeFileSync(path.join(app.getPath("userData"), "google-oauth.json"), fs.readFileSync(bundled));
  } catch {   }
}

export function googleClient() {
  for (const file of [path.join(app.getAppPath(), "config", "google-oauth.json"), path.join(app.getPath("userData"), "google-oauth.json")]) {
    try {
      const c = JSON.parse(fs.readFileSync(file, "utf8"));
      if (c.clientId && c.clientSecret) return { clientId: String(c.clientId), clientSecret: String(c.clientSecret) };
    } catch {   }
  }
  throw new Error("Sign in with Google is not set up in this copy of the app yet.");
}

let signInListener = () => {};

export const onSignInNeeded = (cb) => { signInListener = cb; };
const signInWatch = createSignInWatch((id) => signInListener(id));

export const accountsNeedingSignIn = () => signInWatch.list().filter((id) => readAll().some((a) => a.id === id));
const googleTokens = createTokenCache((refreshToken) => refreshAccess({ ...googleClient(), refreshToken, fetchJson: postForm }));

export const rememberGoogleToken = (id, accessToken, expiresIn) => { signInWatch.clear(id); googleTokens.set(id, accessToken, expiresIn); };

export const forgetGoogleToken = (id) => { googleTokens.forget(id); };

export async function connectionFor(id) {
  const acc = readAll().find((a) => a.id === id);
  if (!acc) throw new Error("That account no longer exists.");
  if (acc.auth === "google") return { ...publicView(acc), accessToken: await googleTokens.get(id, passwordFor(id)).catch((e) => { throw signInWatch.note(id, e); }) };
  return { ...publicView(acc), password: passwordFor(id) };
}

export function save(draft) {
  const clean = cleanAccount(draft);
  const all = readAll();
  const i = draft?.id ? all.findIndex((a) => a.id === draft.id) : -1;
  const password = String(draft?.password ?? "");
  if (i < 0 && !password) throw new Error("Enter the password for this account.");
  if (all.some((a, k) => k !== i && a.email === clean.email)) throw new Error("That address is already added.");
  const prev = i >= 0 ? all[i] : null;

  const auth = draft?.auth === "google" ? "google" : (password ? "password" : prev?.auth || "password");
  const replace = Boolean(password);

  if (prev && !replace && !canReusePassword(prev, clean)) {
    throw new Error("The server changed, so type the password again.");
  }
  const next = {
    id: prev?.id ?? crypto.randomBytes(4).toString("hex"),
    ...clean,
    auth,
    passwordEnc: replace ? encrypt(password) : prev.passwordEnc,
    createdAt: prev?.createdAt ?? new Date().toISOString(),
  };
  const out = i >= 0 ? all.map((a, k) => (k === i ? next : a)) : [...all, next];
  writeAll(out);
  if (prev && prev.auth === "google" && auth !== "google") {
    googleTokens.forget(prev.id);
    signInWatch.clear(prev.id);
  } else if (auth === "google" && replace) {
    signInWatch.clear(next.id);
  }
  return publicView(next);
}

export function remove(id) {
  const all = readAll();
  if (!all.some((a) => a.id === id)) return false;
  writeAll(all.filter((a) => a.id !== id));
  googleTokens.forget(id);
  signInWatch.clear(id);
  return true;
}
