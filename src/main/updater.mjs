import { createRequire } from "node:module";

export const FIRST_CHECK_MS = 5 * 1000;
export const CHECK_EVERY_MS = 15 * 60 * 1000;
export const WAKE_THROTTLE_MS = 5 * 60 * 1000;
const PROGRESS_THROTTLE_MS = 250;
const PROBE_TIMEOUT_MS = 10 * 1000;

export function createGithubEtagProbe({ owner, repo, token = "", prerelease = false, fetchFn = globalThis.fetch }) {
  let etag = "";
  const url = prerelease
    ? `https://api.github.com/repos/${owner}/${repo}/releases?per_page=10`
    : `https://api.github.com/repos/${owner}/${repo}/releases/latest`;
  return async () => {
    if (typeof fetchFn !== "function") return { changed: true, commit: () => {} };
    const headers = { Accept: "application/vnd.github+json", "User-Agent": "Mail-Desktop" };
    if (token) headers.Authorization = `token ${token}`;
    if (etag) headers["If-None-Match"] = etag;
    try {
      const opts = { headers };
      if (typeof AbortSignal?.timeout === "function") opts.signal = AbortSignal.timeout(PROBE_TIMEOUT_MS);
      const res = await fetchFn(url, opts);
      if (res?.status === 304) return { changed: false, commit: () => {} };
      if (res?.status === 200) {
        const nextEtag = String(res.headers?.get?.("etag") || "").trim();
        return { changed: true, commit: () => { if (nextEtag) etag = nextEtag; } };
      }
      return { changed: true, commit: () => {} };
    } catch {
      return { changed: true, commit: () => {} };
    }
  };
}

export function startUpdates({
  enabled,
  send,
  log,
  updater = null,
  timers = globalThis,
  manual = false,
  accept = () => true,
  probe = null,
  now = () => Date.now(),
}) {
  if (!enabled) {
    return {
      state: () => null,
      install: () => false,
      download: () => false,
      check: async () => ({ status: "disabled" }),
      nudge: () => false,
      stop: () => {},
    };
  }
  const u = updater || createRequire(import.meta.url)("electron-updater").autoUpdater;
  let ready = null;
  let offer = null;
  let downloading = false;
  let progress = null;
  let lastProgressAt = 0;
  let lastCheckAt = 0;
  let checking = null;
  let stopped = false;

  u.autoDownload = !manual;
  u.autoInstallOnAppQuit = true;
  u.disableWebInstaller = true;

  const say = (level) => (msg) => log(`updater ${level}: ${String(msg).slice(0, 500)}`);
  u.logger = { info: say("info"), warn: say("warn"), error: say("error"), debug: () => {} };

  const progressPayload = (base, p) => (p
    ? { ...base, percent: p.percent, transferred: p.transferred, total: p.total, bytesPerSecond: p.bytesPerSecond }
    : base);

  const onAvailable = (info) => {
    if (stopped) return;
    if (!accept(info)) {
      log(`update ignored for another edition: ${String(info?.path || info?.version || "unknown")}`);
      return;
    }
    const version = String(info?.version || "");
    if (manual) {
      if (!ready || ready.version !== version) {
        if (downloading && offer?.version === version) return;
        downloading = false;
        progress = null;
        offer = { version, download: true };
        send(offer);
      }
      return;
    }

    if (!ready || ready.version === version) return;
    ready = null;
    send({ version: "" });
  };
  const finiteNonNeg = (value) => {
    const n = Number(value);
    return Number.isFinite(n) && n > 0 ? n : 0;
  };
  const onProgress = (info) => {
    if (stopped || !downloading || !offer) return;
    const rawPercent = Number(info?.percent);
    const percent = Number.isFinite(rawPercent) ? Math.max(0, Math.min(100, Math.round(rawPercent))) : 0;
    const transferred = finiteNonNeg(info?.transferred);
    const total = finiteNonNeg(info?.total);
    const bytesPerSecond = finiteNonNeg(info?.bytesPerSecond);
    const ts = now();
    const prev = progress;
    if (prev && prev.percent === percent && prev.total === total && percent < 100 && ts - lastProgressAt < PROGRESS_THROTTLE_MS) return;
    lastProgressAt = ts;
    progress = { percent, transferred, total, bytesPerSecond };
    send(progressPayload({ version: offer.version, download: true, downloading: true }, progress));
  };
  const onDownloaded = (info) => {
    if (stopped) return;
    if (!accept(info)) {
      log(`downloaded update ignored for another edition: ${String(info?.path || info?.version || "unknown")}`);
      return;
    }
    const version = String(info?.version || "");
    if (ready?.version === version) return;
    downloading = false;
    progress = null;
    offer = null;
    ready = { version };
    log(`update: ${ready.version} downloaded, installs on restart`);
    send(ready);
  };

  const onError = () => {};
  u.on("update-available", onAvailable);
  u.on("download-progress", onProgress);
  u.on("update-downloaded", onDownloaded);
  u.on("error", onError);

  const failed = (what) => (err) => log(`update ${what} failed: ${err?.message || err}`);
  const hasNewerOffer = () => Boolean(offer && (!ready || offer.version !== ready.version));
  const statusOf = () => (hasNewerOffer()
    ? { status: downloading ? "downloading" : "available", version: offer.version }
    : ready ? { status: "ready", version: ready.version } : { status: "up-to-date" });
  const runCheck = ({ force = false } = {}) => {
    if (stopped) return Promise.resolve({ status: "disabled" });
    if (checking) return checking;
    const p = (async () => {
      let commitEtag = null;
      try {
        if (!force && typeof probe === "function") {
          const hit = await probe();
          if (stopped) return { status: "disabled" };
          if (hit && hit.changed === false) {
            lastCheckAt = now();
            return statusOf();
          }
          commitEtag = typeof hit?.commit === "function" ? hit.commit : null;
        }
        const result = await u.checkForUpdates();
        result?.downloadPromise?.catch(failed("download"));
        if (stopped) return { status: "disabled" };
        lastCheckAt = now();
        commitEtag?.();
        return statusOf();
      } catch (err) {
        failed("check")(err);
        lastCheckAt = now();
        return { status: "error", error: String(err?.message || err || "Could not check for updates.") };
      }
    })().finally(() => { if (checking === p) checking = null; });
    checking = p;
    return p;
  };
  const firstTimer = timers.setTimeout(() => { runCheck(); }, FIRST_CHECK_MS);
  firstTimer?.unref?.();
  const repeatTimer = timers.setInterval(() => { runCheck(); }, CHECK_EVERY_MS);
  repeatTimer?.unref?.();

  return {
    state: () => (hasNewerOffer()
      ? (downloading ? progressPayload({ ...offer, downloading: true }, progress) : offer)
      : ready || null),
    check: () => runCheck({ force: true }),
    nudge() {
      if (stopped || downloading || checking) return false;
      if (lastCheckAt && now() - lastCheckAt < WAKE_THROTTLE_MS) return false;
      runCheck({ force: false });
      return true;
    },
    download() {
      if (stopped || !offer || downloading) return false;
      const target = { version: offer.version, download: true };
      offer = target;
      downloading = true;
      progress = { percent: 0, transferred: 0, total: 0, bytesPerSecond: 0 };
      lastProgressAt = 0;
      if (ready && ready.version !== target.version) ready = null;
      send(progressPayload({ ...target, downloading: true }, progress));
      Promise.resolve(u.downloadUpdate()).catch((err) => {
        failed("download")(err);
        if (stopped) return;
        downloading = false;
        progress = null;
        if (offer?.version === target.version) {
          offer = { version: target.version, download: true, error: String(err?.message || err || "Download failed.") };
          send(offer);
        }
      });
      return true;
    },
    install() {
      if (stopped || !ready) return false;

      u.quitAndInstall(true, true);
      return true;
    },
    stop() {
      if (stopped) return;
      stopped = true;
      (timers.clearTimeout || clearTimeout)(firstTimer);
      (timers.clearInterval || clearInterval)(repeatTimer);
      const detach = u.off ? (ev, fn) => u.off(ev, fn) : u.removeListener ? (ev, fn) => u.removeListener(ev, fn) : () => {};
      detach("update-available", onAvailable);
      detach("download-progress", onProgress);
      detach("update-downloaded", onDownloaded);
      detach("error", onError);
      const hadBanner = Boolean(ready || offer);
      ready = null;
      offer = null;
      downloading = false;
      progress = null;
      if (hadBanner) send({ version: "" });
    },
  };
}
