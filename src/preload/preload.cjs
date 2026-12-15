const { contextBridge, ipcRenderer } = require("electron");

const call = async (channel, ...args) => {
  const r = await ipcRenderer.invoke(channel, ...args);
  if (!r.ok) throw new Error(r.error);
  return r.value;
};

contextBridge.exposeInMainWorld("mail", {
  info: () => call("app:info"),
  closeWindow: () => call("window:close"),
  minimizeWindow: () => call("window:minimize"),
  dragStart: () => call("window:dragStart"),
  dragEnd: () => call("window:dragEnd"),
  maximizeWindow: () => call("window:maximize"),
  isWindowMaximized: () => call("window:isMaximized"),

  onWindowState: (cb) => { ipcRenderer.on("window:state", (_e, maximised) => cb(Boolean(maximised))); },

  onUpdateReady: (cb) => {
    ipcRenderer.on("update:ready", (_e, s) => cb({
      version: String(s?.version || ""),
      download: Boolean(s?.download),
      downloading: Boolean(s?.downloading),
      percent: Number.isFinite(Number(s?.percent)) ? Number(s.percent) : 0,
      transferred: Math.max(0, Number(s?.transferred) || 0),
      total: Math.max(0, Number(s?.total) || 0),
      bytesPerSecond: Math.max(0, Number(s?.bytesPerSecond) || 0),
      error: String(s?.error || ""),
    }));
  },
  downloadUpdate: () => call("update:download"),
  checkUpdates: () => call("update:check"),
  privateCall: (name, value) => call(`private:${String(name)}`, value),
  updateState: () => call("update:state"),
  installUpdate: () => call("update:install"),
  presets: () => call("accounts:presets"),
  discoverAccount: (email) => call("accounts:discover", email),
  signIn: (draft) => call("accounts:signIn", draft),
  accountsNeedingSignIn: () => call("accounts:needSignIn"),
  onSignInNeeded: (cb) => { ipcRenderer.on("account:signin-needed", () => cb()); },
  googleSignIn: (draft) => call("accounts:googleSignIn", draft),
  cancelGoogleSignIn: () => call("accounts:cancelGoogleSignIn"),
  listAccounts: () => call("accounts:list"),
  saveAccount: (draft) => call("accounts:save", draft),
  removeAccount: (id) => call("accounts:remove", id),
  testAccount: (draft) => call("accounts:test", draft),

  folders: (account) => call("mail:folders", account),
  cachedFolders: (account) => call("mail:cachedFolders", account),
  cachedList: (account, folder, opts) => call("mail:cachedList", account, folder, opts),
  list: (account, folder, opts) => call("mail:list", account, folder, opts),
  sortAs: (account, address, kind) => call("mail:sortAs", account, address, kind),
  addToCalendar: (event, details) => call("mail:addToCalendar", event, details),
  openMeeting: (url) => call("mail:openMeeting", url),
  open: (account, folder, uid, peek) => call("mail:open", account, folder, uid, peek),
  codeIn: (account, folder, uid) => call("mail:code", account, folder, uid),
  showPictures: (docId) => call("mail:showPictures", docId),
  saveAttachment: (docId, index) => call("mail:saveAttachment", docId, index),
  prefetch: (account, folder, uids) => call("mail:prefetch", account, folder, uids),
  warm: (account, folder, uids) => call("mail:warm", account, folder, uids),
  setSeen: (account, folder, uids, seen) => call("mail:seen", account, folder, uids, seen),
  move: (account, folder, uids, target) => call("mail:move", account, folder, uids, target),
  markSpam: (account, folder, uids, address, spam) => call("mail:markSpam", account, folder, uids, address, Boolean(spam)),
  state: (account, folder) => call("mail:state", account, folder),
  sentReplies: (account, ids) => call("mail:sentReplies", account, ids),

  picturesMode: () => call("pictures:mode"),
  setPicturesMode: (mode) => call("pictures:setMode", mode),
  storageStatus: () => call("storage:status"),
  setStorageBudget: (mb) => call("storage:setBudget", mb),
  setBackgroundDownload: (on) => call("storage:setBackground", on),
  clearSavedMail: () => call("storage:clear"),

  kits: () => call("kits:list"),
  saveKit: (id, kit) => call("kits:save", id, kit),
  previewKit: (id, kit) => call("kits:preview", id, kit),
  pickKitImage: (id, role) => call("kits:pickImage", id, role),
  removeKitImage: (id, role) => call("kits:removeImage", id, role),
  removeKit: (id) => call("kits:remove", id),
  importKit: () => call("kits:import"),
  exportKit: (id) => call("kits:export", id),
  testKitUpload: (id, kit) => call("kits:testUpload", id, kit),

  templates: () => call("templates:list"),
  saveTemplate: (t) => call("templates:save", t),
  removeTemplate: (id) => call("templates:remove", id),

  preview: (account, draft) => call("compose:preview", account, draft),
  problems: (draft) => call("compose:problems", draft),
  history: (account, address) => call("mail:history", account, address),
  people: (account) => call("mail:people", account),
  keepDraftLocal: (draft) => call("draft:keep", draft),
  readDraftSync: (legacy) => ipcRenderer.sendSync("draft:readSync", legacy ?? null),
  saveDraft: (account, draft) => call("drafts:save", account, draft),
  removeDraft: (account, draftId) => call("drafts:remove", account, draftId),
  send: (account, draft, opts) => call("compose:send", account, draft, opts),
  pickFiles: () => call("compose:pickFiles"),
});
