// Native static geometry. Rock source is the original Nanite Forest GLB.
import { parseGLB, readAccessor } from './vrm.js';
import { trs, transform } from './math.js';
const normalise = a => {
  const n = Math.hypot(...a) || 1;
  return a.map(x => x / n);
};
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const sub = (a, b) => a.map((v, i) => v - b[i]);
const dot = (a, b) => a.reduce((s, x, i) => s + x * b[i], 0);
const rot = (p, a) => [
  p[0] * Math.cos(a) - p[2] * Math.sin(a),
  p[1],
  p[0] * Math.sin(a) + p[2] * Math.cos(a)
];
function place(o, p) {
  const v = rot(p, o.yaw);
  return [v[0] + o.x, v[1] + o.y, v[2] + o.z];
}
export const LANDMARK_STRIDE = 12;
export function decodeRock(bytes) {
  const g = parseGLB(bytes),
    node = g.json.nodes.find(n => n.mesh !== undefined),
    prim = g.json.meshes[node.mesh].primitives[0],
    p = readAccessor(g, prim.attributes.POSITION),
    n = readAccessor(g, prim.attributes.NORMAL),
    uv = readAccessor(g, prim.attributes.TEXCOORD_0),
    indices = readAccessor(g, prim.indices);
  const transformMatrix = trs(node.translation, node.rotation, node.scale),
    normalMatrix = trs([0, 0, 0], node.rotation, [1, 1, 1]);
  const lo = [Infinity, Infinity, Infinity],
    hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < p.length; i += 3) {
    const v = transform(transformMatrix, p.subarray(i, i + 3)),
      nn = normalise(transform(normalMatrix, n.subarray(i, i + 3)));
    p.set(v, i);
    n.set(nn, i);
    v.forEach((a, k) => {
      lo[k] = Math.min(lo[k], a);
      hi[k] = Math.max(hi[k], a);
    });
  }
  const span = hi.map((v, i) => v - lo[i]);
  for (let i = 0; i < p.length; i += 3) {
    p[i] = (p[i] - (hi[0] + lo[0]) * 0.5) / span[0];
    p[i + 1] = (p[i + 1] - lo[1]) / span[1];
    p[i + 2] = (p[i + 2] - (hi[2] + lo[2]) * 0.5) / span[2];
    n.set(normalise([n[i] * span[0], n[i + 1] * span[1], n[i + 2] * span[2]]), i);
  }
  const image = g.json.images[0],
    view = g.json.bufferViews[image.bufferView],
    offset = view.byteOffset ?? 0;
  return { p, n, uv, indices, image: g.bin.slice(offset, offset + view.byteLength), mime: image.mimeType };
}
function addVertex(b, p, n, uv, tint, mat) {
  b.v.push(...p, ...n, ...uv, tint, mat, 0, 0);
  for (let k = 0; k < 3; k++) {
    b.lo[k] = Math.min(b.lo[k], p[k]);
    b.hi[k] = Math.max(b.hi[k], p[k]);
  }
}
function polygon(b, o, pts, center, tint = o.tint) {
  if (pts.length < 3) return;
  let n = normalise(cross(sub(pts[1], pts[0]), sub(pts[2], pts[0])));
  const mid = [0, 1, 2].map(k => pts.reduce((s, p) => s + p[k], 0) / pts.length);
  if (dot(n, sub(mid, center)) < 0) {
    pts = [...pts].reverse();
    n = n.map(x => -x);
  }
  const v0 = b.v.length / LANDMARK_STRIDE; // Face-local metre-scale UVs. A deterministic offset per stone avoids
  // identical material repeats while preserving all bevel geometry.
  const t = normalise(cross(Math.abs(n[1]) > 0.92 ? [0, 0, 1] : [0, 1, 0], n)),
    bt = cross(n, t);
  const offU = Math.sin(o.x * 12.9898 + o.z * 78.233 + o.y * 37.719) * 43758.5453,
    offV = Math.sin(o.x * 31.13 - o.z * 12.71 + o.y * 96.87) * 17389.143;
  for (const p of pts)
    addVertex(
      b,
      place(o, p),
      rot(n, o.yaw),
      [dot(p, t) / 1.3 + (offU - Math.floor(offU)), dot(p, bt) / 1.3 + (offV - Math.floor(offV))],
      tint,
      0
    );
  for (let j = 1; j < pts.length - 1; j++) b.i.push(v0, v0 + j, v0 + j + 1);
}
function rings(b, o, rows, center) {
  const n = rows[0].length;
  polygon(b, o, rows[0], center);
  for (let j = 0; j < rows.length - 1; j++)
    for (let i = 0; i < n; i++) {
      const k = (i + 1) % n;
      polygon(
        b,
        o,
        [rows[j][i], rows[j][k], rows[j + 1][k], rows[j + 1][i]],
        center,
        o.tint * (0.95 + 0.07 * Math.sin(i * 8.13 + j * 3.7))
      );
    }
  polygon(b, o, rows.at(-1), center);
}
function block(b, o) {
  const hx = o.sx / 2,
    hz = o.sz / 2,
    bevel = Math.min(0.11, hx * 0.24, hz * 0.24, o.sy * 0.22),
    center = [0, o.sy * 0.5, 0];
  const ring = (y, inset) => {
    const x = hx - inset,
      z = hz - inset,
      c = Math.min(bevel, x * 0.38, z * 0.38);
    return [
      [-x + c, y, -z],
      [x - c, y, -z],
      [x, y, -z + c],
      [x, y, z - c],
      [x - c, y, z],
      [-x + c, y, z],
      [-x, y, z - c],
      [-x, y, -z + c]
    ];
  };
  rings(
    b,
    o,
    [ring(0, bevel * 0.62), ring(bevel, 0), ring(o.sy - bevel, 0), ring(o.sy, bevel * 0.62)],
    center
  );
}
function column(b, o) {
  const ring = (y, scale) =>
    Array.from({ length: 12 }, (_, i) => {
      const a = (i * Math.PI) / 6;
      return [Math.cos(a) * o.sx * 0.5 * scale, y, Math.sin(a) * o.sz * 0.5 * scale];
    });
  rings(b, o, [ring(0, 0.86), ring(0.06, 1), ring(o.sy - 0.06, 0.98), ring(o.sy, 0.85)], [0, o.sy * 0.5, 0]);
}
function arch(b, o) {
  const a = o.a,
    c = o.b,
    xy = [
      [Math.cos(a) * o.inner, Math.sin(a) * o.inner],
      [Math.cos(a) * o.outer, Math.sin(a) * o.outer],
      [Math.cos(c) * o.outer, Math.sin(c) * o.outer],
      [Math.cos(c) * o.inner, Math.sin(c) * o.inner]
    ],
    center = [
      (Math.cos((a + c) / 2) * (o.outer + o.inner)) / 2,
      (Math.sin((a + c) / 2) * (o.outer + o.inner)) / 2,
      0
    ];
  const rows = [-o.sz / 2, o.sz / 2].map(z => xy.map(([x, y]) => [x, y, z]));
  rings(b, o, rows, center);
}
function rock(b, o, r) {
  const base = b.v.length / LANDMARK_STRIDE;
  for (let i = 0; i < r.p.length; i += 3) {
    const p = [r.p[i] * o.sx, r.p[i + 1] * o.sy, r.p[i + 2] * o.sz],
      n = normalise(rot([r.n[i] / o.sx, r.n[i + 1] / o.sy, r.n[i + 2] / o.sz], o.yaw));
    addVertex(b, place(o, p), n, [r.uv[(i / 3) * 2], r.uv[(i / 3) * 2 + 1]], o.tint, 1);
  }
  for (const i of r.indices) b.i.push(base + i);
}
export function buildLandmarkMeshes(objects, source) {
  const chunks = new Map();
  for (const o of objects) {
    const key = `${Math.floor(o.x / 48)},${Math.floor(o.z / 48)}`;
    let b = chunks.get(key);
    if (!b) {
      b = { v: [], i: [], lo: [Infinity, Infinity, Infinity], hi: [-Infinity, -Infinity, -Infinity] };
      chunks.set(key, b);
    }
    if (o.kind === 'rock') rock(b, o, source);
    else if (o.kind === 'column') column(b, o);
    else if (o.kind === 'arch') arch(b, o);
    else block(b, o);
  }
  return [...chunks.values()].map(b => ({
    vertices: new Float32Array(b.v),
    indices: new Uint32Array(b.i),
    bounds: [...b.lo, ...b.hi]
  }));
}
