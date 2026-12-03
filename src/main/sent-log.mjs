import fs from "node:fs";

export function appendSentLog(file, entry, max = 1000) {
  let list = [];
  try {
    list = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!Array.isArray(list)) throw Object.assign(new Error("not a list"), { code: "EBROKEN" });
  } catch (e) {
    if (e.code !== "ENOENT" && fs.existsSync(file)) fs.renameSync(file, file.replace(/\.json$/, `.broken-${Date.now()}.json`));
    list = [];
  }
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify([...list, entry].slice(-max), null, 2));
  fs.renameSync(tmp, file);
}
