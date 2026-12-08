import fs from "node:fs";
import path from "node:path";

const RETRY_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);
const RENAME_DELAYS = [10, 25, 50, 100, 200];

function sleepSync(ms) {
  if (ms <= 0) return;
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    const end = Date.now() + ms;
    while (Date.now() < end) {   }
  }
}

export function renameWithRetry(tmp, file, { rename = fs.renameSync, rm = (p) => fs.rmSync(p, { force: true }), sleep = sleepSync, delays = RENAME_DELAYS } = {}) {
  for (let attempt = 0; ; attempt++) {
    try {
      rename(tmp, file);
      return;
    } catch (e) {
      if (!RETRY_CODES.has(e?.code) || attempt >= delays.length) {
        try { rm(tmp); } catch {   }
        throw e;
      }
      sleep(delays[attempt]);
    }
  }
}

function parse(text, isValid) {
  const value = JSON.parse(text);
  if (!isValid(value)) throw new SyntaxError("not the expected shape");
  return value;
}

export function readJson(file, isValid = () => true) {
  let text;
  try { text = fs.readFileSync(file, "utf8"); }
  catch (e) {
    if (e.code === "ENOENT") {
      try { return parse(fs.readFileSync(`${file}.bak`, "utf8"), isValid); } catch { return null; }
    }
    throw e;
  }
  try { return parse(text, isValid); }
  catch {
    try { fs.copyFileSync(file, `${file}.broken`, fs.constants.COPYFILE_EXCL); } catch {   }
    try { return parse(fs.readFileSync(`${file}.bak`, "utf8"), isValid); } catch { return null; }
  }
}

export function writeJson(file, value, isValid = () => true, renameOpts) {
  const json = JSON.stringify(value, null, 2);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  try { parse(fs.readFileSync(file, "utf8"), isValid); fs.copyFileSync(file, `${file}.bak`); } catch {   }
  const tmp = `${file}.${process.pid}.tmp`;
  const fd = fs.openSync(tmp, "w");
  try {
    fs.writeFileSync(fd, json);
    fs.fsyncSync(fd);
  } catch (e) {
    try { fs.closeSync(fd); } catch {   }
    try { fs.rmSync(tmp, { force: true }); } catch {   }
    throw e;
  }
  fs.closeSync(fd);
  renameWithRetry(tmp, file, renameOpts);
}
