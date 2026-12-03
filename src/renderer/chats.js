export function personOf(m, own) {
  const me = String(own || "").toLowerCase();
  const from = m.from?.[0]?.address || "";
  if (from && from !== me) return from;
  const to = [...(m.to || []), ...(m.cc || [])].map((p) => p.address).find((a) => a && a !== me);
  return to || me || from;
}

export function groupByPerson(threads, own) {
  const seen = new Set();
  const chats = new Map();
  for (const m of threads.flatMap((t) => t.messages)) {
    const once = m.messageId || m.key;
    if (seen.has(once)) continue;
    seen.add(once);
    const person = personOf(m, own);
    if (!chats.has(person)) chats.set(person, []);
    chats.get(person).push(m);
  }
  const time = (m) => Date.parse(m.date) || 0;
  return [...chats.entries()]
    .map(([person, list]) => {
      const messages = [...list].sort((a, b) => time(a) - time(b));
      const last = messages[messages.length - 1];
      return {
        id: `chat:${person}`,
        person,
        subject: last.subject || "",
        messages,
        latest: last.date,
        unread: messages.filter((m) => !m.seen).length,
      };
    })
    .sort((a, b) => (Date.parse(b.latest) || 0) - (Date.parse(a.latest) || 0));
}

export function chatKind(t, own) {
  const me = String(own || "").toLowerCase();
  if (t.messages.some((m) => m.from?.some((p) => p.address === me))) return "person";
  return t.messages[t.messages.length - 1]?.kind || "person";
}
