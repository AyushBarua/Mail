export const EMAIL = /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/;
const HOST = /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/i;

export function cleanServer(s, label) {
  const host = String(s?.host ?? "").trim().toLowerCase();
  const port = Number(s?.port);
  if (!HOST.test(host)) throw new Error(`${label}: the server name does not look right.`);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`${label}: the port must be a number between 1 and 65535.`);
  return { host, port, secure: Boolean(s?.secure) };
}

export function cleanAccount(draft) {
  const email = String(draft?.email ?? "").trim().toLowerCase();
  if (!EMAIL.test(email)) throw new Error("The email address does not look right.");
  const name = String(draft?.name ?? "").trim().slice(0, 120);
  if (!name) throw new Error("Enter the name people should see on your mails.");
  const user = String(draft?.user ?? "").trim() || email;
  return {
    name,
    email,
    user,
    preset: String(draft?.preset ?? "custom"),
    imap: cleanServer(draft?.imap, "Incoming mail"),
    smtp: cleanServer(draft?.smtp, "Outgoing mail"),
    brandId: String(draft?.brandId ?? "").trim(),
  };
}

const MAX_RECIPIENTS = 50;

export function cleanRecipients({ to, cc, bcc }, parse) {
  const seen = new Set();
  const pick = (raw, label) => {
    const flat = parse(String(raw || "")).flatMap((a) => (a.group ? a.group : [a]));
    const out = [];
    for (const a of flat) {
      const address = String(a.address || "").trim().toLowerCase();
      if (!address && String(a.name || "").trim()) throw new Error(`${label} has something that is not an address: ${a.name}`);
      if (!address) continue;
      if (!EMAIL.test(address)) throw new Error(`${label} has an address that does not look right: ${a.address || a.name}`);
      if (seen.has(address)) continue;
      seen.add(address);
      out.push({ name: String(a.name || "").slice(0, 120), address });
    }
    return out;
  };
  const r = { to: pick(to, "To"), cc: pick(cc, "Cc"), bcc: pick(bcc, "Bcc") };
  if (!r.to.length) throw new Error("Enter at least one address in To.");
  if (r.to.length + r.cc.length + r.bcc.length > MAX_RECIPIENTS) throw new Error(`That is more than ${MAX_RECIPIENTS} recipients; send it in smaller groups.`);
  return r;
}

export function cleanIds(v) {
  const s = String(v || "").trim();
  if (!s) return "";
  if (/[\r\n]/.test(s)) throw new Error("Bad reply headers.");

  return (s.match(/<[^<>\s]{1,300}>/g) || []).slice(-40).join(" ");
}

export function canReusePassword(saved, next) {
  return Boolean(saved) && saved.imap?.host === next.imap.host && saved.smtp?.host === next.smtp.host && saved.user === next.user;
}
