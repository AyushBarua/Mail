const PLAIN_NAME = /^[\p{L}\p{M}\p{N} '_-]*$/u;

export function formatAddress(person) {
  const addr = String(person?.address || "").trim();
  if (!addr) return "";
  const name = String(person?.name || "").replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
  if (!name) return addr;
  const shown = PLAIN_NAME.test(name) ? name : `"${name.replace(/\\/g, "\\\\").replace(/"/g, "\\\"")}"`;
  return `${shown} <${addr}>`;
}
