import { h, initials, badgeTone } from "./dom.js";
import { mountWindowTab } from "./window-tab.js";
import "./window-drag.js";
import { icon, folderIcon } from "./icons.js";
import { startSlidingHighlights } from "./motion.js";
import { mailPage, leaveMail } from "./inbox.js";
import { composePage } from "./compose.js";
import { kitPage } from "./brand.js";
import { templatePage } from "./template-editor.js";
import { welcomePage, settingsPage, accountPage } from "./settings.js";

const api = window.mail;
const main = document.getElementById("main");
const side = document.getElementById("folders");

const ctx = { presets: {}, accounts: [], kits: [], templates: [], folders: {}, refresh, refreshTemplates, rerender: route };

async function refresh() {
  [ctx.accounts, ctx.kits] = await Promise.all([api.listAccounts(), api.kits()]);
  await loadFolders();
}

async function refreshTemplates() {
  ctx.templates = await api.templates();
}

async function loadSavedFolders() {
  const entries = await Promise.all(ctx.accounts.map(async (a) => [a.id, await api.cachedFolders(a.id).catch(() => null)]));
  ctx.folders = Object.fromEntries(entries.filter(([, f]) => Array.isArray(f)));
  drawSide();
  return entries.every(([, f]) => Array.isArray(f));
}

let folderSeq = 0;
async function loadFolders() {
  const mine = ++folderSeq;
  const accounts = [...ctx.accounts];
  const entries = await Promise.all(accounts.map(async (a) => {
    try { return [a.id, await api.folders(a.id)]; } catch (e) { return [a.id, { error: e.message }]; }
  }));
  if (mine !== folderSeq) return;
  ctx.folders = Object.fromEntries(entries);
  drawSide();
}

const lastCounts = new Map();
const HIDE_COUNT = ["\\Sent", "\\Drafts", "\\Trash", "\\Junk", "\\Archive"];

function drawSide() {
  const [page, acc, enc] = location.hash.replace(/^#/, "").split("/");

  const current = page === "mail" ? `${acc}/${enc}` : (!page || page === "inbox") && currentAccount() ? `${currentAccount().id}/INBOX` : "";
  document.getElementById("settingsLink").classList.toggle("on", ["settings", "account", "kit", "template"].includes(page));
  document.getElementById("writeLink").hidden = !ctx.accounts.length;
  document.getElementById("writeLink").classList.toggle("on", page === "compose");
  drawAccountSwitch();

  side.replaceChildren(...[currentAccount()].filter(Boolean).map((a) => {
    const f = ctx.folders[a.id];
    const items = Array.isArray(f)
      ? f.map((x) => {
          const key = `${a.id}/${encodeURIComponent(x.path)}`;
          const showCount = x.unseen && !HIDE_COUNT.includes(x.special);
          const grew = showCount && x.unseen > (lastCounts.get(key) ?? x.unseen);
          lastCounts.set(key, x.unseen || 0);
          return h("a", { href: `#mail/${key}`, class: key === current ? "on" : null, "aria-current": key === current ? "page" : null },
            folderIcon(x.special), h("span", { class: "label" }, x.name), showCount ? h("span", { class: grew ? "count pop" : "count", "aria-label": `${x.unseen} unread` }, String(x.unseen)) : null);
        })
      : [h("div", { class: "side-problem" }, f?.error || "Loading...", f?.error ? h("button", { class: "quiet", onclick: loadFolders }, "Try again") : null)];
    return h("div", { class: "side-account" }, ...items);
  }));
}

const LAST_ACCOUNT_KEY = "mail.lastAccount";
const switchButton = document.getElementById("appName");

function currentAccount() {
  const [page, acc] = location.hash.replace(/^#/, "").split("/");
  let last = "";
  try { last = localStorage.getItem(LAST_ACCOUNT_KEY) || ""; } catch {   }
  const id = page === "mail" ? acc : last;
  return ctx.accounts.find((a) => a.id === id) || ctx.accounts[0] || null;
}
ctx.currentAccount = currentAccount;

function rememberAccount(id) {
  try { localStorage.setItem(LAST_ACCOUNT_KEY, id); } catch {   }
}

const accountBadge = (a) => h("span", { class: `badge account-badge tone${badgeTone(a.email)}`, "aria-hidden": "true" }, initials(a.name || a.email));

function drawAccountSwitch() {
  const a = currentAccount();
  switchButton.hidden = !a;
  if (!a) return;
  const unread = ctx.accounts.filter((x) => x.id !== a.id).some((x) => inboxUnread(x) > 0);
  switchButton.replaceChildren(accountBadge(a), h("span", { class: "label" }, a.name || a.email),
    unread ? h("span", { class: "other-unread", title: "Another account has unread mail" }) : "");
  switchButton.setAttribute("aria-label", `${a.name} (${a.email}). Switch account`);
}

function inboxUnread(a) {
  const f = ctx.folders[a.id];
  return Array.isArray(f) ? f.find((x) => x.special === "\\Inbox" || x.path === "INBOX")?.unseen || 0 : 0;
}

let accountMenu = null;
function closeAccountMenu() {
  accountMenu?.remove();
  accountMenu = null;
  switchButton.setAttribute("aria-expanded", "false");
}

function openAccountMenu() {
  if (accountMenu) { closeAccountMenu(); return; }
  const current = currentAccount();
  const pick = (a) => {
    closeAccountMenu();
    rememberAccount(a.id);
    location.hash = `#mail/${a.id}/INBOX`;
  };
  const go = (hash) => { closeAccountMenu(); location.hash = hash; };
  accountMenu = h("div", { class: "menu account-menu", role: "menu", "aria-label": "Accounts" },
    ...ctx.accounts.map((a) => {
      const n = inboxUnread(a);
      return h("button", { role: "menuitemradio", "aria-checked": a.id === current?.id ? "true" : "false", class: a.id === current?.id ? "on" : null, onclick: () => pick(a) },
        accountBadge(a),
        h("span", { class: "who" }, h("span", { class: "name" }, a.name || a.email), h("span", { class: "addr" }, a.email)),
        n ? h("span", { class: "count", "aria-label": `${n} unread` }, String(n)) : null);
    }));

  document.body.append(accountMenu);
  const r = switchButton.getBoundingClientRect();
  const m = accountMenu.getBoundingClientRect();
  const pad = 8;
  const left = Math.max(pad, Math.min(r.left, window.innerWidth - m.width - pad));
  const top = Math.max(pad, Math.min(r.bottom + 6, window.innerHeight - m.height - pad));
  accountMenu.style.left = `${left}px`;
  accountMenu.style.top = `${top}px`;
  switchButton.setAttribute("aria-expanded", "true");
  accountMenu.querySelector("button")?.focus();
}

switchButton.addEventListener("click", (e) => { e.stopPropagation(); openAccountMenu(); });
document.addEventListener("click", (e) => { if (accountMenu && !accountMenu.contains(e.target)) closeAccountMenu(); });
for (const ev of ["hashchange", "resize", "blur", "contextmenu"]) {
  window.addEventListener(ev, () => { if (accountMenu) closeAccountMenu(); });
}
document.addEventListener("keydown", (e) => {
  if (!accountMenu) return;
  e.stopPropagation();
  if (e.key === "Escape") { closeAccountMenu(); switchButton.focus(); return; }
  if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
  e.preventDefault();
  const items = [...accountMenu.querySelectorAll("button")];
  const at = items.indexOf(document.activeElement);
  items[(at + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length].focus();
});

function mailRoute(accountId, enc) {
  const account = ctx.accounts.find((a) => a.id === accountId) || currentAccount();
  rememberAccount(account.id);
  const list = ctx.folders[account.id];
  const path = enc ? decodeURIComponent(enc) : "INBOX";
  const folder = (Array.isArray(list) && list.find((f) => f.path === path)) || { path, name: path === "INBOX" ? "Inbox" : path, special: path === "INBOX" ? "\\Inbox" : "" };
  return mailPage({
    account,
    folder,
    onChange: loadFolders,
    onAuthAction: () => {
      if (account.auth === "google") {
        dismissedSignIn.delete(account.id);
        checkSignIn({ force: true, fallbackAccount: account });
      } else {
        location.hash = `#account/${account.id}`;
      }
    },
  });
}

const FLUSH = new Set(["mail", "compose", "kit", "inbox", ""]);

function route() {
  const fromSide = Boolean(document.activeElement?.closest?.(".side"));
  const [page, a, b] = location.hash.replace(/^#/, "").split("/");
  leaveMail();
  let content;
  if (page === "settings") content = settingsPage(ctx);
  else if (page === "account") content = accountPage(ctx, a || "new");
  else if (page === "kit") content = kitPage(ctx, a || "new");
  else if (page === "template") content = templatePage(ctx, a || "new");
  else if (!ctx.accounts.length) content = accountPage(ctx, "new");
  else if (page === "compose") content = composePage(ctx);
  else content = mailRoute(page === "mail" ? a : currentAccount().id, page === "mail" ? b : "");

  main.classList.toggle("flush", (FLUSH.has(page) && Boolean(ctx.accounts.length || page === "kit")) || content.classList.contains("sign-in-page"));

  document.body.classList.toggle("joined", content.classList.contains("mailview"));

  document.body.classList.toggle("signing-in", content.classList.contains("sign-in-page"));
  main.replaceChildren(content);
  main.scrollTop = 0;
  drawSide();
  if (fromSide) main.focus({ preventScroll: true });
}

window.addEventListener("hashchange", route);

document.getElementById("writeLink").prepend(icon("plus"));
document.getElementById("settingsLink").prepend(icon("settings"));
startSlidingHighlights();
window.mailWindowTab = mountWindowTab({
  minimize: () => api.minimizeWindow(),
  maximize: () => api.maximizeWindow(),
  close: () => api.closeWindow(),
  onState: (cb) => api.onWindowState(cb),
  isMaximized: () => api.isWindowMaximized(),
});
const UPDATE_MB = 1024 * 1024;
const formatUpdateBytes = (b) => (b >= UPDATE_MB ? `${(b / UPDATE_MB).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);
const formatUpdateSpeed = (bps) => (bps >= UPDATE_MB ? `${(bps / UPDATE_MB).toFixed(1)} MB/s` : `${Math.max(1, Math.round(bps / 1024))} KB/s`);
let hiddenDownloadVersion = "";
let dismissedUpdateKey = "";

function toastStack() {
  let stack = document.querySelector(".toast-stack");
  if (!stack) {
    stack = h("div", { class: "toast-stack" });
    document.body.append(stack);
  }
  return stack;
}

function showUpdateBar(state, { force = false } = {}) {
  const stack = toastStack();
  const findBar = () => stack.querySelector(".update-bar");
  if (!state?.version) {
    hiddenDownloadVersion = "";
    dismissedUpdateKey = "";
    findBar()?.remove();
    return;
  }
  if (state.download && state.downloading) {
    dismissedUpdateKey = "";
    if (force) hiddenDownloadVersion = "";
    if (hiddenDownloadVersion === state.version) return;
    const pct = Math.max(0, Math.min(100, Math.round(Number(state.percent) || 0)));
    const total = Math.max(0, Number(state.total) || 0);
    const transferred = Math.max(0, Number(state.transferred) || 0);
    const speed = Math.max(0, Number(state.bytesPerSecond) || 0);
    const hasSize = total > 0;
    const pctText = hasSize || pct > 0 ? `${pct}%` : "Starting…";
    const metaText = hasSize
      ? `${formatUpdateBytes(Math.min(transferred, total))} / ${formatUpdateBytes(total)}${speed > 0 ? ` · ${formatUpdateSpeed(speed)}` : ""}`
      : "Connecting to download…";
    const key = `downloading|${state.version}`;
    const existing = findBar();
    if (existing && existing.dataset.state === key) {
      existing.querySelector(".update-pct").textContent = pctText;
      existing.querySelector(".update-meta").textContent = metaText;
      const meter = existing.querySelector(".update-meter");
      const fill = existing.querySelector(".update-fill");
      meter.setAttribute("aria-valuenow", String(pct));
      fill.classList.toggle("indeterminate", !hasSize && pct === 0);
      fill.style.width = hasSize || pct > 0 ? `${pct}%` : "";
      return;
    }
    existing?.remove();
    const fill = h("span", { class: !hasSize && pct === 0 ? "update-fill indeterminate" : "update-fill" });
    if (hasSize || pct > 0) fill.style.width = `${pct}%`;
    const bar = h("div", { class: "toast update-bar downloading", role: "status", "data-state": key },
      h("div", { class: "update-info" },
        h("div", { class: "update-head" },
          h("span", {}, `Downloading Mail ${state.version}`),
          h("span", { class: "update-pct" }, pctText)),
        h("div", { class: "update-meter", role: "progressbar", "aria-valuemin": "0", "aria-valuemax": "100", "aria-valuenow": String(pct), "aria-label": `Downloading Mail ${state.version}` }, fill),
        h("div", { class: "update-meta" }, metaText)),
      h("div", { class: "toast-actions" },
        h("button", { type: "button", class: "quiet", onclick: () => { hiddenDownloadVersion = state.version; bar.remove(); } }, "Hide")));
    stack.prepend(bar);
    return;
  }
  hiddenDownloadVersion = "";
  const shown = findBar();
  const key = `${state.version}|${Boolean(state.download)}|${state.error || ""}`;
  if (force && dismissedUpdateKey === key) dismissedUpdateKey = "";
  if (!force && dismissedUpdateKey === key) return;
  if (dismissedUpdateKey && dismissedUpdateKey !== key) dismissedUpdateKey = "";
  if (shown && shown.dataset.state === key) return;
  shown?.remove();
  const label = state.download
    ? (state.error ? `Could not download version ${state.version}.` : `Version ${state.version} is available.`)
    : `Mail ${state.version} is ready. Restart to update.`;
  const bar = h("div", { class: "toast update-bar", role: "status", "data-state": key },
    h("span", { class: "toast-text", title: state.error || null }, label),
    h("div", { class: "toast-actions" },
      state.download ? h("button", { type: "button", class: "primary", onclick: async (e) => {
        const button = e.currentTarget;
        button.disabled = true;
        button.textContent = "Starting…";
        hiddenDownloadVersion = "";
        dismissedUpdateKey = "";
        try {
          if (!(await api.downloadUpdate())) {
            button.disabled = false;
            button.textContent = state.error ? "Try again" : "Download";
          }
        } catch (err) {
          showUpdateBar({ version: state.version, download: true, error: err?.message || "Download failed." }, { force: true });
        }
      } }, state.error ? "Try again" : "Download") : h("button", { type: "button", class: "primary", onclick: async (e) => {
        const button = e.currentTarget;
        button.disabled = true;

        try { if (!(await api.installUpdate())) button.disabled = false; } catch { button.disabled = false; }
      } }, "Restart now"),
      h("button", { type: "button", class: "quiet", onclick: () => { dismissedUpdateKey = key; bar.remove(); } }, "Later")));
  stack.prepend(bar);
}
ctx.showUpdateBar = () => api.updateState().then((st) => showUpdateBar(st, { force: true }), () => {});
api.onUpdateReady((st) => showUpdateBar(st));

const SIGN_IN_CHECK_MS = 30 * 1000;
let signInBusyAccount = "";
const dismissedSignIn = new Set();

function isMailRoute() {
  const [page] = location.hash.replace(/^#/, "").split("/");
  return !page || page === "inbox" || page === "mail";
}

async function checkSignIn({ force = false, fallbackAccount = null } = {}) {
  const stack = toastStack();
  const shown = stack.querySelector(".signin-bar");

  if (signInBusyAccount) return;
  if (!isMailRoute()) { shown?.remove(); return; }
  const current = currentAccount();
  if (!current) { shown?.remove(); return; }
  const needing = await api.accountsNeedingSignIn().catch(() => []);
  const account = needing.find((a) => a.id === current.id) || (force && fallbackAccount?.id === current.id ? fallbackAccount : null);
  if (!account) {
    dismissedSignIn.delete(current.id);
    shown?.remove();
    return;
  }
  if (!force && dismissedSignIn.has(account.id)) { shown?.remove(); return; }
  if (shown?.dataset.account === account.id) return;
  shown?.remove();
  const title = h("div", { class: "toast-title" }, "Google signed Mail out");
  const sub = h("div", { class: "toast-sub", title: account.email }, account.email);
  const note = h("div", { class: "toast-text" }, title, sub);
  const actions = h("div", { class: "toast-actions" });
  const signInBtn = h("button", { type: "button", class: "primary" }, "Sign in again");
  const laterBtn = h("button", { type: "button", class: "quiet", onclick: () => { dismissedSignIn.add(account.id); bar.remove(); } }, "Later");
  const cancelBtn = h("button", { type: "button", class: "quiet", onclick: () => { api.cancelGoogleSignIn?.().catch(() => {}); } }, "Cancel");
  const setIdle = (errText) => {
    signInBusyAccount = "";
    title.textContent = "Google signed Mail out";
    sub.textContent = errText || account.email;
    sub.title = errText || account.email;
    sub.classList.toggle("bad", Boolean(errText));
    signInBtn.disabled = false;
    actions.replaceChildren(signInBtn, laterBtn);
  };
  signInBtn.addEventListener("click", async () => {
    if (signInBusyAccount) return;
    signInBusyAccount = account.id;
    signInBtn.disabled = true;
    title.textContent = "Finish signing in in your browser…";
    sub.textContent = account.email;
    sub.title = account.email;
    sub.classList.remove("bad");
    actions.replaceChildren(cancelBtn);
    try {

      const g = await api.googleSignIn({
        email: account.email,
        expectedEmail: account.email,
        name: account.name || "",
        brandId: account.brandId || "",
      });
      if (!g.ok) throw new Error(g.error || "Google did not sign you in.");
      signInBusyAccount = "";
      dismissedSignIn.delete(account.id);
      bar.remove();
      await refresh();
      if (isMailRoute()) route();
    } catch (err) {
      setIdle(err?.message || "Google did not sign you in.");
    }
  });
  actions.replaceChildren(signInBtn, laterBtn);
  const bar = h("div", { class: "toast signin-bar", role: "alert", "data-account": account.id }, note, actions);
  stack.append(bar);
}
setInterval(() => checkSignIn(), SIGN_IN_CHECK_MS);
api.onSignInNeeded(() => checkSignIn());
window.addEventListener("hashchange", () => checkSignIn());

async function startApp() {
  try {
    api.updateState().then((st) => showUpdateBar(st), () => {});
    const [info, presets] = await Promise.all([api.info(), api.presets()]);
    ctx.presets = presets;
    ctx.version = info.version || "";
    if (info.demo) document.title = "Mail (demo)";
    const [accounts, kits] = await Promise.all([
      api.listAccounts(),
      api.kits().catch(() => []),
      refreshTemplates().catch(() => {}),
    ]);
    ctx.accounts = accounts;
    ctx.kits = kits;
    drawSide();

    if (await loadSavedFolders()) {
      route();
      checkSignIn();
      loadFolders().then(() => checkSignIn());
      return;
    }
    main.replaceChildren(h("p", { class: "hint page-hint" }, "Connecting..."));
    await loadFolders();
    route();
    checkSignIn();
  } catch (err) {
    main.replaceChildren(h("div", { class: "page" },
      h("h1", {}, "Could not start Mail"),
      h("p", { class: "bad" }, err?.message || String(err)),
      h("div", { class: "actions" }, h("button", { type: "button", class: "primary", onclick: startApp }, "Try again"))));
  }
}
startApp();
