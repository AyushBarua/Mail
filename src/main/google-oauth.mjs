import crypto from "node:crypto";
import http from "node:http";

const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
export const SCOPE = "https://mail.google.com/ openid email profile";
const SIGN_IN_TIMEOUT_MS = 5 * 60 * 1000;
const EARLY_REFRESH_MS = 60 * 1000;
const TOKEN_REQUEST_TIMEOUT_MS = 20000;

export function pkcePair() {
  const verifier = crypto.randomBytes(48).toString("base64url");
  return { verifier, challenge: crypto.createHash("sha256").update(verifier).digest("base64url") };
}

export function authUrl({ clientId, redirectUri, challenge, state, loginHint = "" }) {
  const u = new URL(AUTH_URL);
  const params = {
    client_id: clientId, redirect_uri: redirectUri, response_type: "code", scope: SCOPE,
    access_type: "offline", prompt: "consent", code_challenge: challenge, code_challenge_method: "S256", state,
    ...(loginHint ? { login_hint: loginHint } : {}),
  };
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  return u.toString();
}

export function idTokenClaims(idToken) {
  try {
    const c = JSON.parse(Buffer.from(String(idToken).split(".")[1], "base64url").toString("utf8"));
    return { email: String(c.email || "").toLowerCase(), name: String(c.name || "") };
  } catch { return { email: "", name: "" }; }
}

const PAGE = (text) => `<!doctype html><meta charset="utf-8"><title>Mail</title><body style="font:16px system-ui;padding:48px;color:#15171c">${text}</body>`;

function listenForAnswer(state) {
  let settle;
  const answer = new Promise((resolve, reject) => { settle = { resolve, reject }; });
  answer.catch(() => {});
  const server = http.createServer((req, res) => {
    let u;
    try { u = new URL(req.url, "http://127.0.0.1"); } catch { res.writeHead(400).end(); return; }
    if (u.pathname !== "/") { res.writeHead(404).end(); return; }
    const reply = (status, text) => res.writeHead(status, { "content-type": "text/html; charset=utf-8", connection: "close" }).end(PAGE(text));
    const fail = (msg) => { reply(400, `${msg} You can close this tab.`); settle.reject(new Error(msg)); };

    if (u.searchParams.get("state") !== state) { reply(400, "This does not belong to the sign-in in progress."); return; }
    if (u.searchParams.get("error")) return fail("Google sign-in was not allowed.");
    const code = u.searchParams.get("code");
    if (!code) return fail("Google did not send a sign-in code.");
    reply(200, "Signed in. You can close this tab and go back to Mail.");
    settle.resolve(code);
  });
  return { server, answer, fail: (e) => settle.reject(e) };
}

export async function signInWithGoogle({ clientId, clientSecret, loginHint = "", openBrowser, fetchJson, timeoutMs = SIGN_IN_TIMEOUT_MS, signal = null }) {
  if (signal?.aborted) throw new Error("Google sign-in was cancelled.");
  const { verifier, challenge } = pkcePair();
  const state = crypto.randomBytes(16).toString("hex");
  const { server, answer, fail } = listenForAnswer(state);
  await new Promise((ok, bad) => {
    server.once("error", (err) => bad(new Error(`Could not start local sign-in listener: ${err.message}`)));
    server.listen(0, "127.0.0.1", ok);
  });
  const redirectUri = `http://127.0.0.1:${server.address().port}`;
  const timer = setTimeout(() => fail(new Error("The Google sign-in took too long. Try again.")), timeoutMs);
  const onAbort = () => fail(new Error("Google sign-in was cancelled."));
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    await openBrowser(authUrl({ clientId, redirectUri, challenge, state, loginHint }));
    const code = await answer;
    const t = await fetchJson(TOKEN_URL, new URLSearchParams({
      code, client_id: clientId, client_secret: clientSecret, redirect_uri: redirectUri,
      grant_type: "authorization_code", code_verifier: verifier,
    }).toString());
    if (!t.refresh_token || !t.access_token) throw new Error(t.error_description || "Google did not give the app access to the mail.");
    const { email, name } = idTokenClaims(t.id_token);
    return { email, name, refreshToken: t.refresh_token, accessToken: t.access_token, expiresIn: Number(t.expires_in) || 3600 };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
    server.close();
    server.closeAllConnections?.();
  }
}

export const SIGN_IN_NEEDED = "SIGN_IN_NEEDED";

export function createSignInWatch(onNew = () => {}) {
  const ids = new Set();
  return {

    note(id, err) {
      if (err?.code === SIGN_IN_NEEDED && !ids.has(id)) { ids.add(id); onNew(id); }
      return err;
    },
    clear(id) { ids.delete(id); },
    list: () => [...ids],
  };
}

export async function refreshAccess({ clientId, clientSecret, refreshToken, fetchJson }) {
  const t = await fetchJson(TOKEN_URL, new URLSearchParams({
    client_id: clientId, client_secret: clientSecret, refresh_token: refreshToken, grant_type: "refresh_token",
  }).toString());
  if (!t.access_token) {
    const err = new Error(t.error === "invalid_grant"
      ? "Google has signed Mail out of this account. Sign in with Google again to carry on."
      : (t.error_description || "Google did not renew the sign-in."));
    if (t.error === "invalid_grant") err.code = SIGN_IN_NEEDED;
    throw err;
  }
  return { accessToken: t.access_token, expiresIn: Number(t.expires_in) || 3600 };
}

export function createTokenCache(refresh, now = Date.now) {
  const tokens = new Map();
  return {
    async get(id, refreshToken) {
      const t = tokens.get(id);
      if (t && now() < t.until - EARLY_REFRESH_MS) return t.token;
      const r = await refresh(refreshToken);
      tokens.set(id, { token: r.accessToken, until: now() + r.expiresIn * 1000 });
      return r.accessToken;
    },
    set(id, accessToken, expiresIn) { tokens.set(id, { token: accessToken, until: now() + expiresIn * 1000 }); },
    forget(id) { tokens.delete(id); },
  };
}

export async function postForm(url, body) {
  const res = await fetch(url, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body, signal: AbortSignal.timeout(TOKEN_REQUEST_TIMEOUT_MS) });
  return res.json().catch(() => ({ error: `HTTP ${res.status}` }));
}
