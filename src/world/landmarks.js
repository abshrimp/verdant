// Deterministic local exploration area. World-space metres; no renderer dependency.
const TAU = 2 * Math.PI;
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const smooth = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
function random(seed = 0x8fb7d23) {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}
const dist = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const point = (x, z) => ({ x, z });
function slope(w, x, z, r = 4) {
  return (
    Math.hypot(w.heightAt(x + r, z) - w.heightAt(x - r, z), w.heightAt(x, z + r) - w.heightAt(x, z - r)) /
    (2 * r)
  );
}
function dry(w, x, z, margin = 1.8) {
  const L = w.lake;
  return (
    Math.abs(x) < w.size / 2 - 30 &&
    Math.abs(z) < w.size / 2 - 30 &&
    w.heightAt(x, z) >
      Math.max(margin, Math.hypot(x - L.x, z - L.z) < L.radius * 1.6 ? L.level + margin : margin)
  );
}
function density(w, x, z) {
  const i = clamp(Math.floor((x / w.size + 0.5) * w.res), 0, w.res - 1),
    j = clamp(Math.floor((z / w.size + 0.5) * w.res), 0, w.res - 1);
  return w.density[j * w.res + i] / 255;
}
function inlandTrailhead(w) {
  const L = w.lake;
  let best;
  for (let a = 0; a < 360; a += 5)
    for (let r = L.radius * 1.1; r < L.radius * 2.3; r += 30) {
      const x = L.x + Math.cos((a * Math.PI) / 180) * r,
        z = L.z + Math.sin((a * Math.PI) / 180) * r,
        h = w.heightAt(x, z);
      if (h < L.level + 4 || h > L.level + 60) continue;
      const s = slope(w, x, z);
      const score = s * 5 + density(w, x, z) * 3 + Math.abs(h - L.level - 8) * 0.025;
      if (!best || score < best.score) best = { x, z, score };
    }
  return best ?? point(L.x + L.radius * 2, L.z);
}
// Start on a gently sloping, dry shore rather than at an arbitrary radius.
// Search for the true waterline in the generated terrain, not the lake's nominal radius.
export function findTrailhead(w) {
  const L = w.lake;
  let best;
  for (let deg = 0; deg < 360; deg += 3) {
    const a = (deg * Math.PI) / 180,
      ux = Math.cos(a),
      uz = Math.sin(a);
    let wet = null;
    for (let r = L.radius * 0.4; r < L.radius * 1.45; r += 4) {
      const x = L.x + ux * r,
        z = L.z + uz * r,
        h = w.heightAt(x, z);
      if (h < L.level - 0.05) {
        wet = { x, z, r };
        continue;
      }
      if (!wet || h < L.level + 2.15) continue;
      if (h > L.level + 3.6) break;
      const shoreDistance = r - wet.r;
      if (shoreDistance > 55 || !dry(w, x, z, 2.1)) break;
      const s = slope(w, x, z),
        score = s * 8 + density(w, x, z) * 3 + shoreDistance * 0.025 + Math.abs(h - L.level - 2.5) * 0.08;
      if (!best || score < best.score) best = { x, z, waterX: wet.x, waterZ: wet.z, shoreDistance, score };
      break;
    }
  }
  return best ?? inlandTrailhead(w);
}
function curvedPath(a, b, bend) {
  const dx = b.x - a.x,
    dz = b.z - a.z,
    len = Math.hypot(dx, dz),
    n = Math.max(2, Math.ceil(len / 2.3)),
    p = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n,
      off = Math.sin(t * Math.PI) * bend + Math.sin(t * TAU) * bend * 0.17;
    p.push(point(a.x + dx * t - (dz / len) * off, a.z + dz * t + (dx / len) * off));
  }
  return p;
}
function siteScore(w, p, r) {
  let sum = 0,
    lo = Infinity,
    hi = -Infinity;
  for (let a = 0; a < 8; a++) {
    const x = p.x + Math.cos((a * TAU) / 8) * r,
      z = p.z + Math.sin((a * TAU) / 8) * r;
    if (!dry(w, x, z, 2.4)) return Infinity;
    const h = w.heightAt(x, z);
    lo = Math.min(lo, h);
    hi = Math.max(hi, h);
    sum += slope(w, x, z, 4);
  }
  if (!dry(w, p.x, p.z, 2.4)) return Infinity;
  return (hi - lo) * 0.6 + (sum / 8) * 14 + density(w, p.x, p.z) * 0.8;
}
function chooseSite(w, start, prev, kind) {
  let best;
  const outward = Math.atan2(start.z - w.lake.z, start.x - w.lake.x);
  for (const length of kind === 0 ? [64, 82, 108] : [60, 82, 102])
    for (let i = 0; i < 32; i++) {
      const a = outward + (i * TAU) / 32,
        p = point(start.x + Math.cos(a) * length, start.z + Math.sin(a) * length);
      if (prev && dist(p, prev) < 48) continue;
      const ss = siteScore(w, p, kind === 0 ? 15 : 9);
      if (!Number.isFinite(ss)) continue;
      for (const bend of [-12, 8, 0]) {
        const route = curvedPath(start, p, bend);
        let score = ss + Math.abs(length - (kind === 0 ? 82 : 82)) * 0.012 + Math.abs(bend) * 0.006,
          ok = true;
        for (let k = 0; k < route.length; k += 2) {
          const q = route[k];
          if (!dry(w, q.x, q.z, 2.0)) {
            ok = false;
            break;
          }
          score += slope(w, q.x, q.z) * 0.16;
        }
        if (ok && (!best || score < best.score)) best = { p, route, score };
      }
    }
  return best;
}
function local(site, x, z) {
  const c = Math.cos(site.yaw),
    s = Math.sin(site.yaw);
  return point(site.x + x * c - z * s, site.z + x * s + z * c);
}
function groundBase(w, x, z, r) {
  return (
    Math.min(
      w.heightAt(x, z),
      w.heightAt(x - r, z - r),
      w.heightAt(x + r, z - r),
      w.heightAt(x - r, z + r),
      w.heightAt(x + r, z + r)
    ) - 0.14
  );
}
export function createLandmarks(w, { resolution = 1024, layoutWorld = w } = {}) {
  const rng = random(),
    start = findTrailhead(layoutWorld),
    first = chooseSite(layoutWorld, start, null, 0);
  const sites = [],
    routes = [],
    objects = [];
  if (first) {
    const d = first.route.at(-2),
      p = first.p;
    sites.push({ ...p, yaw: Math.atan2(-(p.x - d.x), p.z - d.z), radius: 16, name: 'Lakeside ruins' });
    routes.push(first.route);
    const exit = local(sites[0], 0, 11);
    const second = chooseSite(layoutWorld, exit, start, 1);
    if (second && dist(second.p, p) > 35) {
      const q = second.p,
        b = second.route.at(-2);
      sites.push({ ...q, yaw: Math.atan2(-(q.x - b.x), q.z - b.z), radius: 10, name: 'Ruined watchtower' });
      routes.push([p, exit, ...second.route.slice(1)]);
    }
  }
  // Place the player a little closer to the water than the trailhead, so
  // the first view is the lake while the dry road remains immediately behind.
  let spawnPoint = start;
  if (start.waterX !== undefined) {
    const dx = start.waterX - start.x,
      dz = start.waterZ - start.z,
      d = Math.hypot(dx, dz);
    for (let t = 2; t <= Math.max(0, d - 15); t += 2) {
      const x = start.x + (dx * t) / d,
        z = start.z + (dz * t) / d;
      if (layoutWorld.heightAt(x, z) > layoutWorld.lake.level + 1.3 && slope(layoutWorld, x, z) < 0.32)
        spawnPoint = { x, z };
      else break;
    }
  }
  const spawn = {
    x: spawnPoint.x,
    z: spawnPoint.z,
    yaw: Math.atan2(spawnPoint.x - (start.waterX ?? w.lake.x), spawnPoint.z - (start.waterZ ?? w.lake.z))
  };
  const add = (kind, x, z, base, sx, sy, sz, yaw = 0, extra = {}) => {
    const o = { kind, x, z, y: base, sx, sy, sz, yaw, tint: 0.83 + rng() * 0.25, solid: true, ...extra };
    objects.push(o);
    return o;
  };
  function stone(site, x, z, base, sx, sy, sz, extra = {}) {
    const p = local(site, x, z);
    return add('block', p.x, p.z, base, sx, sy, sz, site.yaw, extra);
  }
  function stoneGround(site, x, z, sx, sy, sz, extra = {}) {
    const p = local(site, x, z);
    return stone(site, x, z, groundBase(w, p.x, p.z, Math.max(sx, sz) * 0.35), sx, sy, sz, extra);
  }
  function stackedWall(site, x, z, rows, alongX = true) {
    let b = stoneGround(site, x, z, alongX ? 1.65 : 0.75, 0.52, alongX ? 0.75 : 1.65);
    for (let k = 1; k < rows; k++)
      stone(
        site,
        x + (rng() - 0.5) * 0.12,
        z + (rng() - 0.5) * 0.12,
        b.y + k * 0.52,
        alongX ? 1.58 : 0.72,
        0.5,
        alongX ? 0.72 : 1.58
      );
  }
  if (sites[0]) {
    const site = sites[0]; // approach along local +z, arch at the front
    // Two foundations and segmented voussoir arch, with a clear 3.1m passage.
    const p1 = local(site, -2.05, -9),
      p2 = local(site, 2.05, -9),
      base = Math.max(w.heightAt(p1.x, p1.z), w.heightAt(p2.x, p2.z)) + 0.05;
    for (const x of [-2.05, 2.05]) {
      const p = local(site, x, -9),
        g = groundBase(w, p.x, p.z, 0.7);
      stone(site, x, -9, g, 1.65, base - g + 0.4, 1.6);
      for (let j = 0; j < 4; j++) stone(site, x, -9, base + 0.4 + j * 0.61, 1.05, 0.58, 1.16);
      stone(site, x, -9, base + 2.84, 1.4, 0.31, 1.4);
    }
    for (let k = 0; k < 11; k++) {
      const a = (k * Math.PI) / 11 + 0.012,
        b = ((k + 1) * Math.PI) / 11 - 0.012;
      const p = local(site, 0, -9);
      add('arch', p.x, p.z, base + 3.15, 4.75, 2.38, 1.13, site.yaw, { a, b, inner: 1.55, outer: 2.38 });
    }
    // Broken side walls leave a walkable central courtyard and rear exit.
    for (const side of [-1, 1])
      for (let k = 0; k < 9; k++) {
        if (k === 5 && side === 1) continue;
        stackedWall(site, side * 6.6, -6.8 + k * 1.82, 1 + Math.floor(rng() * 3), false);
      }
    for (const x of [-5.3, -3.5, 3.5, 5.3]) stackedWall(site, x, 8, 1 + Math.floor(rng() * 3));
    // Remains of a columned hall. Each column has a plinth, drum courses and capital.
    for (const x of [-4.2, 4.2])
      for (const z of [-2.5, 3.8]) {
        const p = local(site, x, z),
          y = groundBase(w, p.x, p.z, 0.9),
          n = z > 0 && x > 0 ? 2 : 5;
        stone(site, x, z, y, 1.6, 0.38, 1.6);
        for (let k = 0; k < n; k++)
          stone(site, x, z, y + 0.38 + k * 0.56, 0.85, 0.54, 0.85, { kind: 'column' });
        if (n === 5) stone(site, x, z, y + 0.38 + n * 0.56, 1.32, 0.35, 1.32);
      }
    // A worn central aisle, with low stones that remain traversable.
    for (let k = 0; k < 10; k++)
      for (const x of [-0.72, 0.72]) {
        if (rng() < 0.18) continue;
        const p = local(site, x, -7 + k * 1.36),
          y = w.heightAt(p.x, p.z) - 0.1;
        stone(site, x, -7 + k * 1.36, y, 1.24, 0.16, 1.17, { solid: false });
      }
    for (let k = 0; k < 8; k++) {
      const sign = k % 2 ? 1 : -1,
        x = sign * (4.8 + rng() * 1.2),
        z = -6 + rng() * 13;
      stoneGround(site, x, z, 0.55 + rng() * 0.55, 0.25 + rng() * 0.4, 0.55 + rng() * 0.65, {
        yaw: site.yaw + rng() * 0.7
      });
    }
  }
  if (sites[1]) {
    const site = sites[1];
    for (const x of [-3.4, 3.4])
      for (let k = 0; k < 5; k++) stackedWall(site, x, -3.3 + k * 1.65, 2 + Math.floor(rng() * 4), false);
    for (let k = 0; k < 4; k++) stackedWall(site, -2.5 + k * 1.65, 3.3, 3 + Math.floor(rng() * 4));
    for (const x of [-2.5, 2.5]) stackedWall(site, x, -3.3, 2 + Math.floor(rng() * 3));
    for (let k = 0; k < 7; k++)
      stoneGround(site, (rng() - 0.5) * 9, 4 + rng() * 2, 0.6 + rng(), 0.4 + rng() * 0.8, 0.7 + rng(), {
        yaw: rng() * TAU
      });
  }
  // Mossy boulders of different sizes, in small clusters next to (not on) the path.
  const rock = (x, z, s) => {
    if (
      !dry(layoutWorld, x, z, 1.5) ||
      slope(layoutWorld, x, z) > 1.05 ||
      routes.some(route => route.some(q => dist(q, point(x, z)) < Math.max(3.1, s * 0.6 + 2.0)))
    )
      return;
    if (dist(point(x, z), spawn) < 6 || sites.some(p => dist(p, point(x, z)) < p.radius * 0.83)) return;
    const sx = s * (0.8 + rng() * 0.6),
      sz = s * (0.72 + rng() * 0.65),
      sy = s * (0.45 + rng() * 0.65);
    add('rock', x, z, groundBase(w, x, z, Math.min(sx, sz) * 0.27) - sy * 0.13, sx, sy, sz, rng() * TAU, {
      tint: 0.85 + rng() * 0.34
    });
  };
  for (const route of routes)
    for (let i = 3; i < route.length - 3; i += 5) {
      const p = route[i],
        prev = route[i - 1],
        next = route[i + 1],
        dx = next.x - prev.x,
        dz = next.z - prev.z,
        len = Math.hypot(dx, dz);
      const side = rng() < 0.5 ? -1 : 1,
        off = 5.5 + rng() * 5.5;
      const x = p.x - (dz / len) * side * off,
        z = p.z + (dx / len) * side * off;
      rock(x, z, 1.5 + rng() * 3.7);
      if (rng() < 0.8) rock(x + (rng() - 0.5) * 4, z + (rng() - 0.5) * 4, 0.6 + rng() * 1.35);
    }
  for (let k = 0; k < 36; k++) {
    const a = rng() * TAU,
      r = 12 + rng() * 44;
    const p = point(start.x + Math.cos(a) * r, start.z + Math.sin(a) * r);
    if (routes.some(route => route.some(q => dist(q, p) < 5.5))) continue;
    rock(p.x, p.z, 0.7 + rng() * 3.1);
  }
  // Local 512 m patch, ~0.5 m texels. RGBA: sand, tree exclusion, grass exclusion, contact darkening.
  const size = 512,
    minX = start.x - size / 2,
    minZ = start.z - size / 2,
    N = resolution,
    pixels = new Uint8Array(N * N * 4),
    step = size / N;
  function stamp(x, z, r, fn) {
    const i0 = clamp(Math.floor((x - r - minX) / step), 0, N - 1),
      i1 = clamp(Math.floor((x + r - minX) / step), 0, N - 1),
      j0 = clamp(Math.floor((z - r - minZ) / step), 0, N - 1),
      j1 = clamp(Math.floor((z + r - minZ) / step), 0, N - 1);
    for (let j = j0; j <= j1; j++)
      for (let i = i0; i <= i1; i++) {
        const wx = minX + (i + 0.5) * step,
          wz = minZ + (j + 0.5) * step,
          a = fn(wx, wz);
        if (!a) continue;
        const id = (j * N + i) * 4;
        for (let k = 0; k < 4; k++)
          pixels[id + k] = Math.max(pixels[id + k], Math.round(clamp(a[k], 0, 1) * 255));
      }
  }
  for (const route of routes)
    for (let i = 1; i < route.length; i++) {
      const a = route[i - 1],
        b = route[i],
        dx = b.x - a.x,
        dz = b.z - a.z,
        l = dx * dx + dz * dz,
        mx = (a.x + b.x) / 2,
        mz = (a.z + b.z) / 2;
      stamp(mx, mz, Math.sqrt(l) * 0.5 + 10, (x, z) => {
        const t = clamp(((x - a.x) * dx + (z - a.z) * dz) / l, 0, 1),
          d = Math.hypot(x - a.x - dx * t, z - a.z - dz * t);
        const width = 1.55 + 0.19 * Math.sin(x * 0.22 + z * 0.17) + 0.13 * Math.sin(x * 1.4 - z * 0.7);
        return [
          1 - smooth(width - 0.65, width + 1.35, d),
          1 - smooth(4.7, 8.4, d),
          1 - smooth(width - 0.65, width + 1.35, d),
          0
        ];
      });
    }
  // Keep the starting vista open and the camera clear of trunks.
  stamp(spawn.x, spawn.z, 12, (x, z) => {
    const d = Math.hypot(x - spawn.x, z - spawn.z);
    return [0, 1 - smooth(7, 12, d), 0, 0];
  });
  if (start.waterX !== undefined) {
    const dx = start.waterX - spawn.x,
      dz = start.waterZ - spawn.z,
      l = dx * dx + dz * dz;
    stamp(spawn.x + dx * 0.5, spawn.z + dz * 0.5, Math.sqrt(l) * 0.5 + 8, (x, z) => {
      const t = clamp(((x - spawn.x) * dx + (z - spawn.z) * dz) / l, 0, 1),
        d = Math.hypot(x - spawn.x - dx * t, z - spawn.z - dz * t);
      return [0, 1 - smooth(3.5, 7, d), 0, 0];
    });
  }
  for (const p of sites)
    stamp(p.x, p.z, p.radius + 7, (x, z) => {
      const d = Math.hypot(x - p.x, z - p.z);
      return [
        0.85 * (1 - smooth(p.radius * 0.58, p.radius * 0.93, d)),
        1 - smooth(p.radius + 1, p.radius + 6, d),
        0.98 * (1 - smooth(p.radius * 0.65, p.radius * 0.98, d)),
        0
      ];
    });
  for (const o of objects) {
    if (o.kind === 'arch') continue;
    const r = Math.hypot(o.sx, o.sz) * 0.5;
    stamp(o.x, o.z, r + 4, (x, z) => {
      const dx = x - o.x,
        dz = z - o.z,
        c = Math.cos(o.yaw),
        s = Math.sin(o.yaw),
        lx = dx * c + dz * s,
        lz = -dx * s + dz * c;
      const d = Math.hypot(Math.max(Math.abs(lx) - o.sx * 0.49, 0), Math.max(Math.abs(lz) - o.sz * 0.49, 0));
      return [0, 1 - smooth(0.4, 3.8, d), 1 - smooth(0.05, 0.5, d), 0.72 * (1 - smooth(0.05, 0.95, d))];
    });
  }
  const collision = buildColliders(objects);
  return { spawn, sites, routes, objects, collision, mask: { pixels, resolution: N, minX, minZ, size } };
}
export function buildColliders(objects) {
  const out = [];
  for (const o of objects) {
    if (!o.solid) continue;
    if (o.kind === 'arch') {
      const xs = [
          o.inner * Math.cos(o.a),
          o.inner * Math.cos(o.b),
          o.outer * Math.cos(o.a),
          o.outer * Math.cos(o.b)
        ],
        ys = [
          o.inner * Math.sin(o.a),
          o.inner * Math.sin(o.b),
          o.outer * Math.sin(o.a),
          o.outer * Math.sin(o.b)
        ];
      const lo = Math.min(...xs),
        hi = Math.max(...xs),
        cx = (lo + hi) / 2;
      out.push({
        x: o.x + cx * Math.cos(o.yaw),
        z: o.z + cx * Math.sin(o.yaw),
        y: o.y + Math.min(...ys),
        top: o.y + Math.max(...ys),
        hx: (hi - lo) / 2,
        hz: o.sz / 2,
        yaw: o.yaw,
        rock: false
      });
    } else
      out.push({
        x: o.x,
        z: o.z,
        y: o.y,
        top: o.y + o.sy,
        hx: o.sx * 0.5,
        hz: o.sz * 0.5,
        yaw: o.yaw,
        rock: o.kind === 'rock'
      });
  }
  return out;
}
function overlaps(c, x, z, r) {
  const dx = x - c.x,
    dz = z - c.z;
  if (Math.abs(dx) > c.hx + c.hz + r || Math.abs(dz) > c.hx + c.hz + r) return false;
  const co = Math.cos(c.yaw),
    si = Math.sin(c.yaw),
    lx = dx * co + dz * si,
    lz = -dx * si + dz * co;
  if (c.rock) return (lx / (c.hx * 0.9 + r)) ** 2 + (lz / (c.hz * 0.9 + r)) ** 2 < 1;
  return Math.hypot(Math.max(Math.abs(lx) - c.hx, 0), Math.max(Math.abs(lz) - c.hz, 0)) < r;
}
export function blocksAt(colliders, x, z, y, height = 1.65, r = 0.28) {
  return colliders.some(c => y + height > c.y + 0.035 && y < c.top - 0.035 && overlaps(c, x, z, r));
}
export function supportAt(colliders, x, z, y, ground) {
  for (const c of colliders) {
    if (c.rock) continue;
    if (y >= c.top - 0.08 && c.top > ground && overlaps(c, x, z, 0.08)) ground = c.top;
  }
  return ground;
}
export function resolveLandmarkMove(colliders, x, z, nx, nz, y, height = 1.65) {
  if (!blocksAt(colliders, nx, nz, y, height)) return [nx, nz];
  if (!blocksAt(colliders, nx, z, y, height)) return [nx, z];
  if (!blocksAt(colliders, x, nz, y, height)) return [x, nz];
  return [x, z];
}
