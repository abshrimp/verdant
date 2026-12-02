import { readAvatar } from './avatar-file.mjs';
// Knees never fold backwards when starting off or stopping (foot planting IK),
// and the carried sword stays in a normal (hammer) grip through the arm swing.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { ExplorerControls } from '../src/controls/ExplorerControls.js';
import { parseGLB, AvatarRig } from '../src/engine/vrm.js';
import { Camera, transform } from '../src/engine/math.js';
import { swordMatrix, bladePoints } from '../src/engine/sword-combat.js';

class Dom {
  constructor() {
    this.style = {};
    this.hidden = false;
    this.classList = { add() {}, remove() {}, toggle() {} };
  }
  addEventListener() {}
  append() {}
  setAttribute() {}
}
globalThis.document = new Dom();
document.createElement = () => new Dom();
globalThis.window = new Dom();
globalThis.matchMedia = () => ({ matches: false });

const raw = readAvatar(),
  g = parseGLB(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength)),
  data = JSON.parse(fs.readFileSync('public/animations/human-basic.json'));
const rig = new AvatarRig(g, { ...data, armSwing: 0.68, torsoStability: true }),
  ids = rig.motion.ids;
const world = {
  size: 16000,
  lake: { x: 5000, z: 5000, radius: 5, level: -50 },
  heightAt: () => 0,
  features: { collision: [], spawn: { x: 0, z: 0, yaw: Math.PI } }
};
const ctrl = new ExplorerControls(new Camera(), new Dom(), world);
ctrl.avatar = { rig, update: (...a) => rig.update(...a), reset: () => rig.reset() };
ctrl.spawn(0, 0, Math.PI);
const W = n => transform(rig.model(ctrl.position, ctrl.heading), Array.from(rig.world[ids[n]].slice(12, 15)));
const sub = (a, b) => a.map((v, i) => v - b[i]),
  dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
  len = a => Math.hypot(...a),
  norm = a => a.map(v => v / len(a));
ctrl.update(1 / 60);
const toes = sub(W('leftToes'), W('leftFoot')),
  sign = Math.sign(dot(toes, [Math.sin(ctrl.heading), 0, Math.cos(ctrl.heading)]));
const forward = () => [Math.sin(ctrl.heading) * sign, 0, Math.cos(ctrl.heading) * sign];
const dt = 1 / 60;

function kneeForward(s) {
  const H = W(s + 'UpperLeg'),
    K = W(s + 'LowerLeg'),
    A = W(s + 'Foot');
  const d = norm(sub(A, H)),
    off = sub(K, H),
    proj = sub(
      off,
      d.map(v => v * dot(off, d))
    );
  const flex =
    180 - (Math.acos(Math.max(-1, Math.min(1, dot(norm(sub(H, K)), norm(sub(A, K)))))) * 180) / Math.PI;
  const f = forward(),
    pole = norm(
      sub(
        f,
        d.map(v => v * dot(f, d))
      )
    ),
    side =
      len(proj) > 1e-4 ? (Math.acos(Math.max(-1, Math.min(1, dot(norm(proj), pole)))) * 180) / Math.PI : 0;
  return { fwd: dot(proj, f), flex, side };
}

let worstKnee = 1,
  worstSide = 0;
for (const [keys, frames] of [
  [['KeyW'], 12],
  [['KeyW'], 70],
  [['KeyW', 'ShiftLeft'], 20],
  [['KeyW', 'ShiftLeft'], 70]
])
  for (const armed of [false, true]) {
    if (armed) {
      ctrl.requestAttack();
      for (let i = 0; i < 70; i++) ctrl.update(dt);
    }
    for (let i = 0; i < 40; i++) ctrl.update(dt);
    keys.forEach(k => ctrl.look.keys.add(k));
    for (let i = 0; i < frames + 60; i++) {
      if (i === frames) ctrl.look.keys.clear();
      ctrl.update(dt);
      for (const s of ['left', 'right']) {
        const k = kneeForward(s);
        if (k.flex > 8) worstKnee = Math.min(worstKnee, k.fwd);
        if (!armed && k.flex > 15) worstSide = Math.max(worstSide, k.side);
      }
    }
    ctrl.look.keys.clear();
  }
assert.ok(worstKnee > -0.02, `knee folded backwards by ${(-worstKnee * 100).toFixed(1)} cm`);
assert.ok(worstSide < 25, `knee turned ${worstSide.toFixed(0)}° sideways`);

// Direction changes (90° and 180° at walk, jog and sprint, standing turns):
// the knees keep pointing the way the body faces.
let turnSide = 0,
  turnBack = 1;
for (const steps of [
  [
    [['KeyW'], 60],
    [['KeyD'], 60],
    [[], 40]
  ],
  [
    [['KeyW'], 60],
    [['KeyS'], 60],
    [[], 40]
  ],
  [
    [['KeyW', 'ShiftLeft'], 60],
    [['KeyD', 'ShiftLeft'], 60],
    [[], 40]
  ],
  [
    [['KeyW', 'ShiftLeft'], 60],
    [['KeyS', 'ShiftLeft'], 60],
    [[], 40]
  ],
  [
    [['KeyW'], 30],
    [['KeyD'], 20],
    [['KeyW'], 20],
    [['KeyA'], 20],
    [['KeyS'], 30],
    [[], 40]
  ],
  [
    [['KeyD'], 6],
    [[], 40],
    [['KeyS'], 6],
    [[], 40],
    [['KeyA'], 6],
    [[], 40]
  ]
]) {
  ctrl.look.keys.clear();
  for (let i = 0; i < 60; i++) ctrl.update(dt);
  for (const [keys, frames] of steps) {
    ctrl.look.keys.clear();
    keys.forEach(k => ctrl.look.keys.add(k));
    for (let i = 0; i < frames; i++) {
      ctrl.update(dt);
      for (const s of ['left', 'right']) {
        const k = kneeForward(s);
        if (k.flex > 8) turnBack = Math.min(turnBack, k.fwd);
        if (k.flex > 15) turnSide = Math.max(turnSide, k.side);
      }
    }
  }
}
ctrl.look.keys.clear();
for (let i = 0; i < 60; i++) ctrl.update(dt);
assert.ok(turnBack > -0.02, `knee folded backwards in a turn by ${(-turnBack * 100).toFixed(1)} cm`);
assert.ok(turnSide < 50, `knee turned ${turnSide.toFixed(0)}° sideways in a turn`);
console.log(
  `Turns: knees point the way the body faces (≤ ${turnSide.toFixed(0)}° off, never backwards): PASS`
);
console.log(
  `Start/stop: knees in front of the hip-ankle line (worst ${(worstKnee * 100).toFixed(1)} cm), pointing forward (≤ ${worstSide.toFixed(0)}° off): PASS`
);

// Grip: the blade leaves the thumb side of the fist, square to the forearm.
let worstThumb = 1,
  worstSquare = 0,
  worstOut = 0;
for (const keys of [['KeyW'], ['KeyW', 'ShiftLeft']]) {
  ctrl.requestAttack();
  for (let i = 0; i < 70; i++) ctrl.update(dt);
  keys.forEach(k => ctrl.look.keys.add(k));
  for (let i = 0; i < 120; i++) {
    ctrl.update(dt);
    if (i < 50 || !ctrl.combat.visible || ctrl.combat.attacking) continue;
    const hand = W('rightHand'),
      fore = norm(sub(hand, W('rightLowerArm')));
    let thumb = sub(W('rightThumbProximal'), hand);
    thumb = norm(
      sub(
        thumb,
        fore.map(v => v * dot(thumb, fore))
      )
    );
    const [b0, tip] = bladePoints(swordMatrix(rig, ctrl.position, ctrl.heading, ctrl.combat.equipped)),
      blade = norm(sub(tip, b0));
    worstThumb = Math.min(worstThumb, dot(blade, thumb));
    worstSquare = Math.max(worstSquare, Math.abs(dot(blade, fore)));
    const f = forward(),
      right = [-f[2], 0, f[0]],
      out = Math.sign(dot(sub(W('rightUpperArm'), W('hips')), right)) || 1;
    worstOut = Math.max(worstOut, dot(blade, right) * out);
  }
  ctrl.look.keys.clear();
  for (let i = 0; i < 40; i++) ctrl.update(dt);
}
assert.ok(worstThumb > 0.75, `blade leaves the thumb side (${worstThumb.toFixed(2)})`);
assert.ok(worstSquare < 0.4, `blade square to the forearm (${worstSquare.toFixed(2)})`);
assert.ok(worstOut < 0.35, `blade tip points forward, not out to the side (${worstOut.toFixed(2)})`);
console.log(
  `Armed run: hammer grip through the swing (thumb side ≥ ${worstThumb.toFixed(2)}, |blade·forearm| ≤ ${worstSquare.toFixed(2)}, sideways ≤ ${worstOut.toFixed(2)}): PASS`
);
