export function createAfterSave({ readBody, parse, steps }) {
  const waiting = [];
  const queued = new Set();
  let running = null;

  async function run() {
    while (waiting.length) {
      const { acc, folder, uid } = waiting.shift();
      const key = `${acc}|${folder}|${uid}`;
      try {
        const raw = readBody(acc, folder, uid);
        if (!raw) continue;
        let parsed;
        try { parsed = await parse(raw); } catch { continue; }
        for (const step of steps) {
          try { await step(acc, folder, uid, parsed); } catch {   }
        }
      } finally {
        queued.delete(key);
      }
      await new Promise((r) => setImmediate(r));
    }
  }

  return {

    add(acc, folder, uid) {
      const key = `${acc}|${folder}|${uid}`;
      if (queued.has(key)) return;
      queued.add(key);
      waiting.push({ acc, folder, uid });
      if (!running) running = run().finally(() => { running = null; });
    },

    idle: () => running || Promise.resolve(),
    get size() { return waiting.length; },
  };
}
