import { readAvatar } from './avatar-file.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { AvatarRig, parseGLB } from '../src/engine/vrm.js';
import { DEFAULT_ARM_SWING } from '../src/engine/arm-swing.js';
const b = readAvatar();
const g = parseGLB(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
const data = JSON.parse(fs.readFileSync('public/animations/human-basic.json'));
const original = new AvatarRig(g, data),
  adjusted = new AvatarRig(g, { ...data, armSwing: DEFAULT_ARM_SWING });
const ids = original.motion.ids,
  modified = new Set([ids.leftUpperArm, ids.rightUpperArm]);
const p = (r, i) => Array.from(r.world[i].slice(12, 15));
function upperDirection(r, side) {
  const a = p(r, ids[side + 'UpperArm']),
    b = p(r, ids[side + 'LowerArm']),
    v = b.map((x, j) => x - a[j]),
    chest = r.world[ids.upperChest];
  return [0, 4, 8].map(i => v.reduce((s, x, j) => s + x * chest[i + j], 0));
}
const angle = (v, side) => (Math.atan2((side === 'left' ? -1 : 1) * v[0], -v[1]) * 180) / Math.PI;
for (const key of ['idle', 'walk', 'jog', 'sprint', 'jump', 'land', 'jumpMoving', 'landMoving']) {
  let before = -Infinity,
    after = -Infinity;
  for (let f = 0; f <= 120; f++) {
    const t = (data.clips[key].duration * f) / 120,
      a = original.motion.sample(key, t, false),
      b = adjusted.motion.sample(key, t, false);
    assert.deepEqual(a.translations, b.translations);
    for (let i = 0; i < a.rotations.length; i++)
      if (!modified.has(i) || !['walk', 'jog', 'sprint'].includes(key))
        assert.deepEqual(a.rotations[i], b.rotations[i]);
    original.applyPose(a);
    adjusted.applyPose(b);
    if (['walk', 'jog', 'sprint'].includes(key))
      for (const side of ['left', 'right']) {
        const u = upperDirection(original, side),
          v = upperDirection(adjusted, side);
        assert.ok(Math.abs(u[2] - v[2]) < 1e-6, 'sagittal upper-arm trajectory changed');
        assert.ok(Math.abs(Math.hypot(...u) - Math.hypot(...v)) < 1e-6, 'bone length changed');
        assert.ok(Math.abs(v[0]) <= Math.abs(u[0]) + 1e-6, 'arm spread increased');
        const a = angle(u, side),
          b = angle(v, side);
        before = Math.max(before, a);
        after = Math.max(after, b);
        assert.ok(b <= a + 1e-3);
      }
  }
  if (Number.isFinite(before)) {
    assert.ok(after < before * 0.75);
    console.log(`${key}: max frontal projected upper-arm angle ${before.toFixed(1)}° → ${after.toFixed(1)}°`);
  }
}
// Verify identical lower-body motion, timing and skinning under varying gait/jump.
const armRelated = new Set();
for (let i = 0; i < g.json.nodes.length; i++) {
  let n = i;
  while (n >= 0) {
    if (modified.has(n)) {
      armRelated.add(i);
      break;
    }
    n = original.parents[n];
  }
}
for (let f = 0; f < 360; f++) {
  const dt = 1 / 60,
    speed = f < 60 ? 0 : f < 120 ? 2.1 : f < 180 ? 4.23 : f < 240 ? 6.35 : 4.23,
    ground = f < 270 || f > 310,
    control = { frameDistance: speed * dt, vy: 5.7 - 16 * (f - 270) * dt, airborneFromJump: !ground };
  original.update(dt, speed, ground, control);
  adjusted.update(dt, speed, ground, control);
  assert.equal(original.motion.phase, adjusted.motion.phase);
  for (let i = 0; i < g.json.nodes.length; i++)
    if (!armRelated.has(i)) assert.deepEqual(original.world[i], adjusted.world[i]);
  assert.ok(adjusted.palettes.every(p => p.every(Number.isFinite)));
}
adjusted.motion.armSwing.strength = 0;
for (const k of ['walk', 'jog', 'sprint'])
  assert.deepEqual(adjusted.motion.sample(k, 0.23), original.motion.sample(k, 0.23));
console.log(
  'Arm-only correction, original lower-body and jump clips, recorded forward trajectory, optional original profile: PASS'
);
