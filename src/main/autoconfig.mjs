const EMAIL = /^[^\s@]+@([^\s@]+\.[^\s@]+)$/;
const LOOKUP_TIMEOUT_MS = 6000;

const ssl = (host, port = 993) => ({ host, port, secure: true });
const starttls = (host, port = 587) => ({ host, port, secure: false });

const PROVIDERS = [
  { key: "gmail", preset: "gmail", label: "Gmail", domains: ["gmail.com", "googlemail.com"],
    imap: ssl("imap.gmail.com"), smtp: ssl("smtp.gmail.com", 465),
    appPassword: { url: "https://myaccount.google.com/apppasswords", note: "Gmail needs an app password, not your usual password. It needs 2-Step Verification turned on first." } },
  { key: "workspace", preset: "gmail", label: "Google Workspace", mx: ["google.com", "googlemail.com"],
    imap: ssl("imap.gmail.com"), smtp: ssl("smtp.gmail.com", 465),
    appPassword: { url: "https://myaccount.google.com/apppasswords", note: "Google needs an app password, not your usual password. Your organisation may have to allow it." } },
  { key: "outlook", label: "Outlook", domains: ["outlook.com", "hotmail.com", "live.com", "msn.com"], mx: ["outlook.com"],
    imap: ssl("outlook.office365.com"), smtp: starttls("smtp-mail.outlook.com"),
    warning: "Microsoft accounts usually no longer accept a password from mail apps; they need Microsoft sign-in, which this app does not have yet. You can still try." },
  { key: "yahoo", label: "Yahoo Mail", domains: ["yahoo.com", "ymail.com", "rocketmail.com"], mx: ["yahoodns.net"],
    imap: ssl("imap.mail.yahoo.com"), smtp: ssl("smtp.mail.yahoo.com", 465),
    appPassword: { url: "https://login.yahoo.com/myaccount/security/app-password", note: "Yahoo needs an app password, not your usual password." } },
  { key: "icloud", label: "iCloud Mail", domains: ["icloud.com", "me.com", "mac.com"],
    imap: ssl("imap.mail.me.com"), smtp: starttls("smtp.mail.me.com"),
    appPassword: { url: "https://account.apple.com/account/manage", note: "iCloud needs an app-specific password, made in your Apple account under Sign-In and Security." } },
  { key: "zoho", label: "Zoho Mail", domains: ["zoho.com", "zohomail.com"], mx: ["zoho.com", "zoho.in", "zoho.eu"],
    imap: ssl("imap.zoho.com"), smtp: ssl("smtp.zoho.com", 465) },
  { key: "spacemail", preset: "spacemail", label: "Spacemail", mx: ["spacemail.com"],
    imap: ssl("mail.spacemail.com"), smtp: ssl("mail.spacemail.com", 465) },
  { key: "fastmail", label: "Fastmail", domains: ["fastmail.com", "fastmail.fm"], mx: ["messagingengine.com"],
    imap: ssl("imap.fastmail.com"), smtp: ssl("smtp.fastmail.com", 465),
    appPassword: { url: "https://app.fastmail.com/settings/security/apps", note: "Fastmail needs an app password, not your usual password." } },
];

const fromProvider = (p, email, source) => ({
  found: true, source, label: p.label, preset: p.preset || "custom", user: email,
  google: p.preset === "gmail",
  imap: { ...p.imap }, smtp: { ...p.smtp },
  appPassword: p.appPassword || null, warning: p.warning || "",
});

export async function discover(address, { fetchText, resolveMx }) {
  const email = String(address || "").trim().toLowerCase();
  const m = EMAIL.exec(email);
  if (!m) throw new Error("The email address does not look right.");
  const domain = m[1];

  const known = PROVIDERS.find((p) => p.domains?.includes(domain));
  if (known) return fromProvider(known, email, "a provider this app knows");

  for (const url of [
    `https://autoconfig.${domain}/mail/config-v1.1.xml?emailaddress=${encodeURIComponent(email)}`,
    `https://${domain}/.well-known/autoconfig/mail/config-v1.1.xml`,
  ]) {
    const r = parseAutoconfig(await fetchText(url).catch(() => ""), email);
    if (r) return { ...r, found: true, source: "your domain's settings", label: domain, preset: "custom", appPassword: null, warning: "" };
  }

  const mx = await resolveMx(domain).catch(() => []);
  const hosts = [...mx].sort((a, b) => a.priority - b.priority).map((x) => String(x.exchange).toLowerCase());
  const host = PROVIDERS.find((p) => p.mx?.some((end) => hosts.some((h) => h === end || h.endsWith(`.${end}`))));
  if (host) return fromProvider(host, email, "your domain's mail records");

  const r = parseAutoconfig(await fetchText(`https://autoconfig.thunderbird.net/v1.1/${domain}`).catch(() => ""), email);
  if (r) return { ...r, found: true, source: "Thunderbird's provider list", label: domain, preset: "custom", appPassword: null, warning: "" };

  return { found: false };
}

export function parseAutoconfig(xml, email) {
  const text = String(xml || "");
  const imap = serverIn(text, /<incomingServer\s+type="imap">([\s\S]*?)<\/incomingServer>/i);
  const smtp = serverIn(text, /<outgoingServer\s+type="smtp">([\s\S]*?)<\/outgoingServer>/i);
  if (!imap || !smtp) return null;
  const [local] = email.split("@");
  const user = imap.username.replace(/%EMAILADDRESS%/g, email).replace(/%EMAILLOCALPART%/g, local).replace(/%EMAILDOMAIN%/g, email.split("@")[1]) || email;
  return { imap: imap.server, smtp: smtp.server, user };
}

function serverIn(text, re) {
  const block = re.exec(text)?.[1];
  if (!block) return null;
  const tag = (name) => new RegExp(`<${name}>([^<]*)</${name}>`, "i").exec(block)?.[1].trim() || "";
  const host = tag("hostname");
  const port = Number(tag("port"));
  if (!host || !Number.isInteger(port)) return null;
  return { server: { host, port, secure: tag("socketType").toUpperCase() === "SSL" }, username: tag("username") };
}

const MAX_REPLY_BYTES = 64 * 1024;
const MAX_REDIRECTS = 3;

async function fetchSettings(url) {
  const signal = AbortSignal.timeout(LOOKUP_TIMEOUT_MS);
  let next = url;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const res = await fetch(next, { signal, redirect: "manual" });
    if (res.status >= 300 && res.status < 400) {
      const target = new URL(res.headers.get("location") || "", next);

      if (target.protocol !== "https:" || /^(localhost$|\[|[\d.]+$)|\.local$/i.test(target.hostname)) throw new Error("unsafe redirect");
      next = target.href;
      continue;
    }
    if (!res.ok) throw new Error(String(res.status));
    const chunks = [];
    let size = 0;
    for await (const chunk of res.body) {
      size += chunk.length;
      if (size > MAX_REPLY_BYTES) throw new Error("reply too large");
      chunks.push(chunk);
    }
    return Buffer.concat(chunks).toString("utf8");
  }
  throw new Error("too many redirects");
}

export async function realNetwork() {
  const { promises: dns } = await import("node:dns");
  return {
    fetchText: fetchSettings,
    resolveMx: (domain) => Promise.race([dns.resolveMx(domain), new Promise((_, no) => setTimeout(() => no(new Error("timeout")), LOOKUP_TIMEOUT_MS))]),
  };
}
