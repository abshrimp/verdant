// Independent WebGPU [0,w] clip-space frustum. Works with standard or reversed Z.
export function frustumPlanes(m) {
  const r = i => [m[i], m[i + 4], m[i + 8], m[i + 12]],
    a = r(0),
    b = r(1),
    c = r(2),
    w = r(3);
  const add = (x, y, k = 1) => x.map((v, i) => v + k * y[i]);
  return [add(w, a), add(w, a, -1), add(w, b), add(w, b, -1), c, add(w, c, -1)].map(p => {
    const l = Math.hypot(p[0], p[1], p[2]);
    return l > 1e-12 ? p.map(x => x / l) : [0, 0, 0, 1];
  });
}
export function boxVisible(planes, x0, y0, z0, x1, y1, z1) {
  return planes.every(
    ([x, y, z, w]) => x * (x >= 0 ? x1 : x0) + y * (y >= 0 ? y1 : y0) + z * (z >= 0 ? z1 : z0) + w >= 0
  );
}
export function boxDistance(p, x0, y0, z0, x1, y1, z1) {
  return Math.hypot(
    Math.max(x0 - p.x, p.x - x1, 0),
    Math.max(y0 - p.y, p.y - y1, 0),
    Math.max(z0 - p.z, p.z - z1, 0)
  );
}
