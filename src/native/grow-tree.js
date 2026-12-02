export function grow(variant, id, mask) {
  return new Promise((resolve, reject) => {
    const w = new Worker(new URL('./nanite/worker.ts', import.meta.url), { type: 'module' });
    w.onmessage = e => {
      w.terminate();
      e.data.error ? reject(Error(e.data.error)) : resolve(e.data);
    };
    w.onerror = e => {
      w.terminate();
      reject(Error(e.message || 'Nanite tree worker failed'));
    };
    w.postMessage({ variant, id, mask });
  });
}
