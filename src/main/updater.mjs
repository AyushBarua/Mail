import { EventEmitter } from "node:events";
import http from "node:http";
import https from "node:https";
import { createRequire } from "node:module";
import { Readable } from "node:stream";

export const FIRST_CHECK_MS = 5 * 1000;
export const CHECK_EVERY_MS = 15 * 60 * 1000;
export const WAKE_THROTTLE_MS = 5 * 60 * 1000;
export const REQUEST_TIMEOUT_MS = 30 * 1000;
const PROGRESS_THROTTLE_MS = 250;
const PROBE_TIMEOUT_MS = 10 * 1000;
const RANGE_RETRY_DELAYS_MS = [300, 1000, 2500];
const BUFFER_RETRY_DELAYS_MS = [400, 1200, 2500];
const MAX_BUFFERED_RANGE_BYTES = 4 * 1024 * 1024;
export const IS_NODE_UPDATER_EXECUTOR = Symbol("nodeUpdaterHttpExecutor");
const SENSITIVE_HEADERS = new Set([
  "authorization", "proxyauthorization", "privatetoken", "xapikey",
  "xauthtoken", "xaccesstoken", "xgitlabtoken", "cookie", "xcsrftoken",
]);

function normalizeHeaderName(name) {
  return String(name).toLowerCase().replace(/[-_]/g, "");
}

function getHeaderCI(headers, target) {
  if (!headers) return undefined;
  const want = target.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === want) return Array.isArray(v) ? v[v.length - 1] : v;
  }
  return undefined;
}

function setHeaderCI(headers, name, value) {
  const want = name.toLowerCase();
  for (const k of Object.keys(headers)) {
    if (k.toLowerCase() === want) delete headers[k];
  }
  headers[name] = value;
}

function stripSensitiveHeaders(headers) {
  if (!headers) return;
  for (const k of Object.keys(headers)) {
    if (SENSITIVE_HEADERS.has(normalizeHeaderName(k))) delete headers[k];
  }
}

function reconstructRequestUrl(opts) {
  const protocol = opts.protocol || "https:";
  const pathname = opts.path || "/";
  if (opts.hostname) {
    const port = opts.port ? `:${opts.port}` : "";
    return new URL(`${protocol}//${opts.hostname}${port}${pathname}`);
  }
  return new URL(`${protocol}//${opts.host || ""}${pathname}`);
}

function applyUrlToRequestOptions(url, opts) {
  opts.protocol = url.protocol;
  opts.hostname = url.hostname;
  delete opts.host;
  if (url.port) opts.port = Number(url.port);
  else delete opts.port;
  opts.path = url.pathname + url.search;
}

function isCrossOriginUrl(fromUrl, toUrl) {
  if (fromUrl.hostname.toLowerCase() !== toUrl.hostname.toLowerCase()) return true;
  if (fromUrl.protocol === "http:" && (fromUrl.port === "" || fromUrl.port === "80")
    && toUrl.protocol === "https:" && (toUrl.port === "" || toUrl.port === "443")) {
    return false;
  }
  return fromUrl.protocol !== toUrl.protocol || fromUrl.port !== toUrl.port;
}

function isTransientNetworkError(err) {
  const code = String(err?.code || "").toUpperCase();
  if (["ECONNRESET", "ETIMEDOUT", "EPIPE", "EAI_AGAIN", "ENOTFOUND", "ECONNABORTED", "UND_ERR_SOCKET"].includes(code)) return true;
  const status = Number(err?.statusCode);
  if (status >= 500 && status <= 599) return true;
  const msg = String(err?.message || "");
  return /timed out|socket hang up|aborted by the server|truncated|status 50[234]/i.test(msg);
}

export function createNodeHttpExecutor({
  timeoutMs = REQUEST_TIMEOUT_MS,
  rangeRetryDelaysMs = RANGE_RETRY_DELAYS_MS,
  bufferRetryDelaysMs = BUFFER_RETRY_DELAYS_MS,
} = {}) {
  const { HttpExecutor, configureRequestUrl, configureRequestOptions } = createRequire(import.meta.url)("builder-util-runtime");

  class NodeUpdaterHttpExecutor extends HttpExecutor {
    constructor() {
      super();
      this[IS_NODE_UPDATER_EXECUTOR] = true;
      this.timeoutMs = timeoutMs;
      this.rangeRetryDelaysMs = rangeRetryDelaysMs;
      this.bufferRetryDelaysMs = bufferRetryDelaysMs;
      this.httpAgent = new http.Agent({ keepAlive: true, maxSockets: 4 });
      this.httpsAgent = new https.Agent({ keepAlive: true, maxSockets: 4 });
      this._destroyed = false;
    }

    destroy() {
      this._destroyed = true;
      try { this.httpAgent.destroy(); } catch {   }
      try { this.httpsAgent.destroy(); } catch {   }
    }

    _openRawRequest(options, callback, { freshSocket = false } = {}) {
      const reqOpts = { ...options, headers: options?.headers ? { ...options.headers } : {} };
      delete reqOpts.redirect;
      delete reqOpts.session;
      const hostHeaderKey = Object.keys(reqOpts.headers).find((k) => k.toLowerCase() === "host");
      if (hostHeaderKey) {
        reqOpts.host = reqOpts.headers[hostHeaderKey];
        delete reqOpts.headers[hostHeaderKey];
      }
      const isHttp = reqOpts.protocol === "http:";
      if (reqOpts.agent === undefined) {
        reqOpts.agent = freshSocket ? false : (isHttp ? this.httpAgent : this.httpsAgent);
      }
      const mod = isHttp ? http : https;
      return mod.request(reqOpts, callback);
    }

    createRequest(options, callback) {
      const range = getHeaderCI(options?.headers, "range");
      if (!range) {
        return this._openRawRequest(options, (response) => {
          const status = Number(response?.statusCode) || 0;
          if (status >= 300 && status < 400 && getHeaderCI(response?.headers, "location")) {

            response.resume();
          }
          callback(response);
        });
      }

      const proxy = new EventEmitter();
      const maxRedirects = Number(this.maxRedirects) > 0 ? Number(this.maxRedirects) : 10;
      const retryDelays = this.rangeRetryDelaysMs;
      let activeReq = null;
      let retryTimer = null;
      let aborted = false;
      let settled = false;
      let delivered = false;
      let customTimeoutMs = this.timeoutMs;
      let timeoutCallback = null;

      const clearRetryTimer = () => {
        if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
      };

      const fail = (err) => {
        if (aborted || settled) return;
        settled = true;
        clearRetryTimer();
        try { activeReq?.destroy?.(); } catch {   }
        activeReq = null;
        if (timeoutCallback && /timed out/i.test(String(err?.message || ""))) {
          timeoutCallback(err);
        } else {
          proxy.emit("error", err);
        }
      };

      const startAttempt = (attempt) => {
        if (aborted || settled) return;
        const initialOpts = { ...options, headers: options?.headers ? { ...options.headers } : {} };

        const send = (currentOpts, redirectCount) => {
          if (aborted || settled) return;
          let redirecting = false;
          let retrying = false;
          const tryRetry = (err) => {
            if (aborted || settled || delivered || retrying) return false;
            if (attempt >= retryDelays.length || !isTransientNetworkError(err)) return false;
            retrying = true;
            try { inner.destroy(); } catch {   }
            activeReq = null;
            retryTimer = setTimeout(() => {
              retryTimer = null;
              startAttempt(attempt + 1);
            }, retryDelays[attempt]);
            retryTimer?.unref?.();
            return true;
          };

          const inner = this._openRawRequest(currentOpts, (response) => {
            if (aborted || redirecting || retrying || settled) {
              response.resume();
              return;
            }
            const status = Number(response?.statusCode) || 0;
            const location = getHeaderCI(response?.headers, "location");
            if (status >= 300 && status < 400 && location) {
              redirecting = true;
              response.resume();
              if (redirectCount >= maxRedirects) {
                fail(this.createMaxRedirectError());
                return;
              }
              let prevUrl;
              let parsedRedirect;
              try {
                prevUrl = reconstructRequestUrl(currentOpts);
                parsedRedirect = new URL(location, prevUrl);
              } catch (err) {
                fail(err);
                return;
              }
              const nextHeaders = { ...currentOpts.headers };
              const crossOrigin = isCrossOriginUrl(prevUrl, parsedRedirect);
              if (crossOrigin) {
                stripSensitiveHeaders(nextHeaders);
                setHeaderCI(nextHeaders, "accept", "*/*");
              }
              const nextOpts = { ...currentOpts, headers: nextHeaders };
              applyUrlToRequestOptions(parsedRedirect, nextOpts);

              applyUrlToRequestOptions(parsedRedirect, options);
              if (crossOrigin && options.headers) {
                stripSensitiveHeaders(options.headers);
                setHeaderCI(options.headers, "accept", "*/*");
              }
              send(nextOpts, redirectCount + 1);
              return;
            }

            if (status >= 500 && status <= 599) {
              response.resume();
              const err = Object.assign(new Error(`HTTP status ${status}`), { statusCode: status });
              if (tryRetry(err)) return;
              delivered = true;
              callback(response);
              return;
            }

            if (status === 200) {
              response.destroy();
              fail(new Error("Server ignored Range request and returned HTTP 200"));
              return;
            }

            const rangeMatch = /^bytes=(\d+)-(\d+)$/.exec(String(getHeaderCI(currentOpts.headers, "range") || "").trim());
            const expectedBytes = rangeMatch ? (Number(rangeMatch[2]) - Number(rangeMatch[1]) + 1) : 0;
            if (status === 206 && expectedBytes > 0 && expectedBytes <= MAX_BUFFERED_RANGE_BYTES) {

              const chunks = [];
              let received = 0;
              let done = false;
              const onChunkFailure = (err) => {
                if (done || aborted || redirecting || retrying || settled) return;
                done = true;
                if (tryRetry(err)) return;
                fail(err);
              };
              response.on("data", (chunk) => {
                if (done || aborted || retrying || settled) return;
                received += chunk.length;
                if (received > expectedBytes) {
                  response.destroy();
                  onChunkFailure(new Error(`Range chunk exceeded expected ${expectedBytes} bytes`));
                  return;
                }
                chunks.push(chunk);
              });
              response.on("error", onChunkFailure);
              response.on("aborted", () => onChunkFailure(new Error("Range chunk aborted by the server")));
              response.on("end", () => {
                if (done || aborted || redirecting || retrying || settled) return;
                done = true;
                if (!response.complete || received !== expectedBytes) {
                  onChunkFailure(new Error(`Range chunk truncated (${received}/${expectedBytes} bytes)`));
                  return;
                }
                const stream = Readable.from([Buffer.concat(chunks, received)]);
                stream.statusCode = response.statusCode;
                stream.statusMessage = response.statusMessage;
                stream.headers = { ...response.headers };
                stream.complete = true;
                delivered = true;
                callback(stream);
              });
              return;
            }

            delivered = true;
            callback(response);
          }, { freshSocket: attempt > 0 });

          inner.setTimeout(customTimeoutMs, () => {
            if (aborted || redirecting || retrying || settled) return;
            const err = new Error("Request timed out");
            if (tryRetry(err)) return;
            fail(err);
          });
          inner.on("error", (err) => {
            if (aborted || redirecting || retrying || settled) return;
            if (tryRetry(err)) return;
            fail(err);
          });
          inner.on("aborted", () => {
            if (aborted || redirecting || retrying || settled) return;
            const err = new Error("Request has been aborted by the server");
            if (tryRetry(err)) return;
            fail(err);
          });

          activeReq = inner;
          inner.end();
        };

        send(initialOpts, 0);
      };

      proxy.setTimeout = (ms, cb) => {
        if (Number(ms) > 0) customTimeoutMs = Math.min(Number(ms), this.timeoutMs);
        if (typeof cb === "function") timeoutCallback = cb;
        return proxy;
      };
      proxy.abort = () => {
        aborted = true;
        clearRetryTimer();
        try { activeReq?.destroy?.(); } catch {   }
        activeReq = null;
      };
      proxy.destroy = proxy.abort;
      proxy.followRedirect = () => {};
      proxy.end = () => {
        if (!aborted) startAttempt(0);
      };
      return proxy;
    }

    addTimeOutHandler(request, callback, timeout) {
      const ms = Number(timeout) > 0 ? Math.min(Number(timeout), this.timeoutMs) : this.timeoutMs;
      let fired = false;
      const onTimeout = () => {
        if (fired) return;
        fired = true;
        callback(new Error("Request timed out"));
        try {
          if (typeof request.destroy === "function") request.destroy();
          else request.abort?.();
        } catch {   }
      };
      if (typeof request.setTimeout === "function") {
        request.setTimeout(ms, onTimeout);
      } else {
        super.addTimeOutHandler(request, callback, ms);
      }
    }

    async downloadToBuffer(url, options) {
      const delays = this.bufferRetryDelaysMs;
      let lastErr;
      for (let attempt = 0; attempt <= delays.length; attempt++) {
        if (options?.cancellationToken?.cancelled) {
          throw new Error("Download cancelled");
        }
        try {
          const clonedOptions = {
            ...options,
            headers: options?.headers ? { ...options.headers } : undefined,
          };
          return await super.downloadToBuffer(url, clonedOptions);
        } catch (err) {
          lastErr = err;
          if (options?.cancellationToken?.cancelled || attempt >= delays.length || !isTransientNetworkError(err)) {
            throw err;
          }
          await new Promise((r) => {
            const t = setTimeout(r, delays[attempt]);
            t?.unref?.();
          });
        }
      }
      throw lastErr;
    }

    async download(url, destination, options) {
      return await options.cancellationToken.createPromise((resolve, reject, onCancel) => {
        const requestOptions = {
          headers: options.headers ? { ...options.headers } : undefined,
          redirect: "manual",
          timeout: this.timeoutMs,
        };
        configureRequestUrl(url, requestOptions);
        configureRequestOptions(requestOptions);
        this.doDownload(requestOptions, {
          destination,
          options,
          onCancel,
          callback: (error) => {
            if (error == null) resolve(destination);
            else reject(error);
          },
          responseHandler: null,
        }, 0);
      });
    }
  }

  return new NodeUpdaterHttpExecutor();
}

export function installReliableHttpExecutor(updater, opts) {
  if (!updater || typeof updater !== "object" || !updater.httpExecutor) return null;
  let executor = updater.httpExecutor;
  if (!executor[IS_NODE_UPDATER_EXECUTOR] || executor._destroyed) {
    executor = createNodeHttpExecutor(opts);
    updater.httpExecutor = executor;
  }
  if (updater.clientPromise && typeof updater.clientPromise.then === "function") {
    updater.clientPromise = updater.clientPromise.then((provider) => {
      if (provider && provider.executor !== executor) {
        provider.executor = executor;
      }
      return provider;
    });
  }
  return executor;
}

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
  installReliableHttpExecutor(u);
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
