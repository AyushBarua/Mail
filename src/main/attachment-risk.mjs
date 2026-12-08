import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";

const PROGRAM = new Set(("exe msi msix msixbundle appx appxbundle appref-ms scr com pif bat cmd ps1 psm1 psd1 vbs vbe js jse mjs cjs " +
  "wsf wsh wsc hta lnk url udl scf iso img vhd vhdx cpl reg jar inf msc msp gadget application chm sct xll dll sys ocx " +
  "settingcontent-ms library-ms search-ms jnlp xbap appinstaller diagcab ps1xml psc1 ws vb py pyw sh pl rb one mdb " +
  "accdb ade adp mde bas shs shb iqy slk wim dmg rdp search-connector-ms theme themepack deskthemepack msu cer crt der " +
  "website ins isp mst vsto hlp msh msh1 msh2 mshxml msh1xml msh2xml ps2").split(" "));
const MACRO = new Set("docm dotm xlsm xltm xlam xlsb xla xlw pptm potm ppam ppa ppsm sldm doc dot xls xlt ppt pot pps pub vsdm vstm accde wbk rtf".split(" "));
const ARCHIVE = new Set("zip rar 7z tar gz tgz bz2 xz cab arj lzh ace z zipx zst lz lzma tbz2 txz".split(" "));
const PAGE = new Set("html htm xhtml xht shtml mht mhtml svg svgz eml".split(" "));

const LOOKS_HARMLESS = new Set(("pdf doc docx xls xlsx ppt pptx txt rtf csv jpg jpeg png gif bmp webp heic mp3 mp4 mov wav " +
  "zip rar 7z html htm odt ods").split(" "));

const LABEL = {
  program: "Program, can harm this computer",
  macro: "Office file that can run macros",
  archive: "Compressed folder, what is inside is not checked",
  page: "Web page, can imitate a sign-in page",
  safe: "",
};

const HIDDEN_SET = "\\u00AD\\u061C\\u180E\\u200B-\\u200F\\u202A-\\u202E\\u2060-\\u2064\\u2066-\\u2069\\uFEFF\\u115F\\u1160\\u17B4\\u17B5\\u2800\\u3164\\uFFA0";
const HIDDEN_LETTERS = new RegExp(`[${HIDDEN_SET}]`);
const HIDDEN_LETTERS_ALL = new RegExp(`[${HIDDEN_SET}]`, "g");
const CONTROL = /[\x00-\x1f\x7f]/;
const CONTROL_ALL = /[\x00-\x1f\x7f]/g;
const WINDOWS_RESERVED = /^(con|conin\$|conout\$|prn|aux|nul|com[0-9\u00B9\u00B2\u00B3]|lpt[0-9\u00B9\u00B2\u00B3])\s*(\.|$)/i;
const MAX_NAME = 180;
const MAX_ENDING = 20;

const extOf = (name) => {
  const i = name.lastIndexOf(".");
  return i >= 0 ? name.slice(i + 1).trim().toLowerCase() : "";
};

const HTML_HEAD = /^<(?:!doctype\s+html\b|html\b|head\b|body\b|script\b|svg\b)/i;

export function magicRisk(head) {
  if (!head || head.length < 2) return null;
  if (head[0] === 0x4d && head[1] === 0x5a) return { group: "program", kind: "Windows program" };
  if (head.length >= 4 && head[0] === 0x7f && head[1] === 0x45 && head[2] === 0x4c && head[3] === 0x46) return { group: "program", kind: "program" };
  if (head.length >= 4 && head[0] === 0x4c && head[1] === 0 && head[2] === 0 && head[3] === 0) return { group: "program", kind: "Windows shortcut" };
  if (head.length >= 4 && head[0] === 0xd0 && head[1] === 0xcf && head[2] === 0x11 && head[3] === 0xe0) return { group: "macro", kind: "Office/OLE file" };
  const text = Buffer.from(head).toString("utf8").replace(/^\uFEFF/, "").trimStart();
  if (HTML_HEAD.test(text)) return { group: "page", kind: "web page" };
  return null;
}

const DOUBLE_EXT_NOUN = { program: "program", macro: "macro-enabled file", page: "web page" };

export function riskOf(file, head) {
  const name = String(file?.filename || "attachment");

  const saved = safeFileName(name);
  const ext = extOf(saved);
  let group = PROGRAM.has(ext) ? "program" : MACRO.has(ext) ? "macro" : ARCHIVE.has(ext) ? "archive" : PAGE.has(ext) ? "page" : "safe";
  let trick = null;

  const parts = saved.split(".");

  const inner = parts.slice(1, -1).map((p) => p.toLowerCase().replace(/[^a-z0-9]/g, "")).find((p) => LOOKS_HARMLESS.has(p)) || "";
  const isDangerous = group === "program" || group === "macro" || group === "page";
  const isDoubleExtTrick = isDangerous && LOOKS_HARMLESS.has(inner) && inner !== ext && !(group === "page" && PAGE.has(inner));
  const magic = magicRisk(head);
  if (HIDDEN_LETTERS.test(name) || CONTROL.test(name)) trick = "has hidden letters in its name, so its real ending is not the one you see";
  else if (isDangerous && /\s{3,}\.[^.]+$/.test(saved)) trick = "hides its real ending behind a row of spaces";
  else if (isDoubleExtTrick) trick = `looks like a .${inner} file but is really a .${ext} ${DOUBLE_EXT_NOUN[group]}`;
  else if (isDangerous && name.length > MAX_NAME && extOf(name.trim()) !== ext) trick = "has a name so long that cutting it changes its ending";
  else if (/[.\s]$/.test(name)) trick = "ends in dots or spaces that Windows drops, which hides its real ending";
  if (magic?.group === "program" && group !== "program") {
    trick = trick || `is really a ${magic.kind}, not a .${ext || "plain"} file`;
    group = "program";
  } else if ((magic?.group === "macro" || magic?.group === "page") && group === "safe") {
    trick = trick || `is really a ${magic.kind}, not a .${ext || "plain"} file`;
    group = magic.group;
  }
  return { name, group, label: LABEL[group], trick };
}

export function saveAlert(risk, sender) {

  const clean = safeFileName(risk.name);
  const shown = clean.length > 80 ? `${clean.slice(0, 50)}...${clean.slice(-25)}` : clean;
  if (risk.trick) return `"${shown}" ${risk.trick}. Files named like this are made to fool people into opening them.\n\nSave it anyway?`;
  if (risk.group === "safe") return null;
  const desc = `${risk.label.charAt(0).toLowerCase()}${risk.label.slice(1)}`;
  if (sender === "pass") {
    if (risk.group === "program" || risk.group === "macro") {
      return `"${shown}" is a ${desc}. Even from a verified sender, only save it if you were expecting it.\n\nSave it anyway?`;
    }
    return null;
  }
  const who = sender === "fail"
    ? "The sender of this mail did not pass the check that proves who sent it"
    : "The sender of this mail could not be verified";
  return `${who}, and "${shown}" is a ${desc}.\n\nOnly save it if you were expecting it. Save it anyway?`;
}

export function safeFileName(raw) {
  let name = String(raw || "").replace(HIDDEN_LETTERS_ALL, "").replace(CONTROL_ALL, "").replace(/[\\/:*?"<>|]/g, "_");
  name = name.trim().replace(/[.\s]+$/, "");
  if (!name.replace(/\./g, "")) return "attachment";
  if (WINDOWS_RESERVED.test(name)) name = `_${name}`;
  if (name.length > MAX_NAME) {
    const ext = path.extname(name);

    name = ext.length <= MAX_ENDING ? name.slice(0, MAX_NAME - ext.length) + ext : name.slice(0, MAX_NAME);
  }
  return name;
}

export async function markFromInternet(file) {
  if (process.platform !== "win32") return false;
  await fs.promises.writeFile(`${file}:Zone.Identifier`, "[ZoneTransfer]\r\nZoneId=3\r\n");
  return true;
}

export function findScanner() {
  if (process.platform !== "win32") return null;
  const platform = path.join(process.env.ProgramData || "C:\\ProgramData", "Microsoft", "Windows Defender", "Platform");
  try {
    const versions = fs.readdirSync(platform).filter((v) => /^\d/.test(v))
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    for (const v of versions.reverse()) {
      const exe = path.join(platform, v, "MpCmdRun.exe");
      if (fs.existsSync(exe)) return exe;
    }
  } catch {   }
  const fallback = path.join(process.env.ProgramFiles || "C:\\Program Files", "Windows Defender", "MpCmdRun.exe");
  return fs.existsSync(fallback) ? fallback : null;
}

const SCAN_TIMEOUT_MS = 120000;

const runProgram = (exe, args) => new Promise((resolve, reject) => {
  execFile(exe, args, { timeout: SCAN_TIMEOUT_MS, windowsHide: true }, (err) => {
    if (!err) return resolve({ code: 0 });
    if (typeof err.code === "number") return resolve({ code: err.code });
    reject(err);
  });
});

export async function scanFile(file, { run = runProgram, scanner = findScanner() } = {}) {
  if (!scanner) return "not-scanned";
  try {
    const { code } = await run(scanner, ["-Scan", "-ScanType", "3", "-File", file, "-DisableRemediation"]);
    return code === 0 ? "clean" : code === 2 ? "threat" : "not-scanned";
  } catch {
    return "not-scanned";
  }
}
