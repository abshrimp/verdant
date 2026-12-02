import { readAvatar } from './avatar-file.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { AvatarRig, parseGLB } from '../src/engine/vrm.js';
import { DEFAULT_ARM_SWING } from '../src/engine/arm-swing.js';
const b = readAvatar();
const g = parseGLB(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
const data = JSON.parse(fs.readFileSync('public/animations/human-basic.json'));
const before = new AvatarRig(g, { ...data, armSwing: DEFAULT_ARM_SWING });
const after = new AvatarRig(g, { ...data, armSwing: DEFAULT_ARM_SWING, torsoStability: true });
const ids = before.motion.ids;
assert.ok(after.motion.torsoStability.ready);
const upper = i => {
  for (; i >= 0; i = before.parents[i]) if (i === ids.spine) return true;
  return false;
};
const lower = before.nodes.map((_, i) => i).filter(i => !upper(i));
const stats = values => ({
  mean: values.reduce((s, x) => s + x, 0) / values.length,
  range: Math.max(...values) - Math.min(...values)
});
function measure(r) {
  const p = r.world[ids.hips],
    s = r.world[ids.spine],
    n = r.world[ids.neck];
  return [(Math.atan2(n[14] - s[14], n[13] - s[13]) * 180) / Math.PI, (n[14] - p[14]) * r.scale * 100];
}
function compareLower() {
  assert.equal(before.motion.phase, after.motion.phase);
  for (const i of lower) assert.deepEqual(before.world[i], after.world[i]);
  assert.ok(after.palettes.every(a => a.every(Number.isFinite)));
}
for (const hz of [30, 60, 120])
  for (const speed of [2.1, 3.165, 3.6, 4.23, 5.29, 6.35]) {
    before.reset();
    after.reset();
    const results = [[], []];
    for (let f = 0; f < hz * 5; f++) {
      const dt = 1 / hz,
        control = { frameDistance: speed * dt };
      before.update(dt, speed, true, control);
      after.update(dt, speed, true, control);
      compareLower();
      if (f < hz) continue;
      for (const k of [0, 1, 2, 4, 5, 6, 8, 9, 10])
        assert.ok(
          Math.abs(before.world[ids.head][k] - after.world[ids.head][k]) < 2e-6,
          'head orientation changed'
        );
      for (const [i, r] of [before, after].entries()) results[i].push(measure(r));
    }
    const [a, b] = results.map(a => [stats(a.map(x => x[0])), stats(a.map(x => x[1]))]);
    assert.ok(Math.abs(a[0].mean - b[0].mean) < 0.5, 'average lean changed');
    assert.ok(b[0].range <= a[0].range * (speed === 2.1 ? 0.75 : 0.5), 'pitch oscillation remains');
    assert.ok(b[1].range < a[1].range, 'fore/aft torso travel increased');
    if (hz === 120)
      console.log(
        `${speed.toFixed(3)} m/s: pitch excursion ${a[0].range.toFixed(2)}° → ${b[0].range.toFixed(2)}°; neck fore/aft relative to pelvis ${a[1].range.toFixed(2)} → ${b[1].range.toFixed(2)} cm; mean lean change ${(b[0].mean - a[0].mean).toFixed(2)}°`
      );
  }
// The correction is applied only to the blended grounded gait, not the source
// clips, and does not change root/leg motion across acceleration or air states.
for (const key of Object.keys(data.clips))
  assert.deepEqual(before.motion.sample(key, 0.13, false), after.motion.sample(key, 0.13, false));
before.reset();
after.reset();
let last, lastBefore;
for (let f = 0; f < 720; f++) {
  const dt = 1 / 60,
    ground = f < 300 || f >= 345,
    speed =
      f < 120
        ? (6.35 * f) / 120
        : f < 240
          ? (6.35 * (240 - f)) / 120
          : f < 480
            ? 3.6
            : f < 510
              ? (3.6 * (510 - f)) / 30
              : 0;
  const control = {
    frameDistance: speed * dt,
    vy: ground ? 0 : 5.7 - 16 * (f - 300) * dt,
    airborneFromJump: !ground
  };
  before.update(dt, speed, ground, control);
  after.update(dt, speed, ground, control);
  compareLower();
  const p = measure(after)[0],
    q = measure(before)[0];
  if (last !== undefined && ground && f !== 345) {
    assert.ok(Math.abs(p - last) < 12, 'discontinuous torso pitch');
    assert.ok(Math.abs(p - last) <= Math.abs(q - lastBefore) + 4, 'new transition oscillation');
  }
  last = p;
  lastBefore = q;
  if (f >= 600) assert.deepEqual(before.world, after.world, 'settled idle changed');
}
assert.match(fs.readFileSync('src/engine/NativeAvatar.js', 'utf8'), /torsoStability:true/);
console.log(
  'Torso pitch stabilization at 30/60/120 Hz, original leg motion and head orientation, transition/jump/idle regression: PASS'
);
