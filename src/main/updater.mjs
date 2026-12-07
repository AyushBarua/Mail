import { createRequire } from "node:module";

export const FIRST_CHECK_MS = 15 * 1000;
export const CHECK_EVERY_MS = 6 * 60 * 60 * 1000;

export function startUpdates({ enabled, send, log, updater = null, timers = globalThis, manual = false, accept = () => true }) {
  if (!enabled) return { state: () => null, install: () => false, download: () => false, stop: () => {} };
  const u = updater || createRequire(import.meta.url)("electron-updater").autoUpdater;
  let ready = null;
  let offer = null;
  let downloading = false;
  let stopped = false;

  u.autoDownload = !manual;
  u.autoInstallOnAppQuit = true;

  const say = (level) => (msg) => log(`updater ${level}: ${String(msg).slice(0, 500)}`);
  u.logger = { info: say("info"), warn: say("warn"), error: say("error"), debug: () => {} };

  const onAvailable = (info) => {
    if (stopped) return;
    if (!accept(info)) {
      log(`update ignored for another edition: ${String(info?.path || info?.version || "unknown")}`);
      return;
    }
    const version = String(info?.version || "");
    if (manual) {
      if (!ready || ready.version !== version) {
        downloading = false;
        offer = { version, download: true };
        send(offer);
      }
      return;
    }

    if (!ready || ready.version === version) return;
    ready = null;
    send({ version: "" });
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
    offer = null;
    ready = { version };
    log(`update: ${ready.version} downloaded, installs on restart`);
    send(ready);
  };

  const onError = () => {};
  u.on("update-available", onAvailable);
  u.on("update-downloaded", onDownloaded);
  u.on("error", onError);

  const failed = (what) => (err) => log(`update ${what} failed: ${err?.message || err}`);
  const check = () => {
    if (stopped) return Promise.resolve();
    return Promise.resolve()
      .then(() => u.checkForUpdates())
      .then((result) => result?.downloadPromise?.catch(failed("download")), failed("check"));
  };
  const firstTimer = timers.setTimeout(check, FIRST_CHECK_MS);
  firstTimer?.unref?.();
  const repeatTimer = timers.setInterval(check, CHECK_EVERY_MS);
  repeatTimer?.unref?.();

  return {
    state: () => ready || (offer ? (downloading ? { ...offer, downloading: true } : offer) : null),
    download() {
      if (stopped || !offer || downloading) return false;
      const target = offer;
      downloading = true;
      if (ready && ready.version !== target.version) ready = null;
      Promise.resolve(u.downloadUpdate()).catch((err) => {
        failed("download")(err);
        if (stopped) return;
        downloading = false;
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
      detach("update-downloaded", onDownloaded);
      detach("error", onError);
      const hadBanner = Boolean(ready || offer);
      ready = null;
      offer = null;
      downloading = false;
      if (hadBanner) send({ version: "" });
    },
  };
}
