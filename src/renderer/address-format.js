const PLAIN_NAME = /^[\p{L}\p{M}\p{N} '_-]*$/u;

export function formatAddress(person) {
  const name = String(person?.name || "").replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
  if (!name) return person.address;
  const shown = PLAIN_NAME.test(name) ? name : `"${name.replace(/\\/g, "\\\\").replace(/"/g, "\\\"")}"`;
  return `${shown} <${person.address}>`;
}
