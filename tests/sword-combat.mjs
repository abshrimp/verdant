import { readAvatar } from './avatar-file.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parseGLB, AvatarRig } from '../src/engine/vrm.js';
import {
  ATTACKS,
  SwordCombat,
  swordMatrix,
  bladePoints,
  rootProgress,
  clipTravel
} from '../src/engine/sword-combat.js';
import { SWORD_CLIPS, SWORD_BONES } from '../src/engine/sword-clips.js';
import { SwordEffects, unpackSword } from '../src/engine/NativeSword.js';
import { Vec3, Camera, transform, mul } from '../src/engine/math.js';
const b = readAvatar(),
  g = parseGLB(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
const data = JSON.parse(fs.readFileSync('public/animations/human-basic.json'));
const mesh = unpackSword(JSON.parse(fs.readFileSync('public/models/weapons/quaternius-sword.json')));
assert.equal(mesh.length / 30, 489);
assert.ok(mesh.every(Number.isFinite));
for (let i = 0; i < mesh.length; i += 10)
  assert.ok(Math.abs(Math.hypot(...mesh.slice(i + 3, i + 6)) - 1) < 1e-5);
const diff = (a, b) => Math.hypot(...a.map((v, i) => v - b[i]));
// Isolate the authored sword layer: runtime foot planting/lean and spring bones are covered by tests/natural-motion.mjs.
const isolated = { ...data, natural: false, springs: false },
  rig = new AvatarRig(g, isolated),
  reference = new AvatarRig(g, isolated),
  combat = new SwordCombat();
const ids = rig.motion.ids;
const world = { lake: { x: 200, z: 200, level: 1, radius: 1 }, heightAt: () => -0.5 };
const ctrl = { combat, position: new Vec3(12, -0.5, 16), heading: 0.45, world, frameDistance: 0 };
const hand = ids.rightHand;
const camera = new Camera();
camera.position.set(12, 2, 22);
camera.lookAt(ctrl.position.clone());
for (const hz of [30, 60, 120]) {
  combat.reset();
  rig.reset();
  reference.reset();
  assert.equal(combat.request(false), false);
  assert.equal(combat.request(), true);
  const effects = new SwordEffects();
  const observed = new Set();
  let samples = 0,
    maxDelta = 0,
    last = null,
    travel = 0,
    legChanges = 0;
  let queued = new Set();
  for (let i = 0; i < hz * 7.5; i++) {
    const dt = 1 / hz;
    if (combat.attacking && combat.index < 2 && combat.phase > 0.34 && !queued.has(combat.index)) {
      queued.add(combat.index);
      assert.ok(combat.request());
    }
    combat.update(dt, true);
    travel += combat.rootDelta;
    rig.update(dt, 0, true, ctrl);
    reference.update(dt, 0, true, { frameDistance: 0 });
    assert.ok(rig.palettes.every(p => p.every(Number.isFinite)));
    if (
      combat.attacking &&
      combat.equipped > 0.99 &&
      diff(Array.from(rig.world[ids.rightFoot]), Array.from(reference.world[ids.rightFoot])) > 0.05
    )
      legChanges++;
    if (!combat.visible)
      for (const n of [
        'hips',
        'rightUpperLeg',
        'rightLowerLeg',
        'rightFoot',
        'leftUpperLeg',
        'leftLowerLeg',
        'leftFoot'
      ])
        assert.deepEqual(rig.world[ids[n]], reference.world[ids[n]], n);
    let points = null;
    if (combat.visible) {
      const m = swordMatrix(rig, ctrl.position, ctrl.heading, combat.equipped);
      points = bladePoints(m);
      const grip = transform(m, [0, 0.22, 0]),
        palm = transform(mul(rig.model(ctrl.position, ctrl.heading), rig.world[hand]), [0.058, -0.012, 0]);
      assert.ok(diff(grip, palm) < 0.00002);
      assert.ok(
        Math.abs(diff(points[0], points[1]) - 0.235 * rig.scale * combat.equipped * (3.859 - 0.78)) < 0.00002
      );
    }
    effects.step(dt, combat, points, ctrl);
    const v = effects.pack(camera);
    assert.ok(v.every(Number.isFinite));
    assert.ok(v.length <= (39 * 6 + 52 * 6) * 10);
    assert.ok(effects.sparks.length <= 52 && effects.ribbon.length <= 40);
    if (combat.striking) {
      observed.add(combat.index);
      samples++;
      if (last && last.serial === combat.serial) maxDelta = Math.max(maxDelta, diff(last.tip, points[1]));
      last = { serial: combat.serial, tip: points[1] };
    } else last = null;
  }
  assert.deepEqual([...observed], [0, 1, 2]);
  assert.ok(samples > hz * 0.4);
  assert.equal(combat.visible, false);
  assert.equal(effects.pack(camera).length, 0);
  assert.ok(maxDelta * hz < 110);
  assert.ok(legChanges > hz * 0.7);
  const expected =
    ATTACKS[0].advance + ATTACKS[1].advance + clipTravel(SWORD_CLIPS.C, SWORD_CLIPS.C.duration);
  assert.ok(Math.abs(travel - expected) < 1e-6, `travel ${travel} vs ${expected}`);
  console.log(
    `${hz} Hz: recorded 3-hit chain A→B→C, palm attachment < 0.02 mm, full-body movement, bounded FX, tip motion max ${maxDelta.toFixed(3)} m/frame`
  );
}
combat.reset();
combat.request();
combat.update(0.1);
combat.update(0.1);
assert.ok(combat.equipped > 0);
combat.update(0, false);
assert.ok(!combat.attacking && !combat.queued);
assert.ok(!combat.request(false));
// Recorded clip data: unit quaternions, monotone root travel at the strike, documented durations.
assert.equal(SWORD_BONES.length, 52);
for (const [key, c] of Object.entries(SWORD_CLIPS)) {
  assert.equal(c.rot.length, c.frames * SWORD_BONES.length * 4);
  assert.equal(c.hips.length, c.frames * 3);
  for (let i = 0; i < c.rot.length; i += 4)
    assert.ok(Math.abs(Math.hypot(c.rot[i], c.rot[i + 1], c.rot[i + 2], c.rot[i + 3]) - 1) < 2e-4, key);
  assert.ok(Math.abs((c.frames - 1) / 30 - c.duration) < 0.02, key);
}
assert.deepEqual(
  ATTACKS.map(a => a.clip),
  ['A', 'B', 'C']
);
for (const a of ATTACKS) {
  assert.ok(a.cut[0] < a.impact && a.impact < a.cut[1] && a.cut[1] <= 1);
  assert.ok(Math.abs(rootProgress(ATTACKS.indexOf(a), 1) - a.advance) < 1e-9);
}
// Late input during a recovery continues the combo; later input restarts at A; moving cancels.
const k = new SwordCombat();
k.request();
while (k.attacking) k.update(1 / 60, true, 0);
assert.ok(k.recovering && k.recClip === 'A_Rec');
k.update(0.1, true, 0);
k.request();
assert.equal(k.index, 1);
while (k.attacking) k.update(1 / 60, true, 0);
for (let i = 0; i < 40; i++) k.update(1 / 60, true, 0);
k.request();
assert.equal(k.index, 0);
while (k.attacking) k.update(1 / 60, true, 0);
let n = 0;
while (k.recovering && n < 60) {
  k.update(1 / 60, true, 3);
  n++;
}
assert.ok(!k.recovering && n <= 12, `moving cancels recovery in ${n} frames`);
console.log(
  'Sword mesh, UAL2 clip data, three recorded strikes, recoveries/chain window/move cancel, cancel on jump, palm attachment, unarmed locomotion unchanged, FX bounds: PASS'
);
