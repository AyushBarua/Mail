import { app, BrowserWindow, dialog, ipcMain, nativeTheme, powerMonitor, safeStorage, screen, session, shell } from "electron";
import { simpleParser } from "mailparser";
import { createPictureCache, pictureUrls } from "./picture-cache.mjs";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isAppPage, isSafeExternal, allowPermission } from "./app-guard.mjs";
import * as accounts from "./accounts.mjs";
import { testAccount } from "./connection.mjs";
import { discover, realNetwork } from "./autoconfig.mjs";
import { signInWithGoogle, postForm } from "./google-oauth.mjs";
import { cleanAccount, canReusePassword } from "./validate.mjs";
import { createImap } from "./imap.mjs";
import { createSorter } from "./sorter.mjs";
import { classify } from "./mail-kind.mjs";
import { findCode, findEvents, findLinks, calendarUrl, plainText } from "./extract.mjs";
import { suggestReplies } from "./smart-replies.mjs";
import { createCache } from "./mail-cache.mjs";
import { createDemo, DEMO_ACCOUNT } from "./demo-mailbox.mjs";
import * as viewer from "./viewer.mjs";
import * as kits from "./kits.mjs";
import { cleanKit, browserCopyReady } from "./kit-schema.mjs";
import { renderMail } from "./compose.mjs";
import { testUpload } from "./browser-copy.mjs";
import { createOutgoing, rememberPicked } from "./outgoing.mjs";
import { draftFromParsed } from "./drafts.mjs";
import { createDraftStore } from "./draft-store.mjs";
import { createTemplates } from "./templates.mjs";
import { createPictureMemory, pictureKey, senderPictureKey, createPictureMode } from "./pictures-memory.mjs";
import { createStorage } from "./storage.mjs";
import { splitQuote, isDesigned, quotedReply, isBlank } from "./chat-text.mjs";
import { createSearchIndex, peopleOf, cardOf } from "./search-index.mjs";
import { wholeWords, whyLine } from "./search-why.mjs";
import { fillIndex } from "./search-fill.mjs";
import { createAfterSave } from "./after-save.mjs";
import { createVerifierMemory, senderVerdict, readAuth } from "./sender-check.mjs";
import { riskOf, saveAlert, safeFileName, markFromInternet, scanFile } from "./attachment-risk.mjs";
import { checkPhishing, phishingReasons } from "./phishing.mjs";
import { createSpamMemory, isSpam, RECENT_DAYS } from "./spam-filter.mjs";
import { startUpdates, createGithubEtagProbe } from "./updater.mjs";
import { createRequire } from "node:module";

const here = path.dirname(fileURLToPath(import.meta.url));

const DEV_ONLY = new Set(["smoke", "smoke-script", "smoke-click", "page"]);
const arg = (name) => {
  if (app.isPackaged && DEV_ONLY.has(name)) return null; const a = process.argv.find((x) => x === `--${name}` || x.startsWith(`--${name}=`)); return a === undefined ? null : (a.split("=").slice(1).join("=") || ""); };

const SMOKE_OUT = arg("smoke") === null ? null : (arg("smoke") || path.join(app.getPath("temp"), "mail-smoke.png"));
const SMOKE_PAGE = arg("page") || "";
const SMOKE_CLICK = arg("smoke-click") || "";

const SMOKE_SCRIPT = arg("smoke-script") || "";

const TEST_APP = app.getName() === "Mail Test";
const DEMO = arg("demo") !== null || TEST_APP;
const TEST_MAILS = TEST_APP ? path.join(app.getPath("home"), "Documents", "Mail-testing", "sample-mails.json") : "";

if (!SMOKE_OUT && !app.requestSingleInstanceLock()) app.quit();
viewer.registerScheme();

const pictureDir = path.join(app.getPath("userData"), "mail-pictures");
const pictureCache = createPictureCache(pictureDir);
viewer.usePictureCache(pictureCache);

const savedMail = createCache(path.join(app.getPath("userData"), "saved-mail"), { onWipe: (acc, folder) => { searchIndex.removeFolder(acc, folder); storage.forgetFolder(acc, folder); verifiers.forgetFolder?.(acc, folder); } });

const searchIndex = createSearchIndex(DEMO ? null : path.join(app.getPath("userData"), "search-index.json"));

const verifiers = createVerifierMemory(DEMO ? null : path.join(app.getPath("userData"), "sender-verifiers.json"));

function validDate(value) {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

function indexParsed(acc, folder, uid, parsed) {
  if (removedAccounts.has(acc)) return;
  const people = peopleOf({ from: parsed.from?.value, to: parsed.to?.value, cc: parsed.cc?.value });
  searchIndex.addText(acc, folder, uid, { subject: parsed.subject || "", people, text: plainText(parsed), card: cardOf(folder, uid, parsed) });
}

async function indexOne(acc, folder, uid, raw) { indexParsed(acc, folder, uid, await simpleParser(raw)); }

function isUntrustedFolder(acc, folder) {
  const f = String(folder || "");
  if (/junk|spam|bulk|trash|deleted|\bbin\b/i.test(f)) return true;
  try {
    const folders = savedMail.readFolders(acc);
    if (Array.isArray(folders)) {
      const hit = folders.find((x) => x?.path === f);
      if (hit && (hit.special === "\\Junk" || hit.special === "\\Trash")) return true;
    }
  } catch {   }
  return false;
}

async function keepPictures(acc, folder, uid, parsed) {
  if (DEMO || pictureMode().get() !== "always") return;

  if (isUntrustedFolder(acc, folder)) return;

  if (senderOf(acc, parsed) !== "pass" || warningsOf(acc, parsed).length) return;
  const froms = people(parsed.from);
  if (froms.some((f) => spamMemory.choiceOf(acc, f.address) === "spam")) return;
  const urls = pictureUrls(parsed.html || "");
  if (!urls.length) return;
  pictureLine = pictureLine.then(() => pictureCache.warm(urls)).catch(() => {});
}
let pictureLine = Promise.resolve();

const spamMemory = createSpamMemory(DEMO ? null : path.join(app.getPath("userData"), "spam-senders.json"));

async function failedSenderCheck(acc, folder, list) {
  for (const uid of list) {
    try {
      const raw = savedMail.readBody(acc, folder, uid);
      if (raw && senderOf(acc, await simpleParser(raw)) === "fail") return true;
    } catch {   }
  }
  return false;
}

function arrivalTime(acc, folder, uid, parsed) {
  const topReceived = (parsed.headerLines || []).find((h) => /^received\s*:/i.test(h?.line || ""));
  if (topReceived) {
    const unfolded = topReceived.line.replace(/\r?\n[ \t]+/g, " ");
    const semi = unfolded.lastIndexOf(";");
    if (semi >= 0) {
      const d = validDate(unfolded.slice(semi + 1).trim());
      if (d) return d.getTime();
    }
  }
  try {
    const summary = savedMail.readIndex(acc, folder).get(uid);
    const fromSummary = validDate(summary?.internalDate || summary?.date);
    if (fromSummary) return fromSummary.getTime();
  } catch {   }
  return validDate(parsed.date)?.getTime() || 0;
}

async function junkStep(acc, folder, uid, parsed) {
  if (DEMO || String(folder).toUpperCase() !== "INBOX") return;

  const arrived = arrivalTime(acc, folder, uid, parsed);
  if (arrived && Date.now() - arrived > RECENT_DAYS * 24 * 60 * 60 * 1000) return;
  if (spamMemory.wasMoved(acc, parsed.messageId)) return;
  const froms = people(parsed.from);
  const entries = froms.length ? froms : [{ name: "", address: "" }];
  const sender = senderOf(acc, parsed);
  const knownDomains = sorter.domainsWrittenTo(acc, ownAddress(acc));
  const replyTo = people(parsed.replyTo)[0]?.address || "";

  const strongSet = new Set();
  for (const from of entries) {
    for (const r of phishingReasons({ fromName: from.name || "", fromAddress: from.address || "", replyTo, html: parsed.html || "", sender, knownDomains })) {
      if (r.strong) strongSet.add(r.text);
    }
  }
  const strong = [...strongSet];
  const choice = entries.some((f) => spamMemory.choiceOf(acc, f.address) === "spam")
    ? "spam"
    : entries.length === 1 ? spamMemory.choiceOf(acc, entries[0].address) : "";
  if (!isSpam({ choice, sender, warnings: strong })) return;
  await box.move(acc, folder, [uid], "junk");
  spamMemory.noteMoved(acc, parsed.messageId);
  storage.dropFromMemory(acc, folder, [uid]);
  try { fs.appendFileSync(path.join(app.getPath("userData"), "mail.log"), `${new Date().toISOString()} spam: moved ${folder}:${uid} to Junk\n`); } catch {   }
}

const afterSave = createAfterSave({ readBody: (acc, folder, uid) => savedMail.readBody(acc, folder, uid), parse: (raw) => simpleParser(raw), steps: [indexParsed, junkStep, keepPictures] });

const removedAccounts = new Set();
const mailCache = {
  ...savedMail,
  putBody: (acc, folder, uid, raw) => { if (removedAccounts.has(acc)) return; savedMail.putBody(acc, folder, uid, raw); afterSave.add(acc, folder, uid); },
  writeFolders: (acc, folders) => { if (removedAccounts.has(acc)) return; savedMail.writeFolders(acc, folders); },
  checkValidity: (acc, folder, validity) => (removedAccounts.has(acc) ? false : savedMail.checkValidity(acc, folder, validity)),
  readIndex: (acc, folder, uidValidity) => (removedAccounts.has(acc) ? new Map() : savedMail.readIndex(acc, folder, uidValidity)),
  updateItems: (acc, folder, fn) => { if (removedAccounts.has(acc)) return; savedMail.updateItems(acc, folder, fn); },
  writeIndex: (acc, folder, validity, map) => {
    if (removedAccounts.has(acc)) return;
    savedMail.writeIndex(acc, folder, validity, map);
    searchIndex.addSummaries(acc, folder, [...map.values()]);
    verifiers.see(acc, map.values());
  },

  removeBodies: (acc, folder, uids) => { savedMail.removeBodies(acc, folder, uids); searchIndex.remove(acc, folder, uids); },
  clearAccount: (acc) => { savedMail.clearAccount(acc); searchIndex.removeAccount(acc); verifiers.forget(acc); spamMemory.forget(acc); },
};
let indexQueue = Promise.resolve();

function fillSearchIndex() {
  if (DEMO) return;
  const folders = savedMail.savedFolders();
  indexQueue = indexQueue
    .then(() => fillIndex(folders, {
      readBody: savedMail.readBody,
      addSummaries: searchIndex.addSummaries,
      indexOne,
      hasText: (acc, folder, uid) => searchIndex.hasText(acc, folder, uid),
    }))
    .then(() => { if (!searchIndex.filled) searchIndex.markFilled(); })
    .catch(() => {   });
}

async function searchFolder(id, folder, query, { online }) {
  const saved = savedMail.readIndex(id, folder);
  const found = new Map();
  for (const hit of searchIndex.search(id, folder, query)) {

    const m = saved.get(hit.uid) || hit.card;
    if (m) found.set(m.uid, { m, whole: wholeWords(hit.queryTerms, hit.terms), hit });
  }
  let offline = false;
  let authError = false;
  let error = "";
  if (online) {
    try {
      const page = await box.messages(id, folder, { query });
      if (page?.offline) {
        offline = true;
        authError = Boolean(page.authError);
        error = page.error || "";
      }
      for (const m of (page?.threads || []).flatMap((t) => t.messages)) if (m.path === folder && !found.has(m.uid)) found.set(m.uid, { m, whole: false, hit: null });
    } catch (e) {
      offline = true;
      authError = e?.code === "SIGN_IN_NEEDED" || /sign in with google again|address or password was not accepted/i.test(String(e?.message || ""));
      error = e.message;
    }
  }

  const time = (x) => Date.parse(x.m.date) || 0;
  const ranked = [...found.values()].sort((a, b) => Number(b.whole) - Number(a.whole) || time(b) - time(a)).slice(0, SEARCH_LIMIT);
  const threads = await Promise.all(ranked.map(async ({ m, hit }, i) => ({
    id: m.key, subject: m.subject || "", messages: [m], latest: m.date, unread: m.seen ? 0 : 1, single: true,
    why: hit ? await whyOf(id, folder, m, hit.match, i < WHY_TEXT_LIMIT) : null,
  })));
  return { threads, more: false, next: 0, offline, authError, error, searched: true };
}
const SEARCH_LIMIT = 200;
const WHY_TEXT_LIMIT = 40;

async function whyOf(id, folder, m, match, withText) {
  const inText = Object.values(match || {}).flat().includes("text");
  let text = "";
  if (inText && withText) {
    const raw = savedMail.readBody(id, folder, m.uid);
    if (raw) text = plainText(await simpleParser(raw).catch(() => ({})));
  }
  return whyLine(m, match, text);
}
const box = DEMO ? createDemo(TEST_MAILS) : createImap(async (id) => accounts.connectionFor(id), mailCache, {
  onAuthFailure: (id) => accounts.forgetGoogleToken(id),
});

const demoAccount = () => ({ ...DEMO_ACCOUNT, brandId: kits.list().find((k) => !k.broken)?.id || "" });

const sorter = createSorter(app.getPath("userData"), DEMO ? null : mailCache);
const ownAddress = (id) => (DEMO ? DEMO_ACCOUNT.email : accounts.list().find((a) => a.id === id)?.email || "");

function withSender(id, page) {
  if (!page?.threads) return page;
  const verifier = verifiers.verifierOf(id);
  return {
    ...page,
    threads: page.threads.map((t) => ({
      ...t,
      messages: t.messages.map((m) => {
        const distinctFrom = new Set((m.from || []).map((p) => String(p?.address || "").toLowerCase()).filter(Boolean)).size;
        const v = senderVerdict(m.auth, verifier);
        return { ...m, sender: distinctFrom > 1 && v === "pass" ? "unknown" : v };
      }),
    })),
  };
}
const sorted = (id, page) => (DEMO ? page : withSender(id, sorter.sortPage(id, ownAddress(id), page)));
const outgoing = createOutgoing({ box, demo: DEMO, demoAccount, draftStore: () => draftStore() });

const storage = createStorage({
  box, cache: mailCache,
  listAccounts: () => (DEMO ? [] : accounts.list()),
  prefsFile: path.join(app.getPath("userData"), "storage.json"),
  isProtected: (acc, folder, uid) => afterSave.has(acc, folder, uid),
  log: (msg) => { try { fs.appendFileSync(path.join(app.getPath("userData"), "mail.log"), `${new Date().toISOString()} storage: ${msg}\n`); } catch {   } },
});
let templates = null;
let pictures = null;

const pictureMemory = () => (pictures ||= createPictureMemory(path.join(app.getPath("userData"), "pictures-shown.json")));

let pictureModeStore = null;
const pictureMode = () => (pictureModeStore ||= createPictureMode(path.join(app.getPath("userData"), "pictures-mode.json")));
let win = null;
let updates = { state: () => null, install: () => false, download: () => false, check: async () => ({ status: "disabled" }), nudge: () => false };
let drafts = null;
const draftStore = () => (drafts ||= createDraftStore(app.getPath("userData")));
const DRAG_TICK_MS = 8;
const DRAG_LIMIT_MS = 60 * 1000;
let drag = null, dragGiveUp = null;
function stopDrag() { clearInterval(drag); clearTimeout(dragGiveUp); drag = null; dragGiveUp = null; }

const APP_PAGE = path.join(here, "..", "renderer", "index.html");
const APP_URL = pathToFileURL(APP_PAGE).href;

function permissionUrl(wc, details, origin = "") {
  if (details?.isMainFrame === false) return "";
  const req = details?.requestingUrl;
  if (typeof req === "string") return req;
  if (details?.isMainFrame === true && origin && origin !== "null" && origin !== "about:blank") return wc?.getURL?.() || "";
  return origin || "";
}

function lockPermissions() {
  const ses = session.defaultSession;
  ses.setPermissionRequestHandler((wc, permission, done, details) => done(allowPermission(permission, permissionUrl(wc, details), APP_URL)));
  ses.setPermissionCheckHandler((wc, permission, origin, details) => allowPermission(permission, permissionUrl(wc, details, origin), APP_URL));
  ses.setDevicePermissionHandler(() => false);
  ses.setDisplayMediaRequestHandler((_request, done) => done({}));

  app.on("web-contents-created", (_e, wc) => {
    wc.setWindowOpenHandler(({ url }) => {
      if (isSafeExternal(url)) shell.openExternal(url);
      return { action: "deny" };
    });
    wc.on("will-attach-webview", (e) => e.preventDefault());
    wc.on("will-redirect", (e) => { if (e.isMainFrame) e.preventDefault(); });
  });
}

function createWindow() {
  win = new BrowserWindow({
    width: 1280, height: 820, minWidth: 960, minHeight: 600,
    title: "Mail", backgroundColor: "#f4f5f7", autoHideMenuBar: true,

    frame: false,
    icon: path.join(here, "..", "..", "build", "icon.png"),

    ...(SMOKE_OUT ? { x: -20000, y: -20000, skipTaskbar: true, focusable: false } : {}),
    webPreferences: {
      preload: path.join(here, "..", "preload", "preload.cjs"),
      contextIsolation: true, nodeIntegration: false, sandbox: true,

      ...(SMOKE_OUT ? { offscreen: true } : {}),
    },
  });
  win.removeMenu();
  win.on("blur", stopDrag);
  win.on("focus", () => updates.nudge?.());
  for (const [event, state] of [["maximize", true], ["unmaximize", false]]) win.on(event, () => win.webContents.send("window:state", state));

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isSafeExternal(url)) shell.openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("will-attach-webview", (e) => e.preventDefault());
  win.webContents.on("will-navigate", (e) => e.preventDefault());

  win.webContents.on("will-frame-navigate", (e) => {

    if (e.isMainFrame || e.url.startsWith(viewer.DOC_PREFIX)) return;
    e.preventDefault();
  });
  win.loadFile(APP_PAGE, SMOKE_PAGE ? { hash: SMOKE_PAGE } : undefined);
  if (SMOKE_OUT) smoke();
}

function smoke() {
  setTimeout(() => app.exit(2), 25000);
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  win.webContents.once("did-finish-load", () => run().catch((e) => { console.error("smoke:", e.message); app.exit(3); }));
  async function run() {
    await wait(1200);
    if (SMOKE_CLICK) {
      await win.webContents.executeJavaScript(`document.querySelector(${JSON.stringify(SMOKE_CLICK)})?.click()`);
      await wait(1800);
    }
    if (SMOKE_SCRIPT) {
      await win.webContents.executeJavaScript(fs.readFileSync(SMOKE_SCRIPT, "utf8"));
      await wait(2500);
    }
    const img = await win.webContents.capturePage();
    fs.writeFileSync(SMOKE_OUT, img.toPNG());
    app.quit();
  }
}

function handle(channel, fn) {
  ipcMain.handle(channel, async (e, ...args) => {
    if (!isAppPage(e.senderFrame, APP_URL)) return { ok: false, error: "Not allowed." };
    try { return { ok: true, value: await fn(...args) }; }
    catch (e) { return { ok: false, error: e?.message || String(e) }; }
  });
}

const str = (v, what) => { if (typeof v !== "string" || !v || v.length > 1000) throw new Error(`Bad ${what}.`); return v; };
const uid = (v) => { const n = Number(v); if (!Number.isInteger(n) || n < 1) throw new Error("Bad message number."); return n; };

const PREFETCH_MAX = 50;
const uids = (v) => { if (!Array.isArray(v) || v.length > 500) throw new Error("Bad message list."); return v.map(uid); };
const knownAccount = (id) => {
  str(id, "account");
  if (DEMO ? id !== DEMO_ACCOUNT.id : !accounts.list().some((a) => a.id === id)) throw new Error("That account no longer exists.");
  return id;
};

const person = (a) => ({ name: a?.name || "", address: (a?.address || "").toLowerCase() });
const people = (field) => (field?.value || []).flatMap((a) => (Array.isArray(a?.group) ? a.group : [a])).filter((a) => a?.address).map(person);

function kitPicturesFor(senderName) {
  const want = String(senderName || "").trim().toLowerCase();
  if (!want) return null;
  const usable = kits.list().filter((k) => !k.broken);
  const kit = usable.find((k) => String(k.senderName || k.name || "").trim().toLowerCase() === want);
  if (!kit) return null;
  const out = {};
  for (const role of Object.keys(kit.images || {})) {
    try { out[role] = kits.imageData(kit, role); } catch { out[role] = null; }
  }
  return out;
}

async function openMessage(id, folder, n, peek) {
  const parsed = await storage.open(knownAccount(id), str(folder, "folder"), uid(n), { peek: Boolean(peek) });
  const key = pictureKey(id, parsed, folder, n);
  const sender = DEMO ? "unknown" : senderOf(id, parsed);
  const warnings = DEMO ? [] : warningsOf(id, parsed);
  const froms = people(parsed.from);

  const senderKey = sender === "pass" && froms.length === 1 ? senderPictureKey(id, froms[0].address) : "";
  const flagged = sender === "fail" || warnings.length > 0;
  const shownBefore = !DEMO && !flagged
    && (pictureMode().get() === "always" || pictureMemory().has(key) || (Boolean(senderKey) && pictureMemory().has(senderKey)));
  const view = viewer.add(parsed, { pictures: shownBefore, key, senderKey, picturesFor: kitPicturesFor, source: { id, folder, uid: uid(n) } });
  const files = (parsed.attachments || [])
    .map((a, index) => ({
      index, filename: a.filename || "attachment", size: a.size || a.content?.length || 0, contentType: a.contentType || "",
      inline: Boolean(a.related && a.contentId),
      risk: riskOf(a, a.content?.subarray?.(0, 16)),
    }))
    .filter((a) => !a.inline);
  return {
    docId: view.id, url: view.url, remoteCount: shownBefore ? 0 : view.remoteCount,
    sender, warnings,
    subject: parsed.subject || "", date: validDate(parsed.date)?.toISOString() || "",
    from: people(parsed.from), to: people(parsed.to), cc: people(parsed.cc),
    attachments: files,
    messageId: parsed.messageId || "",
    references: [].concat(parsed.references || []),
    replyTo: people(parsed.replyTo),
    text: plainText(parsed),
    draft: draftFromParsed(parsed, true, plainText(parsed)),
    ...chatParts(parsed),
    smart: smartParts(parsed, id),
  };
}

function smartParts(parsed, id) {
  try {
    const whole = plainText(parsed);
    const own = splitQuote(whole).fresh || whole;
    const subject = parsed.subject || "";
    const sent = validDate(parsed.date) || new Date();
    const froms = people(parsed.from);
    const sender = froms[0] || {};
    const events = findEvents(own, subject, sent, sender.name || "");
    const ownAddr = ownAddress(id).toLowerCase();
    const mine = Boolean(ownAddr) && froms.length > 0 && froms.every((f) => f.address === ownAddr);
    const headerText = (parsed.headerLines || []).map((h) => h.line).join("\r\n");
    const { kind } = classify({ fromAddress: sender.address || "", fromName: sender.name || "", headerText, subject });
    return {
      code: findCode(own, subject),
      events,
      links: findLinks(whole),
      replies: suggestReplies({ text: own, subject, from: sender, events, mine, kind }),
    };
  } catch {
    return { code: "", events: [], links: [], replies: [] };
  }
}

function chatParts(parsed) {

  const { fresh, quoted } = splitQuote(parsed.text ? plainText(parsed) : "");
  return { fresh, quoted, quotedFrom: quoted ? quotedReply(quoted) : null, designed: isDesigned(String(parsed.html || "")), blank: isBlank({ text: parsed.text, html: parsed.html }) };
}

const SAMPLE_BODY = "Hello Alex,\n\nThis is how a mail looks with this brand kit. A [link](https://example.com) looks like this.\n\nRegards,";

function kitPreview(id, raw) {
  let saved = null;
  if (id) { try { saved = kits.get(id); } catch { saved = null; } }
  const kit = { id: id || "", ...cleanKit({ ...raw, images: saved?.images || {} }) };
  const image = saved ? kits.imageResolver({ ...kit, id }, "preview") : () => null;
  const { html } = renderMail({ kit, body: SAMPLE_BODY, subject: "Sample", image, browserUrl: kit.browserCopy.enabled && kit.browserCopy.publicBase ? `${kit.browserCopy.publicBase}xxxxxxxxxxxx/` : "" });
  return viewer.add({ html }, { preview: true }).url;
}

async function pickFile(filters) {
  const { canceled, filePaths } = await dialog.showOpenDialog(win, { properties: ["openFile"], filters });
  return canceled ? null : filePaths[0];
}

async function pickFolder(title) {
  const { canceled, filePaths } = await dialog.showOpenDialog(win, { title, properties: ["openDirectory", "createDirectory"] });
  return canceled ? null : filePaths[0];
}

function authOf(id, parsed) {
  const headerText = (parsed.headerLines || []).map((h) => h.line).join("\r\n");
  const verifier = verifiers.verifierOf(id);
  const froms = people(parsed.from);
  if (!froms.length) return { verdict: "unknown", reasons: [] };
  let allPass = true;
  let anyFail = false;
  const reasons = new Set();
  for (const f of froms) {
    const auth = readAuth(headerText, f.address);
    const v = senderVerdict(auth, verifier);
    if (v === "fail") {
      anyFail = true;
      for (const r of auth?.reasons || []) reasons.add(r);
    }
    if (v !== "pass") allPass = false;
  }
  const distinct = new Set(froms.map((f) => f.address)).size;
  if (anyFail) return { verdict: "fail", reasons: [...reasons] };
  if (distinct > 1) return { verdict: "unknown", reasons: [] };
  return { verdict: allPass ? "pass" : "unknown", reasons: [] };
}

function senderOf(id, parsed) {
  return authOf(id, parsed).verdict;
}

function phishingOf(id, parsed) {
  try {
    const froms = people(parsed.from);
    const entries = froms.length ? froms : [{ name: "", address: "" }];
    const sender = senderOf(id, parsed);
    const knownDomains = sorter.domainsWrittenTo(id, ownAddress(id));
    const replyTo = people(parsed.replyTo)[0]?.address || "";
    const out = new Set();
    for (const from of entries) {
      for (const reason of checkPhishing({
        fromName: from.name || "", fromAddress: from.address || "", replyTo,
        html: parsed.html || "", sender, knownDomains,
      })) out.add(reason);
    }
    return [...out];
  } catch {
    return [];
  }
}

function warningsOf(id, parsed) {
  const { reasons } = authOf(id, parsed);
  const distinctFrom = new Set(people(parsed.from).map((f) => f.address)).size;
  const out = new Set(reasons);
  if (distinctFrom > 1) out.add("This mail lists more than one sender address.");
  for (const w of phishingOf(id, parsed)) out.add(w);
  return [...out];
}

async function confirmRiskySave(message) {
  const { response } = await dialog.showMessageBox(win, {
    type: "warning", title: "Check this file", message, buttons: ["Don't save", "Save anyway"], defaultId: 0, cancelId: 0, noLink: true,
  });
  return response === 1;
}

async function saveAttachment(docId, index) {
  const a = viewer.attachment(str(docId, "message"), Number(index));

  const parsed = await storage.open(knownAccount(a.source.id), a.source.folder, a.source.uid, { peek: true });
  const content = parsed.attachments?.[a.index]?.content;
  if (!content) throw new Error("That attachment could not be read again. Open the message and try once more.");
  const head = content.subarray(0, 16);
  const sender = senderOf(a.source.id, parsed);
  const risk = riskOf(a, head);
  const alert = saveAlert(risk, sender);
  if (alert && !(await confirmRiskySave(alert))) return null;
  const { canceled, filePath } = await dialog.showSaveDialog(win, { defaultPath: path.join(app.getPath("downloads"), safeFileName(a.filename)) });
  if (canceled || !filePath) return null;

  const chosen = riskOf({ filename: path.basename(filePath) }, head);
  const alertAgain = chosen.group !== risk.group || (chosen.trick && !risk.trick) ? saveAlert(chosen, sender) : null;
  if (alertAgain && !(await confirmRiskySave(alertAgain))) return null;

  const part = `${filePath}.${crypto.randomBytes(6).toString("hex")}.part`;
  try {
    await fs.promises.writeFile(part, content, { flag: "wx" });
  } catch (e) {
    await fs.promises.rm(part, { force: true }).catch(() => {});
    if (e?.code === "ENOSPC") throw new Error("Could not save this file because there is not enough disk space.");
    if (e?.code === "EACCES" || e?.code === "EROFS") throw new Error("Could not save this file because that folder is not writable.");
    if (e?.code === "ENOENT" || e?.code === "ENOTDIR") throw new Error("Could not save this file because that folder is no longer available.");
    if (e?.code === "ENAMETOOLONG" || e?.code === "EISDIR") throw new Error("Could not save this file under that name.");

    if (process.platform === "win32" && (e?.code === "UNKNOWN" || /virus|malware|threat/i.test(String(e?.message || "")))) {
      throw new Error("Windows Security stopped this file from being saved.");
    }
    throw e;
  }
  try {
    try { await markFromInternet(part); } catch {   }
    const scan = await scanFile(part);
    if (scan === "threat" || !fs.existsSync(part)) {
      await fs.promises.rm(part, { force: true }).catch(() => {});
      throw new Error("Windows Security found a threat in this file, so it was deleted.");
    }
    const isRisky = chosen.group !== "safe" || Boolean(chosen.trick) || risk.group !== "safe" || Boolean(risk.trick);
    if (scan === "not-scanned" && isRisky) {
      const shown = safeFileName(path.basename(filePath));
      const keep = await confirmRiskySave(
        `Windows Security could not scan "${shown}". Because this is a risky file type, only keep it if you were expecting it.\n\nKeep the unscanned file anyway?`,
      );
      if (!keep) {
        await fs.promises.rm(part, { force: true }).catch(() => {});
        return null;
      }
    }
    await fs.promises.rename(part, filePath);
    return { path: filePath, scan };
  } catch (e) {
    await fs.promises.rm(part, { force: true }).catch(() => {});
    throw e;
  }
}

function registerHandlers() {
  registerWindowHandlers();
  registerAccountHandlers();
  registerSignInHandlers();
  registerMailListHandlers();
  registerMailHandlers();
  registerSettingsHandlers();
  registerComposeHandlers();
}

function registerWindowHandlers() {
  handle("app:info", () => ({ demo: DEMO, version: app.getVersion() }));

  handle("update:state", () => updates.state());
  handle("update:install", () => updates.install());
  handle("update:download", () => updates.download());
  handle("update:check", () => (updates.check ? updates.check() : { status: "disabled" }));

  handle("window:close", () => win?.close());
  handle("window:minimize", () => win?.minimize());
  handle("window:maximize", () => { if (!win) return; if (win.isMaximized()) win.unmaximize(); else win.maximize(); });
  handle("window:isMaximized", () => Boolean(win?.isMaximized()));

  handle("window:dragStart", () => {
    if (!win) return false;
    stopDrag();
    const start = screen.getCursorScreenPoint();
    if (win.isMaximized()) {
      const [w] = win.getSize();
      win.unmaximize();
      const [nw] = win.getSize();
      win.setPosition(Math.round(start.x - nw * ((start.x - win.getPosition()[0]) / w || 0.5)), start.y - 10);
    }
    const [x, y] = win.getPosition();
    const offset = { x: start.x - x, y: start.y - y };
    drag = setInterval(() => {
      if (!win || win.isDestroyed()) return stopDrag();
      const p = screen.getCursorScreenPoint();
      win.setPosition(p.x - offset.x, p.y - offset.y);
    }, DRAG_TICK_MS);
    dragGiveUp = setTimeout(stopDrag, DRAG_LIMIT_MS);
    return true;
  });
  handle("window:dragEnd", () => { stopDrag(); return true; });
}

function registerAccountHandlers() {
  handle("accounts:presets", () => accounts.PRESETS);

  handle("accounts:discover", async (email) => discover(String(email ?? ""), await realNetwork()));
  handle("accounts:list", () => (DEMO ? [demoAccount()] : accounts.list()));
  handle("accounts:save", async (draft) => {
    const before = accounts.list().find((a) => a.id === draft?.id);
    const saved = accounts.save(draft);
    if (!before) return saved;
    const otherMailbox = before.imap.host !== saved.imap.host || before.user !== saved.user;

    if (otherMailbox || before.imap.port !== saved.imap.port || draft?.password) await box.close(saved.id);
    if (otherMailbox) {
      try { savedMail.clearAccount(saved.id); searchIndex.removeAccount(saved.id); verifiers.forget(saved.id); } catch {   }
      storage.forgetAccount(saved.id);
    }
    return saved;
  });
  handle("accounts:remove", async (id) => {
    removedAccounts.add(String(id));
    const removed = accounts.remove(String(id));
    await box.close(String(id));
    try { mailCache.clearAccount(String(id)); } catch {   }
    storage.forgetAccount(String(id));
    return removed;
  });

  handle("accounts:test", async (draft) => {
    const clean = cleanAccount(draft);
    let password = String(draft?.password ?? "");
    if (!password && draft?.id) {

      const saved = accounts.list().find((a) => a.id === String(draft.id));
      if (!canReusePassword(saved, clean)) throw new Error("The server changed, so type the password again to test it.");
      if (saved.auth === "google") return testAccount({ ...clean, accessToken: (await accounts.connectionFor(saved.id)).accessToken });
      password = accounts.passwordFor(saved.id);
    }
    if (!password) throw new Error("Enter the password to test the connection.");
    return testAccount({ ...clean, password });
  });
}

function registerSignInHandlers() {

  handle("accounts:needSignIn", () => (DEMO ? [] : accounts.list().filter((a) => accounts.accountsNeedingSignIn().includes(a.id)).map((a) => ({ id: a.id, email: a.email, name: a.name }))));
  handle("accounts:signIn", async (draft) => {
    const email = String(draft?.email ?? "").trim().toLowerCase();
    const password = String(draft?.password ?? "");
    if (!password) throw new Error("Enter the password.");
    const found = await discover(email, await realNetwork());
    if (!found.found) return { ok: false, notFound: true, error: `No mail settings were found for ${email.split("@")[1]}.` };
    const clean = cleanAccount({
      name: String(draft?.name ?? "").trim() || email.split("@")[0], email, user: found.user,
      preset: found.preset, imap: found.imap, smtp: found.smtp, brandId: draft?.brandId,
    });
    const test = await testAccount({ ...clean, password });
    if (!test.imap.ok || !test.smtp.ok) return { ok: false, found, error: (test.imap.ok ? test.smtp : test.imap).error };
    return { ok: true, account: accounts.save({ ...clean, password }) };
  });

  let googleAuth = null;
  handle("accounts:cancelGoogleSignIn", () => { googleAuth?.abort(); googleAuth = null; return true; });
  handle("accounts:googleSignIn", async (draft) => {
    googleAuth?.abort();
    const ctrl = new AbortController();
    googleAuth = ctrl;
    try {
      const typed = String(draft?.email ?? "").trim().toLowerCase();
      const expectedEmail = String(draft?.expectedEmail ?? "").trim().toLowerCase();
      const r = await signInWithGoogle({ ...accounts.googleClient(), loginHint: expectedEmail || typed, openBrowser: (url) => shell.openExternal(url), fetchJson: postForm, signal: ctrl.signal });
      const email = r.email || typed;
      win?.focus();
      if (expectedEmail && email !== expectedEmail) {
        return { ok: false, error: `You signed in as ${email || "another account"}, not ${expectedEmail}. Choose ${expectedEmail} in your browser to reconnect.` };
      }
      const clean = cleanAccount({
        name: r.name || String(draft?.name ?? "").trim() || email.split("@")[0], email, user: email,
        preset: "gmail", imap: accounts.PRESETS.gmail.imap, smtp: accounts.PRESETS.gmail.smtp, brandId: draft?.brandId,
      });
      const test = await testAccount({ ...clean, accessToken: r.accessToken });
      if (!test.imap.ok || !test.smtp.ok) return { ok: false, error: (test.imap.ok ? test.smtp : test.imap).error };

      const known = accounts.list().find((a) => a.email === clean.email);
      const saved = accounts.save({
        ...clean,
        ...(known ? { id: known.id, name: known.name || clean.name, brandId: known.brandId } : {}),
        password: r.refreshToken,
        auth: "google",
      });
      accounts.rememberGoogleToken(saved.id, r.accessToken, r.expiresIn);
      if (known) await box.close(saved.id).catch(() => {});
      return { ok: true, account: saved };
    } finally {
      if (googleAuth === ctrl) googleAuth = null;
    }
  });
}

function registerMailListHandlers() {
  handle("mail:folders", (id) => box.folders(knownAccount(id)));

  handle("mail:cachedFolders", (id) => box.cachedFolders(knownAccount(id)));
  const queryOf = (opts) => (typeof opts.query === "string" ? opts.query.trim().slice(0, 200) : "");
  handle("mail:cachedList", async (id, folder, opts = {}) => {
    const query = queryOf(opts);
    if (query && !DEMO) return sorted(id, await searchFolder(knownAccount(id), str(folder, "folder"), query, { online: false }));
    return sorted(id, box.cachedMessages(knownAccount(id), str(folder, "folder"), { before: opts.before ? uid(opts.before) : 0, query }));
  });
  handle("mail:list", async (id, folder, opts = {}) => {
    const query = queryOf(opts);
    if (query && !DEMO) return sorted(id, await searchFolder(knownAccount(id), str(folder, "folder"), query, { online: true }));
    return sorted(id, await box.messages(knownAccount(id), str(folder, "folder"), { before: opts.before ? uid(opts.before) : 0, query }));
  });

  handle("mail:addToCalendar", (event, details) => {
    const e = event && typeof event === "object" ? event : {};
    if (Number.isNaN(Date.parse(e.start)) || Number.isNaN(Date.parse(e.end))) throw new Error("That date could not be read.");
    shell.openExternal(calendarUrl({ title: String(e.title || "").slice(0, 200), start: e.start, end: e.end, allDay: Boolean(e.allDay) }, String(details || "").slice(0, 500)));
    return true;
  });

  handle("mail:openMeeting", (url) => {
    const u = str(url, "address");
    const target = findLinks(u)[0]?.url || "";
    if (!target || !isSafeExternal(u) || !isSafeExternal(target)) throw new Error("That is not a meeting address.");
    shell.openExternal(target);
    return true;
  });

  handle("mail:sortAs", (id, address, kind) => { sorter.choose(knownAccount(id), str(address, "address").slice(0, 320), String(kind)); return true; });
}

function registerMailHandlers() {
  handle("mail:open", (id, folder, n, peek) => openMessage(id, folder, n, peek));

  handle("mail:code", async (id, folder, n) => {
    const parsed = await storage.open(knownAccount(id), str(folder, "folder"), uid(n), { peek: true });
    const whole = plainText(parsed);
    return findCode(splitQuote(whole).fresh || whole, parsed.subject || "");
  });

  handle("mail:showPictures", (docId) => {
    const { url, key, senderKey } = viewer.allowRemote(str(docId, "message"));

    if (!DEMO) { pictureMemory().add(key); if (senderKey) pictureMemory().add(senderKey); }
    return url;
  });
  handle("pictures:mode", () => pictureMode().get());
  handle("pictures:setMode", (mode) => pictureMode().set(String(mode)));
  handle("mail:saveAttachment", (docId, index) => saveAttachment(docId, index));

  handle("mail:prefetch", (id, folder, list) => {
    const want = uids(list);
    if (want.length > PREFETCH_MAX) throw new Error("Too many messages to save ahead.");
    return box.prefetch(knownAccount(id), str(folder, "folder"), want);
  });
  handle("mail:seen", (id, folder, list, seen) => {
    const want = uids(list);
    if (!seen) storage.dropFromMemory(id, String(folder), want);
    return box.setSeen(knownAccount(id), str(folder, "folder"), want, Boolean(seen));
  });
  handle("mail:move", (id, folder, list, target) => {
    const want = uids(list);
    storage.dropFromMemory(id, String(folder), want);
    if (!["archive", "trash", "inbox", "junk"].includes(target)) throw new Error("Unknown destination.");
    return box.move(knownAccount(id), str(folder, "folder"), want, target);
  });

  handle("mail:markSpam", async (id, folder, list, address, spam) => {
    const want = uids(list);
    const acc = knownAccount(id);
    const who = str(address, "address").slice(0, 320);

    const forged = spam && !DEMO && await failedSenderCheck(acc, str(folder, "folder"), want);
    storage.dropFromMemory(id, String(folder), want);
    const moved = await box.move(acc, str(folder, "folder"), want, spam ? "junk" : "inbox");
    if (!DEMO && !forged) spamMemory.mark(acc, who, spam ? "spam" : "ok");
    return moved;
  });

  handle("mail:warm", (id, folder, list) => { storage.warm(knownAccount(id), str(folder, "folder"), uids(list)).catch(() => {}); return true; });
}

function registerSettingsHandlers() {

  handle("storage:status", () => storage.status());
  handle("storage:setBudget", (mb) => storage.setBudget(Number(mb)));
  handle("storage:setBackground", (on) => storage.setBackground(Boolean(on)));
  handle("storage:clear", () => {
    const st = storage.clear();
    searchIndex.clear();
    try {
      if (typeof pictureCache.clear === "function") pictureCache.clear();
      else fs.rmSync(pictureDir, { recursive: true, force: true });
    } catch {   }
    return st;
  });
  handle("mail:state", (id, folder) => box.state(knownAccount(id), str(folder, "folder")));

  handle("kits:list", () => kits.list());
  handle("kits:save", (id, raw) => kits.save(id ? str(id, "kit") : "", raw || {}));
  handle("kits:preview", (id, raw) => kitPreview(id ? str(id, "kit") : "", raw || {}));
  handle("kits:pickImage", async (id, role) => {
    const file = await pickFile([{ name: "Pictures", extensions: ["png", "jpg", "jpeg", "gif", "webp"] }]);
    return file ? kits.setImage(str(id, "kit"), String(role), file) : null;
  });
  handle("kits:removeImage", (id, role) => kits.removeImage(str(id, "kit"), String(role)));
  handle("kits:remove", (id) => kits.remove(str(id, "kit")));
  handle("kits:import", async () => { const dir = await pickFolder("Pick the brand kit folder (it has brand.json in it)"); return dir ? kits.importFolder(dir) : null; });
  handle("kits:export", async (id) => { const dir = await pickFolder("Pick where to save a copy of the kit"); return dir ? kits.exportFolder(str(id, "kit"), dir) : null; });
  handle("kits:testUpload", async (id, raw) => {
    const kitId = str(id, "kit");
    let saved = null;
    try { saved = kits.get(kitId); } catch { saved = null; }
    const kit = raw && typeof raw === "object" ? { id: kitId, ...cleanKit(raw) } : saved;
    if (!kit) throw new Error("That brand kit could not be read.");
    if (!browserCopyReady({ ...kit, browserCopy: { ...kit.browserCopy, enabled: true } })) {
      throw new Error("Fill in the public address, Cloudflare account id, bucket, and R2 access key id first.");
    }
    const typedSecret = typeof raw?.secret === "string" ? raw.secret.trim() : "";
    let secret = typedSecret;
    if (!secret) {
      if (saved && (saved.browserCopy.accountId !== kit.browserCopy.accountId || saved.browserCopy.bucket !== kit.browserCopy.bucket || saved.browserCopy.accessKeyId !== kit.browserCopy.accessKeyId)) {
        throw new Error("The R2 bucket or account settings changed. Enter the R2 secret access key to test them.");
      }
      secret = kits.secretFor(kitId);
    }
    await testUpload(kit, secret);
    return true;
  });

  handle("templates:list", () => templates.list());
  handle("templates:save", (t) => templates.save(t || {}));
  handle("templates:remove", (id) => templates.remove(str(id, "template")));
}

function registerComposeHandlers() {

  handle("compose:preview", (id, draft) => {
    const r = outgoing.preview(knownAccount(id), draft || {});
    return { url: viewer.add({ html: r.html }, { preview: true }).url, kitName: r.kitName, browserCopy: r.browserCopy, copyId: r.copyId, browserUrl: r.browserUrl, leftovers: r.leftovers };
  });
  handle("compose:problems", (draft) => outgoing.problems(draft || {}));

  handle("draft:keep", (draft) => draftStore().keep(draft && typeof draft === "object" ? draft : null));
  ipcMain.on("draft:readSync", (e, legacy) => {
    if (!isAppPage(e.senderFrame, APP_URL)) { e.returnValue = null; return; }
    try { e.returnValue = draftStore().read(legacy && typeof legacy === "object" ? legacy : null); }
    catch { e.returnValue = null; }
  });
  handle("drafts:save", (id, draft) => outgoing.saveDraft(knownAccount(id), draft || {}));
  handle("drafts:remove", (id, draftId) => outgoing.removeDraft(knownAccount(id), str(draftId, "draft")));
  handle("compose:send", async (id, draft, opts = {}) => {
    try { return await outgoing.send(knownAccount(id), draft || {}, { test: Boolean(opts.test), skipCopy: Boolean(opts.skipCopy) }); }
    catch (e) { if (e.code === "COPY_FAILED") throw new Error(`COPY_FAILED:${e.message}`); throw e; }
  });
  handle("compose:pickFiles", async () => {
    const { canceled, filePaths } = await dialog.showOpenDialog(win, { properties: ["openFile", "multiSelections"] });
    if (canceled) return [];
    const out = [];
    for (const f of filePaths) {
      let stat;
      try { stat = fs.statSync(f); }
      catch { throw new Error(`Could not read "${path.basename(f)}". Check that the file is available on this computer.`); }
      rememberPicked(f);
      out.push({ path: f, name: path.basename(f), size: stat.size });
    }
    return out;
  });

  handle("mail:people", (id) => (box.knownPeople ? box.knownPeople(knownAccount(id)) : []));
  handle("mail:history", (id, address) => {
    const who = str(address, "address").trim().toLowerCase();
    if (!/^[^\s@<>"]{1,200}@[^\s@<>"]{1,200}$/.test(who)) throw new Error("Bad address.");
    return box.historyWith(knownAccount(id), who);
  });
  handle("mail:sentReplies", (id, ids) => {
    if (!Array.isArray(ids)) throw new Error("Bad message ids.");
    return box.sentReplies(knownAccount(id), ids.filter((x) => typeof x === "string" && /^<[^<>\s]{1,300}>$/.test(x)));
  });
}

app.on("second-instance", () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
app.on("window-all-closed", () => app.quit());
app.on("before-quit", () => { storage.stop(); box.closeAll(); searchIndex.saveNow(); verifiers.saveNow(); });

function startupLog() {
  const dir = app.getPath("userData");
  const lines = [`${new Date().toISOString()} start pid=${process.pid} argv=${JSON.stringify(process.argv.slice(1))}`, `  data folder: ${dir}`];
  try { lines.push(`  accounts.json: ${fs.readFileSync(path.join(dir, "accounts.json"), "utf8").length} chars, list() gives ${accounts.list().length}`); }
  catch (e) { lines.push(`  accounts.json: ${e.code || e.message}`); }
  try { lines.push(`  brands: ${fs.readdirSync(path.join(dir, "brands")).join(", ") || "(empty)"}, list() gives ${kits.list().length}`); }
  catch (e) { lines.push(`  brands: ${e.code || e.message}`); }
  try { fs.appendFileSync(path.join(dir, "mail.log"), lines.join("\n") + "\n"); } catch {   }
}

function removeOldSavedMail() {
  for (const a of accounts.list()) {
    if (!/^[a-z0-9-]{1,40}$/.test(a.id)) continue;
    try { fs.rmSync(path.join(app.getPath("userData"), "cache", a.id), { recursive: true, force: true }); } catch {   }
  }
}

app.whenReady().then(async () => {

  nativeTheme.themeSource = "light";
  startupLog();
  if (!DEMO) removeOldSavedMail();
  if (!DEMO) accounts.keepGoogleClient();
  templates = createTemplates(app.getPath("userData"));
  lockPermissions(); viewer.serve(); registerHandlers();

  accounts.onSignInNeeded(() => { if (win && !win.isDestroyed()) win.webContents.send("account:signin-needed"); });
  const how = {
    enabled: app.isPackaged && (!DEMO || TEST_APP) && !SMOKE_OUT,
    send: (state) => { if (win && !win.isDestroyed()) win.webContents.send("update:ready", state); },
    log: (msg) => { try { fs.appendFileSync(path.join(app.getPath("userData"), "mail.log"), `${new Date().toISOString()} ${msg}\n`); } catch {   } },
  };

  const own = new URL("./private-updates.mjs", import.meta.url);
  if (!fs.existsSync(own)) {
    let probe = null;
    try {
      const pub = JSON.parse(fs.readFileSync(new URL("../../package.json", import.meta.url), "utf8")).build?.publish?.[0];
      if (pub?.provider === "github" && pub.owner && pub.repo) probe = createGithubEtagProbe({ owner: pub.owner, repo: pub.repo, prerelease: false });
    } catch {   }
    updates = startUpdates({ ...how, probe });
  } else {
    try {
      const { setupPrivateUpdates } = await import(own.href);
      updates = setupPrivateUpdates({ ...how, app, handle, safeStorage, startUpdates, loadUpdater: () => createRequire(import.meta.url)("electron-updater").autoUpdater });
    } catch (e) { how.log(`private updates failed: ${e.message}`); }
  }
  powerMonitor.on("resume", () => {
    try { Promise.resolve(box.closeAll?.()).catch(() => {}); } catch {   }
    updates.nudge?.();
  });
  createWindow();
  setTimeout(fillSearchIndex, 4000);
  if (!DEMO && !SMOKE_OUT) storage.start();
});
