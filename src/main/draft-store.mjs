import fs from "node:fs";
import path from "node:path";

const MAX_DRAFT_BYTES = 2 * 1024 * 1024;

export function wasSent(draft, sentLog) {
  if (!draft || !Array.isArray(sentLog)) return false;
  const ids = [draft.draftId, draft.copyId, draft.localId].filter((x) => typeof x === "string" && x);
  if (!ids.length) return false;
  return sentLog.some((e) => ids.includes(e?.draftId) || ids.includes(e?.copyId) || ids.includes(e?.localId) || (draft.copyId && String(e?.browserUrl || "").includes(`/${draft.copyId}/`)));
}

export function createDraftStore(dir) {
  const file = path.join(dir, "draft-in-progress.json");
  const readLog = () => { try { return JSON.parse(fs.readFileSync(path.join(dir, "sent-log.json"), "utf8")); } catch { return []; } };

  function keep(draft) {
    if (!draft || typeof draft !== "object") { fs.rmSync(file, { force: true }); return true; }
    const text = JSON.stringify(draft);
    if (text.length > MAX_DRAFT_BYTES) throw new Error("This draft is too large to keep.");
    fs.writeFileSync(`${file}.tmp`, text);
    fs.renameSync(`${file}.tmp`, file);
    return true;
  }

  function clearIf({ localId = "", draftId = "", copyId = "" } = {}) {
    try {
      const cur = JSON.parse(fs.readFileSync(file, "utf8"));
      if (!cur || typeof cur !== "object") return;
      if ((localId && cur.localId === localId) || (draftId && cur.draftId === draftId) || (copyId && cur.copyId === copyId)) {
        fs.rmSync(file, { force: true });
      }
    } catch {   }
  }

  function read(legacy) {
    let draft = null;
    try { draft = JSON.parse(fs.readFileSync(file, "utf8")); } catch { draft = legacy && typeof legacy === "object" ? legacy : null; }
    if (!draft || typeof draft !== "object") return null;
    if (wasSent(draft, readLog())) { fs.rmSync(file, { force: true }); return null; }
    if (draft === legacy) keep(draft);
    return draft;
  }

  return { keep, read, clearIf };
}
