// Exact source/DAG cuts, not approximated replacement trees. Versioned little-endian binary.
const MAGIC = 0x31525456; // VTR1
const CUTS = ['full', 'mid', 'bake'],
  PARTS = ['bark', 'leaves'],
  FIELDS = ['pos', 'nrm', 'uv', 'idx'];
export function encodeTreePack(models) {
  const arrays = [];
  for (const model of models) {
    if (!model) throw Error('Missing tree variant');
    for (const cut of CUTS)
      for (const part of PARTS) for (const field of FIELDS) arrays.push(model[cut][part][field]);
  }
  const size = 8 + arrays.reduce((n, a) => n + 4 + a.byteLength, 0),
    raw = new ArrayBuffer(size),
    d = new DataView(raw);
  d.setUint32(0, MAGIC, true);
  d.setUint32(4, models.length, true);
  let p = 8;
  for (const a of arrays) {
    d.setUint32(p, a.length, true);
    p += 4;
    new Uint8Array(raw, p, a.byteLength).set(new Uint8Array(a.buffer, a.byteOffset, a.byteLength));
    p += a.byteLength;
  }
  return raw;
}
export function decodeTreePack(raw, count = 6) {
  const d = new DataView(raw);
  if (raw.byteLength < 8 || d.getUint32(0, true) !== MAGIC || d.getUint32(4, true) !== count)
    throw Error('Invalid tree pack');
  let o = 8;
  const out = [];
  for (let i = 0; i < count; i++) {
    const model = {};
    for (const cut of CUTS) {
      model[cut] = {};
      for (const part of PARTS) {
        const a = {};
        for (const field of FIELDS) {
          if (o + 4 > raw.byteLength) throw Error('Truncated tree pack');
          const n = d.getUint32(o, true);
          o += 4;
          if (n > (raw.byteLength - o) / 4) throw Error('Truncated tree buffer');
          a[field] = new (field === 'idx' ? Uint32Array : Float32Array)(raw, o, n);
          o += n * 4;
        }
        if (
          a.pos.length % 3 ||
          a.nrm.length !== a.pos.length ||
          a.uv.length !== (a.pos.length / 3) * 2 ||
          a.idx.length % 3
        )
          throw Error('Tree geometry is malformed');
        model[cut][part] = a;
      }
    }
    out.push(model);
  }
  if (o !== raw.byteLength) throw Error('Unexpected trailing tree data');
  return out;
}
export async function readTreePack(url) {
  const r = await fetch(url);
  if (!r.ok || r.headers.get('content-type')?.includes('text/html')) return null;
  return decodeTreePack(await r.arrayBuffer());
}
export function downloadTreePack(models) {
  const b = new Blob([encodeTreePack(models)], { type: 'application/octet-stream' }),
    url = URL.createObjectURL(b),
    a = document.createElement('a');
  a.href = url;
  a.download = 'trees.vtr';
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
