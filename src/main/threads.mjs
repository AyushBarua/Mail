const PREFIX = /^\s*((re|fw|fwd|aw|sv|wg)(\[\d+\])?\s*:\s*)+/i;

export function normalizeSubject(subject) {
  return String(subject || "").replace(PREFIX, "").replace(/\s+/g, " ").trim().toLowerCase();
}

export function parseIds(value) {
  const found = String(value || "").match(/<[^<>\s]+>/g) || [];
  return [...new Set(found)];
}

const isReply = (subject) => PREFIX.test(String(subject || ""));

export function groupThreads(messages) {
  const parent = new Map();
  const find = (x) => {
    let r = x;
    while (parent.get(r) !== r) r = parent.get(r);
    let c = x;
    while (parent.get(c) !== r) { const n = parent.get(c); parent.set(c, r); c = n; }
    return r;
  };
  const add = (x) => { if (!parent.has(x)) parent.set(x, x); };
  const join = (a, b) => { add(a); add(b); const ra = find(a), rb = find(b); if (ra !== rb) parent.set(ra, rb); };

  for (const m of messages) {
    const node = `m:${m.key}`;
    add(node);
    if (m.messageId) join(node, `id:${m.messageId}`);
    if (m.inReplyTo) join(node, `id:${m.inReplyTo}`);
    for (const r of m.references || []) join(node, `id:${r}`);
  }

  const bySubject = new Map();
  for (const m of messages) {
    const s = normalizeSubject(m.subject);
    if (s && !bySubject.has(s)) bySubject.set(s, `m:${m.key}`);
  }
  for (const m of messages) {
    if (m.inReplyTo || m.references?.length || !isReply(m.subject)) continue;
    const other = bySubject.get(normalizeSubject(m.subject));
    if (other) join(`m:${m.key}`, other);
  }

  const groups = new Map();
  for (const m of messages) {
    const root = find(`m:${m.key}`);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root).push(m);
  }
  const time = (m) => Date.parse(m.date) || 0;
  return [...groups.values()]
    .map((list) => {
      const sorted = [...list].sort((a, b) => time(a) - time(b));
      const last = sorted[sorted.length - 1];
      return {
        id: sorted[0].key,
        subject: sorted[0].subject || last.subject || "",
        messages: sorted,
        latest: last.date,
        unread: sorted.filter((m) => !m.seen).length,
      };
    })
    .sort((a, b) => (Date.parse(b.latest) || 0) - (Date.parse(a.latest) || 0));
}

export function withSentMail(inboxItems, sentItems) {
  const inInbox = new Set(inboxItems.map((m) => m.messageId).filter(Boolean));
  const extra = sentItems.filter((m) => !m.messageId || !inInbox.has(m.messageId));
  return groupThreads([...inboxItems, ...extra]);
}

export function threadIds(messages) {
  const ids = new Set();
  for (const m of messages) {
    if (m.messageId) ids.add(m.messageId);
    if (m.inReplyTo) ids.add(m.inReplyTo);
    for (const r of m.references || []) ids.add(r);
  }
  return [...ids];
}
