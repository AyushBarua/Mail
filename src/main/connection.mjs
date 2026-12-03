import { ImapFlow } from "imapflow";
import nodemailer from "nodemailer";

const TIMEOUT_MS = 20000;

export function plain(err) {
  const msg = String(err?.responseText || err?.response || err?.message || err || "");
  const code = err?.code || "";
  if (err?.authenticationFailed || /auth|credentials|password|login/i.test(msg) && /fail|invalid|incorrect|denied|rejected/i.test(msg)) return "The address or password was not accepted.";
  if (code === "ENOTFOUND" || /getaddrinfo/i.test(msg)) return "The server name could not be found.";
  if (code === "ECONNREFUSED") return "The server refused the connection on that port.";
  if (code === "ETIMEDOUT" || /timed? ?out/i.test(msg)) return "The server did not answer in time. Check the port and the security setting.";
  if (/wrong version number|ssl|tls|certificate/i.test(msg)) return "The secure connection failed. The security setting may not match this port.";
  return msg.slice(0, 200) || "The connection failed.";
}

export const imapAuth = (acc) => (acc.accessToken ? { user: acc.user, accessToken: acc.accessToken } : { user: acc.user, pass: acc.password });

export const smtpAuth = (acc) => (acc.accessToken ? { type: "OAuth2", user: acc.user, accessToken: acc.accessToken } : { user: acc.user, pass: acc.password });

async function testImap(acc) {
  const { imap } = acc;
  const client = new ImapFlow({
    host: imap.host, port: imap.port, secure: imap.secure,
    doSTARTTLS: imap.secure ? undefined : true,
    auth: imapAuth(acc),
    logger: false, connectionTimeout: TIMEOUT_MS, greetingTimeout: TIMEOUT_MS, socketTimeout: TIMEOUT_MS,
  });
  try {
    await client.connect();
    await client.logout();
    return { ok: true };
  } catch (e) {
    try { client.close(); } catch {   }
    return { ok: false, error: plain(e) };
  }
}

async function testSmtp(acc) {
  const { smtp } = acc;
  const transport = nodemailer.createTransport({
    host: smtp.host, port: smtp.port, secure: smtp.secure, requireTLS: !smtp.secure,
    auth: smtpAuth(acc),
    connectionTimeout: TIMEOUT_MS, greetingTimeout: TIMEOUT_MS, socketTimeout: TIMEOUT_MS,
  });
  try {
    await transport.verify();
    return { ok: true };
  } catch (e) {
    return { ok: false, error: plain(e) };
  } finally {
    transport.close();
  }
}

export async function testAccount(acc) {
  const [imap, smtp] = await Promise.all([testImap(acc), testSmtp(acc)]);
  return { imap, smtp };
}
