import { frustumPlanes, boxVisible, boxDistance } from '../native/frustum.js';
export function selectTerrain(world, camera, viewProj, range0 = 640, limit = 4096, leaf = 128) {
  const planes = viewProj ? frustumPlanes(viewProj) : null,
    out = [],
    range = { min: 0, max: 0 };
  function box(x, z, size) {
    world.rangeOf(x, z, size, range);
    return [x, range.min - 1, z, x + size, range.max + 1, z + size];
  }
  const visible = b => !planes || boxVisible(planes, ...b);
  const dist = b => boxDistance(camera, ...b);
  function emit(x, z, s, l) {
    if (out.length < limit * 4) out.push(x, z, s, l);
  }
  function select(x, z, s, l) {
    const b = box(x, z, s);
    if (!visible(b)) return;
    const h = s / 2,
      threshold = range0 * 2 ** (l - 1);
    const split = l > 0 && dist(b) < threshold;
    for (let c = 0; c < 4; c++) {
      const a = x + (c & 1) * h,
        bz = z + (c >> 1) * h,
        cb = box(a, bz, h);
      if (!visible(cb)) continue;
      if (split && dist(cb) < threshold) select(a, bz, h, l - 1);
      else emit(a, bz, h, l);
    }
  }
  select(-world.size / 2, -world.size / 2, world.size, Math.round(Math.log2(world.size / leaf)));
  return new Float32Array(out);
}
export function terrainMesh() {
  const verts = [],
    idx = [];
  for (let j = 0; j <= 16; j++) for (let i = 0; i <= 16; i++) verts.push(i, j);
  for (let j = 0; j < 16; j++)
    for (let i = 0; i < 16; i++) {
      let a = j * 17 + i,
        b = a + 1,
        c = a + 17,
        d = c + 1;
      if ((i + j) & 1) idx.push(a, c, b, b, c, d);
      else idx.push(a, c, d, a, d, b);
    }
  return { vertices: new Float32Array(verts), indices: new Uint16Array(idx) };
}
