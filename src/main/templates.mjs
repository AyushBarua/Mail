import path from "node:path";
import crypto from "node:crypto";
import { FORMATS } from "./compose.mjs";
import { readJson, writeJson } from "./safe-json.mjs";

export const SEED = [
  { id: "letter", name: "Letter", format: "letter", title: "", subject: "", body: "Hello [Name],\n\n[Your message.]\n\nRegards," },
  {
    id: "application", name: "Application", format: "poster", title: "[Role] / application", subject: "Application: [Role]",
    body: "Hello [Name],\n\nI am applying for the [role] position at [company]. [Why this team or this role, in one or two sentences.]\n\nThank you for your time. I would be glad to talk through any of the work.\n\nRegards,",
  },
  {
    id: "follow-up", name: "Follow-up", format: "poster", title: "Following up / on [role]", subject: "Following up: [Role]",
    body: "Hello [Name],\n\nI am following up on my application for the [role] position at [company], sent on [date]. I remain interested and can send anything else you need.\n\nThank you for your time.\n\nRegards,",
  },
  {
    id: "thank-you", name: "Thank you", format: "poster", title: "Thank you / for your time", subject: "Thank you",
    body: "Hello [Name],\n\nThank you for the interview on [date]. [One specific thing you learned or liked.]\n\nI am still very interested in the role. Please tell me if there is anything else I can send.\n\nRegards,",
  },
];

export function cleanTemplate(t) {
  const name = String(t?.name || "").trim().slice(0, 60);
  if (!name) throw new Error("Give the template a name.");
  return {
    id: /^[a-z0-9-]{1,40}$/.test(t?.id || "") ? t.id : "",
    name,
    format: FORMATS[t?.format] ? t.format : "letter",
    title: String(t?.title || "").slice(0, 300),
    subject: String(t?.subject || "").slice(0, 300),
    body: String(t?.body || "").slice(0, 100000),
  };
}

export function createTemplates(dir) {
  const file = path.join(dir, "templates.json");
  const read = () => readJson(file, Array.isArray);
  const write = (list) => { writeJson(file, list, Array.isArray); return list; };
  const list = () => read() ?? write(SEED.map((t) => ({ ...t })));

  function save(t) {
    const clean = cleanTemplate(t);
    const all = list();
    const i = clean.id ? all.findIndex((x) => x.id === clean.id) : -1;
    const next = { ...clean, id: i >= 0 ? clean.id : crypto.randomBytes(4).toString("hex") };
    write(i >= 0 ? all.map((x, k) => (k === i ? next : x)) : [...all, next]);
    return next;
  }

  function remove(id) {
    write(list().filter((x) => x.id !== id));
    return true;
  }

  return { list, save, remove };
}
