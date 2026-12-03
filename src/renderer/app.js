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

async function loadFolders() {
  const entries = await Promise.all(ctx.accounts.map(async (a) => {
    try { return [a.id, await api.folders(a.id)]; } catch (e) { return [a.id, { error: e.message }]; }
  }));
  ctx.folders = Object.fromEntries(entries);
  drawSide();
}

const lastCounts = new Map();
const HIDE_COUNT = ["\\Sent", "\\Drafts", "\\Trash", "\\Junk", "\\Archive"];

function drawSide() {
  const [page, acc, enc] = location.hash.replace(/^#/, "").split("/");

  const current = page === "mail" ? `${acc}/${enc}` : !page && currentAccount() ? `${currentAccount().id}/INBOX` : "";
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
  accountMenu.style.left = `${r.left}px`;
  accountMenu.style.top = `${r.bottom + 6}px`;
  switchButton.setAttribute("aria-expanded", "true");
  accountMenu.querySelector("button")?.focus();
}

switchButton.addEventListener("click", (e) => { e.stopPropagation(); openAccountMenu(); });
document.addEventListener("click", (e) => { if (accountMenu && !accountMenu.contains(e.target)) closeAccountMenu(); });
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
  return mailPage({ account, folder, onChange: loadFolders });
}

const FLUSH = new Set(["mail", "compose", "kit", "inbox", ""]);

function route() {
  const [page, a, b] = location.hash.replace(/^#/, "").split("/");
  leaveMail();
  let content;
  if (page === "settings") content = settingsPage(ctx);
  else if (page === "account") content = accountPage(ctx, a || "new");
  else if (page === "kit") content = kitPage(ctx, a || "new");
  else if (page === "template") content = templatePage(ctx, a || "new");
  else if (!ctx.accounts.length) content = welcomePage(ctx);
  else if (page === "compose") content = composePage(ctx);
  else content = mailRoute(page === "mail" ? a : currentAccount().id, page === "mail" ? b : "");

  main.classList.toggle("flush", (FLUSH.has(page) && Boolean(ctx.accounts.length || page === "kit")) || content.classList.contains("sign-in-page"));

  document.body.classList.toggle("joined", content.classList.contains("mailview"));

  document.body.classList.toggle("signing-in", content.classList.contains("sign-in-page"));  main.replaceChildren(content);
  main.scrollTop = 0;
  drawSide();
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

function showUpdateBar(state) {
  if (!state?.version) { document.querySelector(".update-bar")?.remove(); return; }
  if (document.querySelector(".update-bar")) return;
  const bar = h("div", { class: "update-bar", role: "status" },
    h("span", {}, `Mail ${state.version} is ready. Restart to update.`),
    h("button", { type: "button", class: "primary", onclick: async (e) => {
      const button = e.currentTarget;
      button.disabled = true;

      try { if (!(await api.installUpdate())) button.disabled = false; } catch { button.disabled = false; }
    } }, "Restart now"),
    h("button", { type: "button", class: "quiet", onclick: () => bar.remove() }, "Later"));
  document.body.append(bar);
}
api.onUpdateReady(showUpdateBar);

(async () => {
  api.updateState().then(showUpdateBar, () => {});
  const [info, presets] = await Promise.all([api.info(), api.presets()]);
  ctx.presets = presets;
  if (info.demo) document.title = "Mail (demo)";
  [ctx.accounts, ctx.kits] = await Promise.all([api.listAccounts(), api.kits(), refreshTemplates()]);
  drawSide();

  if (await loadSavedFolders()) {
    route();
    loadFolders();
    return;
  }
  main.replaceChildren(h("p", { class: "hint page-hint" }, "Connecting..."));
  await loadFolders();
  route();
})();
