const breathe = () => new Promise((resolve) => setImmediate(resolve));

export async function fillIndex(folders, { readBody, addSummaries, indexOne, hasText = () => false }) {
  let done = 0;
  for (const { acc, folder, items, bodies } of folders) {
    addSummaries(acc, folder, items || []);
    for (const uid of bodies) {
      if (hasText(acc, folder, uid)) continue;
      const raw = readBody(acc, folder, uid);
      if (raw) {
        try { await indexOne(acc, folder, uid, raw); done++; } catch {   }
      }
      await breathe();
    }
  }
  return done;
}
