import fs from "node:fs";
import path from "node:path";

function parse(text, isValid) {
  const value = JSON.parse(text);
  if (!isValid(value)) throw new SyntaxError("not the expected shape");
  return value;
}

export function readJson(file, isValid = () => true) {
  let text;
  try { text = fs.readFileSync(file, "utf8"); }
  catch (e) { if (e.code === "ENOENT") return null; throw e; }
  try { return parse(text, isValid); }
  catch {
    try { fs.copyFileSync(file, `${file}.broken`, fs.constants.COPYFILE_EXCL); } catch {   }
    try { return parse(fs.readFileSync(`${file}.bak`, "utf8"), isValid); } catch { return null; }
  }
}

export function writeJson(file, value, isValid = () => true) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  try { parse(fs.readFileSync(file, "utf8"), isValid); fs.copyFileSync(file, `${file}.bak`); } catch {   }
  const tmp = `${file}.tmp`;
  const fd = fs.openSync(tmp, "w");
  try { fs.writeFileSync(fd, JSON.stringify(value, null, 2)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  fs.renameSync(tmp, file);
}
