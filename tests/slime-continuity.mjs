import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  EnemyCombat,
  slimeSpring,
  slimeLungePose,
  slimeGrassRadius,
  unpackSlime
} from '../src/engine/enemy-combat.js';
import { SwordCombat } from '../src/engine/sword-combat.js';
import { ENEMY } from '../src/engine/enemy-shader.js';
import { COMPACT_GRASS_SHADER } from '../src/native/grass-shaders.js';
const flat = {
  size: 16000,
  lake: { x: 100, z: 100, radius: 5, level: 0 },
  heightAt: () => 2,
  features: { collision: [], spawn: { x: 0, z: 0, yaw: 0 } }
};
// Exact time integration of a constant target; one full step and two half
// steps produce the same displacement and velocity.
const a = slimeSpring(0.9, -0.7, 1.2, 0.04),
  h = slimeSpring(0.9, -0.7, 1.2, 0.02),
  b = slimeSpring(...h, 1.2, 0.02);
assert.ok(a.every((x, i) => Math.abs(x - b[i]) < 1e-12));
assert.deepEqual(slimeLungePose(0), { hop: 0, squash: 0.68 });
assert.ok(Math.abs(slimeLungePose(1).squash - 0.83) < 1e-12);
assert.ok(slimeLungePose(1).hop < 1e-12);
for (const hz of [30, 60, 120]) {
  const battle = new EnemyCombat(flat);
  battle.started = true;
  battle.refreshIn = 1e6;
  battle.invulnerable = 1e6;
  battle.spawn('s', 0, 1.5, 0.5);
  const e = battle.active[0],
    ctrl = { position: { x: 0, y: 2, z: 0 }, combat: new SwordCombat(), look: { enabled: true } };
  let maxStep = 0,
    maxAccel = 0,
    maxHop = 0,
    prevV = null;
  const modes = new Set();
  for (let i = 0; i < hz * 5; i++) {
    const last = e.squash,
      yaw = e.yaw;
    battle.update(1 / hz, ctrl, null);
    modes.add(e.mode);
    assert.ok(e.squash >= 0.63 && e.squash <= 1.32);
    assert.ok(e.hop >= 0);
    assert.ok([e.squashVelocity, e.hopVelocity, e.leanX, e.leanZ].every(Number.isFinite));
    const step = Math.abs(e.squash - last),
      velocity = (e.squash - last) * hz;
    maxStep = Math.max(maxStep, step);
    if (prevV !== null) maxAccel = Math.max(maxAccel, Math.abs(velocity - prevV) * hz);
    prevV = velocity;
    maxHop = Math.max(maxHop, e.hop);
    assert.ok(Math.abs(Math.atan2(Math.sin(e.yaw - yaw), Math.cos(e.yaw - yaw))) < 9 / hz + 1e-6);
  }
  for (const m of ['windup', 'lunge', 'recover', 'idle']) assert.ok(modes.has(m));
  assert.ok(maxStep * hz < 5);
  assert.ok(maxAccel < 100);
  assert.ok(maxHop > 0.32);
  console.log(
    `${hz} Hz: max squash step ${(100 * maxStep).toFixed(2)}%, acceleration ${maxAccel.toFixed(1)} /s², hop ${maxHop.toFixed(3)} m; continuous pose & yaw PASS`
  );
}
const footprint = slimeGrassRadius({ scale: 0.52, squash: 0.63 });
assert.equal(footprint, slimeGrassRadius({ scale: 0.52, squash: 1.32 }));
assert.ok(footprint > (1.23 * 0.52) / Math.sqrt(0.63));
assert.match(COMPACT_GRASS_SHADER, /height\*=1\.0-influence\*\.98/);
assert.match(fs.readFileSync('src/native/NativeGrass.js', 'utf8'), /slimeGrassRadius\(e\)/);
// The exact x/y projections of eye and body triangles may overlap. Check
// their depth difference at every vertex of the convex intersection (the
// extremum of a linear difference of triangle planes lies at a vertex).
const asset = JSON.parse(fs.readFileSync('public/models/enemies/pinkcannon-slime.json')),
  mesh = unpackSlime(asset);
const tri = [];
for (let i = 0; i < mesh.length; i += 30)
  tri.push([0, 10, 20].map(j => Array.from(mesh.slice(i + j, i + j + 3))));
const bodyCount = asset.primitives[0].indices / 3,
  eyeStart = bodyCount + asset.primitives[1].indices / 3;
const cross = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
function clip(subject, t) {
  const sign = Math.sign(cross(...t));
  if (!sign) return [];
  let poly = subject;
  for (let i = 0; i < 3; i++) {
    let result = [],
      a = t[i],
      b = t[(i + 1) % 3];
    if (!poly.length) break;
    let u = poly.at(-1),
      du = cross(a, b, u) * sign;
    for (const v of poly) {
      const dv = cross(a, b, v) * sign;
      if (du >= 0 !== dv >= 0) {
        const k = du / (du - dv);
        result.push([u[0] + (v[0] - u[0]) * k, u[1] + (v[1] - u[1]) * k]);
      }
      if (dv >= 0) result.push(v);
      u = v;
      du = dv;
    }
    poly = result;
  }
  return poly;
}
function depth(t, p) {
  const [a, b, c] = t,
    det = cross(a, b, c);
  const u = cross(a, p, c) / det,
    v = cross(a, b, p) / det;
  return a[2] + u * (b[2] - a[2]) + v * (c[2] - a[2]);
}
let min = Infinity,
  n = 0;
for (const eye of tri.slice(eyeStart))
  for (const face of tri.slice(0, bodyCount)) {
    if (Math.abs(cross(...eye)) < 1e-8 || Math.abs(cross(...face)) < 1e-8) continue;
    for (const v of clip(eye, face)) {
      min = Math.min(min, depth(eye, v) - depth(face, v));
      n++;
    }
  }
assert.ok(n > 100);
assert.ok(min > 0.019, `eye/body clearance ${min}`);
assert.match(ENEMY, /yawRotate\(p\*scale,loc.w\)/);
assert.doesNotMatch(ENEMY, /select\(\.018,0\.0/);
console.log(
  `Eye/body clearance ${(min * 1000).toFixed(2)} mm in source-model space over ${n} clipped polygon vertices; fixed conservative grass footprint PASS`
);
