const SNIPPET_BEFORE = 50;
const SNIPPET_LENGTH = 140;

export function wholeWords(queryTerms, terms) {
  const found = new Set(terms);
  return queryTerms.length > 0 && queryTerms.every((q) => found.has(q) || found.has(`${q}s`) || found.has(`${q}es`));
}

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const startsWord = (text, term) => new RegExp(`(^|[^\\p{L}\\p{N}])${escape(term)}`, "iu").test(text);

export function whyLine(m, match, text = "") {
  const terms = Object.keys(match || {});
  if (!terms.length) return null;
  const fields = new Set(Object.values(match).flat());
  if (terms.every((t) => match[t].includes("subject"))) return null;
  if (fields.has("people")) {
    for (const [label, list] of [["From", m.from], ["To", m.to], ["Cc", m.cc]]) {
      const p = (list || []).find((x) => terms.some((t) => startsWord(`${x.name || ""} ${x.address || ""}`, t)));
      if (p) return { label, text: p.name ? `${p.name} <${p.address}>` : p.address, terms };
    }
  }
  if (fields.has("text") && text) {
    const flat = String(text).replace(/\s+/g, " ");
    const hit = new RegExp(`(^|[^\\p{L}\\p{N}])(${terms.map(escape).join("|")})`, "iu").exec(flat);
    if (hit) {
      const at = hit.index + hit[1].length;
      const matchEnd = at + hit[2].length;
      let start = Math.max(0, at - SNIPPET_BEFORE);
      if (start > 0) {
        const nextSpace = flat.indexOf(" ", start);

        if (nextSpace !== -1 && nextSpace + 1 <= at) start = nextSpace + 1;
      }
      const end = Math.max(start + SNIPPET_LENGTH, matchEnd);
      let piece = flat.slice(start, end);
      const cut = end < flat.length;
      if (cut) {
        const lastSpace = piece.lastIndexOf(" ");

        if (lastSpace > 0 && start + lastSpace >= matchEnd) piece = piece.slice(0, lastSpace);
      }
      return { label: "", text: `${start > 0 ? "..." : ""}${piece.trim()}${cut ? "..." : ""}`, terms };
    }
  }
  return null;
}
