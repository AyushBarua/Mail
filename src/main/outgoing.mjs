import { app } from "electron";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import nodemailer from "nodemailer";
import addressparser from "nodemailer/lib/addressparser";
import MailComposer from "nodemailer/lib/mail-composer";
import * as accounts from "./accounts.mjs";
import * as kits from "./kits.mjs";
import { cleanKit, browserCopyReady } from "./kit-schema.mjs";
import { renderMail, leftovers, FORMATS } from "./compose.mjs";
import { newCopyId, isCopyId, copyUrl, uploadCopy } from "./browser-copy.mjs";
import { plain, smtpAuth } from "./connection.mjs";
import { draftRaw, newDraftId, isDraftId } from "./drafts.mjs";
import { cleanRecipients, cleanIds } from "./validate.mjs";
import { appendSentLog } from "./sent-log.mjs";

const TIMEOUT_MS = 30000;
const MAX_ATTACH_BYTES = 20 * 1024 * 1024;
const picked = new Set();

export const rememberPicked = (file) => picked.add(path.resolve(file));

function kitFor(acc) {
  if (acc.brandId) {
    try { return kits.get(acc.brandId); }
    catch (e) {

      if (kits.exists(acc.brandId)) throw new Error(`${e.message} Fix it or choose another brand kit in Settings before sending.`);
    }
  }
  return { id: "", ...cleanKit({ name: acc.name, senderName: acc.name, links: [{ label: acc.email, url: `mailto:${acc.email}` }] }) };
}

export function written(draft, d) {
  const forwarded = d.body.indexOf("## Forwarded message");
  const carried = /^re\s*:/i.test(d.subject) || (forwarded >= 0 && /^fwd?\s*:/i.test(d.subject));
  return [carried ? "" : d.subject, d.title, forwarded >= 0 ? d.body.slice(0, forwarded) : d.body];
}

function draftText(d) {
  const format = FORMATS[d?.format] ? d.format : "letter";
  return {
    format,
    subject: String(d?.subject || "").trim().slice(0, 300),
    title: format === "poster" ? String(d?.title || "").slice(0, 300) : "",
    body: String(d?.body || "").slice(0, 100000),
  };
}

export function createOutgoing({ box, demo, demoAccount, draftStore = null }) {
  const account = (id) => (demo ? { ...demoAccount(), password: "" } : accounts.connectionFor(id));
  const publicAccount = (id) => (demo ? demoAccount() : accounts.list().find((a) => a.id === id));

  function preview(accountId, draft) {
    const acc = publicAccount(accountId);
    if (!acc) throw new Error("That account no longer exists.");
    const kit = kitFor(acc);
    const d = draftText(draft);

    const ready = Boolean(kit.id && browserCopyReady(kit));
    const copyId = ready ? (isCopyId(draft?.copyId) ? draft.copyId : newCopyId()) : "";
    const browserUrl = ready ? copyUrl(kit, copyId) : "";
    const image = kit.id ? kits.imageResolver(kit, "preview") : () => null;
    return { ...renderMail({ kit, ...d, image, browserUrl }), kitName: kit.name, browserCopy: ready, copyId, browserUrl, leftovers: leftovers(...written(draft, d)) };
  }

  function problems(draft) {
    const d = draftText(draft);
    const out = [];
    try { cleanRecipients(draft, addressparser); } catch (e) { out.push(e.message); }
    if (!d.subject) out.push("The subject is empty.");
    if (!d.body.trim()) out.push("The mail has no writing.");
    const left = leftovers(...written(draft, d));
    if (left.length) out.push(`Still to write: ${left.join("  ")}`);
    return out;
  }

  function attachmentsOf(draft) {
    const files = (Array.isArray(draft?.files) ? draft.files : []).map((f) => path.resolve(String(f)));
    let total = 0;
    return files.map((file) => {
      if (!picked.has(file)) throw new Error("An attached file was not chosen in this window. Attach it again.");
      let stat;
      try { stat = fs.statSync(file); }
      catch { throw new Error(`The attached file "${path.basename(file)}" could not be read. Remove it or attach it again.`); }
      total += stat.size;
      if (total > MAX_ATTACH_BYTES) throw new Error("The attached files are larger than 20 MB together. Share big files as a link instead.");
      return { filename: path.basename(file), path: file };
    });
  }

  async function makeBrowserCopy(kit, d, date, id) {
    const url = copyUrl(kit, id);
    const image = kits.imageResolver(kit, kit.assetBaseUrl ? "online" : "preview");
    const { html } = renderMail({ kit, ...d, date, image, web: true });
    await uploadCopy(kit, kits.secretFor(kit.id), id, html);
    return url;
  }

  async function send(accountId, draft, { test = false, skipCopy = false } = {}) {
    const acc = await account(accountId);
    const kit = kitFor(acc);
    const d = draftText(draft);
    const issues = problems(test ? { ...draft, to: acc.email, cc: "", bcc: "" } : draft);
    if (issues.length) throw new Error(issues.join(" "));
    const rcpt = test ? { to: [{ name: acc.name, address: acc.email }], cc: [], bcc: [] } : cleanRecipients(draft, addressparser);
    const files = attachmentsOf(draft);
    const date = new Date();

    let browserUrl = "";
    if (!test && !skipCopy && kit.id && browserCopyReady(kit)) {
      const id = isCopyId(draft?.copyId) ? draft.copyId : newCopyId(date);
      try { browserUrl = await makeBrowserCopy(kit, d, date, id); }
      catch (e) { const err = new Error(`${e.message} The mail was not sent.`); err.code = "COPY_FAILED"; throw err; }
    }

    const mode = kit.assetBaseUrl ? "online" : "attached";
    const image = kit.id ? kits.imageResolver(kit, mode) : () => null;
    const { html, text } = renderMail({ kit, ...d, date, image, browserUrl });
    const domain = acc.email.split("@")[1];
    const inReplyTo = test ? "" : cleanIds(draft?.inReplyTo);
    const references = test ? "" : cleanIds(draft?.references);
    const message = {
      from: { name: acc.name, address: acc.email },
      to: rcpt.to, cc: rcpt.cc,
      subject: test ? `[TEST] ${d.subject}` : d.subject,
      html, text, date,
      messageId: `<${crypto.randomBytes(12).toString("hex")}@${domain}>`,
      ...(inReplyTo ? { inReplyTo } : {}),
      ...(references ? { references } : {}),
      attachments: [...(kit.id && mode === "attached" ? kits.imageAttachments(kit) : []), ...files],
    };
    const raw = await new MailComposer(message).compile().build();
    const all = [...rcpt.to, ...rcpt.cc, ...rcpt.bcc].map((r) => r.address);

    if (!demo) {
      const transport = nodemailer.createTransport({
        host: acc.smtp.host, port: acc.smtp.port, secure: acc.smtp.secure, requireTLS: !acc.smtp.secure,
        auth: smtpAuth(acc),
        connectionTimeout: TIMEOUT_MS, greetingTimeout: TIMEOUT_MS, socketTimeout: TIMEOUT_MS,
      });
      try { await transport.sendMail({ envelope: { from: acc.email, to: all }, raw }); }
      catch (e) { throw new Error(`Not sent. ${plain(e)}`); }
      finally { transport.close(); }
    }

    if (!test) {
      const localId = typeof draft?.localId === "string" ? draft.localId.slice(0, 64) : "";
      const draftId = isDraftId(draft?.draftId) ? draft.draftId : "";
      const copyId = isCopyId(draft?.copyId) ? draft.copyId : "";
      logSent({
        when: date.toISOString(), account: acc.email, to: rcpt.to.map((r) => r.address), cc: rcpt.cc.map((r) => r.address), bcc: rcpt.bcc.map((r) => r.address), subject: d.subject, browserUrl,

        draftId, copyId, localId,
      });
      draftStore?.()?.clearIf?.({ localId, draftId, copyId });
    }
    let savedIn = "", warning = "";
    if (!test) {
      let sentRaw = raw;
      if (rcpt.bcc.length) {
        const sentMail = new MailComposer({ ...message, bcc: rcpt.bcc }).compile();
        sentMail.keepBcc = true;
        sentRaw = await sentMail.build();
      }
      try { savedIn = await box.appendSent(accountId, sentRaw); }
      catch (e) { warning = `The mail was sent, but a copy could not be put in Sent (${e.message}).`; }
      if (isDraftId(draft?.draftId)) {
        try { await removeDraft(accountId, draft.draftId); }
        catch (e) {
          const note = `The draft could not be removed from Drafts (${e.message}).`;
          warning = warning ? `${warning} ${note}` : `The mail was sent, but ${note.toLowerCase()}`;
        }
      }
    }
    return { to: all, browserUrl, savedIn, warning, messageId: message.messageId };
  }

  async function saveDraft(accountId, draft) {
    const acc = publicAccount(accountId);
    if (!acc) throw new Error("That account no longer exists.");
    const draftId = isDraftId(draft?.draftId) ? draft.draftId : newDraftId(acc.email);
    if (demo) return { draftId, savedIn: "Drafts" };
    const savedIn = await box.saveDraft(accountId, await draftRaw(acc, draft, draftId), draftId);
    return { draftId, savedIn };
  }

  async function removeDraft(accountId, draftId) {
    if (demo || !isDraftId(draftId)) return false;
    return box.removeDraft(accountId, draftId);
  }

  return { preview, problems, send, saveDraft, removeDraft };
}

function logSent(entry) {
  try { appendSentLog(path.join(app.getPath("userData"), "sent-log.json"), entry); } catch {   }
}
