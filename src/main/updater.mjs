import { createRequire } from "node:module";

export const FIRST_CHECK_MS = 15 * 1000;
export const CHECK_EVERY_MS = 6 * 60 * 60 * 1000;

export function startUpdates({ enabled, send, log, updater = null, timers = globalThis }) {
  if (!enabled) return { state: () => null, install: () => false };
  const u = updater || createRequire(import.meta.url)("electron-updater").autoUpdater;
  let ready = null;

  u.autoDownload = true;
  u.autoInstallOnAppQuit = true;

  const say = (level) => (msg) => log(`updater ${level}: ${String(msg).slice(0, 500)}`);
  u.logger = { info: say("info"), warn: say("warn"), error: say("error"), debug: () => {} };

  u.on("update-available", (info) => {
    if (!ready || ready.version === String(info?.version || "")) return;
    ready = null;
    send({ version: "" });
  });
  u.on("update-downloaded", (info) => {
    if (ready?.version === info?.version) return;
    ready = { version: String(info?.version || "") };
    log(`update: ${ready.version} downloaded, installs on restart`);
    send(ready);
  });

  u.on("error", () => {});

  const failed = (what) => (err) => log(`update ${what} failed: ${err?.message || err}`);
  const check = () => Promise.resolve()
    .then(() => u.checkForUpdates())
    .then((result) => result?.downloadPromise?.catch(failed("download")), failed("check"));
  timers.setTimeout(check, FIRST_CHECK_MS)?.unref?.();
  timers.setInterval(check, CHECK_EVERY_MS)?.unref?.();

  return {
    state: () => ready,
    install() {
      if (!ready) return false;

      u.quitAndInstall(true, true);
      return true;
    },
  };
}
