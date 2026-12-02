// Whole hair strands swing about the scalp (tools/hair_pivots.py), not only the tips.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { readAvatar } from './avatar-file.mjs';
import { ExplorerControls } from '../src/controls/ExplorerControls.js';
import { parseGLB, AvatarRig, readAccessor } from '../src/engine/vrm.js';
import { Camera } from '../src/engine/math.js';
import { HAIR_PIVOT } from '../src/engine/spring-bones.js';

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
  json = g.json,
  nodes = json.nodes;
const head = json.extensions.VRM.humanoid.humanBones.find(h => h.bone === 'head').node;

// Structure: one pivot per strand, between the head and the authored chain root.
const pivots = nodes.map((n, i) => [n, i]).filter(([n]) => HAIR_PIVOT.test(n.name ?? ''));
assert.ok(pivots.length >= 12, `${pivots.length} hair pivots`);
const groups = json.extensions.VRM.secondaryAnimation.boneGroups.filter(gr => !gr.comment);
for (const [n, i] of pivots) {
  assert.ok(nodes[head].children.includes(i), 'pivot hangs from the head');
  assert.equal(n.children.length, 1);
  assert.ok(
    groups.some(gr => gr.bones.includes(i)),
    'pivot is the spring chain root'
  );
}
const hairMesh = json.meshes.findIndex(m => m.name.startsWith('Hair')),
  skin = json.skins[nodes.find(n => n.mesh === hairMesh).skin];
assert.ok(
  pivots.every(([, i]) => skin.joints.includes(i)),
  'pivots are joints of the hair skin'
);
const prim = json.meshes[hairMesh].primitives[0].attributes,
  W = readAccessor(g, prim.WEIGHTS_0),
  J = readAccessor(g, prim.JOINTS_0),
  pivotSlots = new Set(pivots.map(([, i]) => skin.joints.indexOf(i)));
let onPivot = 0;
for (let v = 0; v < W.length / 4; v++) {
  let sum = 0;
  for (let k = 0; k < 4; k++) {
    sum += W[v * 4 + k];
    if (pivotSlots.has(J[v * 4 + k]) && W[v * 4 + k] > 0.05) onPivot++;
  }
  assert.ok(Math.abs(sum - 1) < 1e-4, 'weights stay normalised');
}
assert.ok(onPivot > 3000, `${onPivot} hair vertices follow a pivot`);

// Motion: the pivots (whole strand) sway visibly when running, turning and stopping,
// but stay a sway, not a flap; at rest they hang still.
const data = JSON.parse(fs.readFileSync('public/animations/human-basic.json'));
const rig = new AvatarRig(g, { ...data, armSwing: 0.68, torsoStability: true });
const springs = rig.springs,
  pivotJoints = springs.joints.filter(j => HAIR_PIVOT.test(nodes[j.node].name ?? ''));
assert.equal(pivotJoints.length, pivots.length);
let pose = null;
const apply = springs.apply.bind(springs);
springs.apply = (p, dt, c) => (pose = apply(p, dt, c));
const angle = (a, b) =>
  (2 * Math.acos(Math.min(1, Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]))) * 180) /
  Math.PI;
const ctrl = new ExplorerControls(new Camera(), new Dom(), {
  size: 16000,
  lake: { x: 5000, z: 5000, radius: 5, level: -50 },
  heightAt: () => 0,
  features: { collision: [], spawn: { x: 0, z: 0, yaw: Math.PI } }
});
ctrl.avatar = { rig, update: (...a) => rig.update(...a), reset: () => rig.reset() };
ctrl.spawn(0, 0, Math.PI);
const sway = (script, keep = []) => {
  for (const [seconds, keys] of script) {
    ctrl.look.keys.clear();
    for (const k of keys) ctrl.look.keys.add(k);
    for (let i = 0; i < seconds * 60; i++) {
      ctrl.update(1 / 60);
      if (pose) for (const j of pivotJoints) keep.push(angle(pose.rotations[j.node], j.initQ));
    }
  }
  keep.sort((a, b) => a - b);
  return { mean: keep.reduce((s, x) => s + x, 0) / keep.length, p95: keep[Math.floor(keep.length * 0.95)] };
};
const idle = sway([[2, []]]);
const moving = sway([
  [1.5, ['KeyW', 'ShiftLeft']],
  [0.8, ['KeyD', 'ShiftLeft']],
  [1, []],
  [0.5, ['KeyS']],
  [1, []]
]);
assert.ok(idle.p95 < 6, `pivots at rest ${idle.p95.toFixed(1)}°`);
assert.ok(moving.mean > 6 && moving.p95 > 20, `whole strands sway: mean ${moving.mean.toFixed(1)}°`);
assert.ok(moving.p95 < 50, `but do not flap: p95 ${moving.p95.toFixed(1)}°`);
console.log(
  `Hair: ${pivots.length} strand pivots, ${onPivot} vertices; whole-strand sway mean ${moving.mean.toFixed(1)}° / p95 ${moving.p95.toFixed(1)}° (rest ${idle.p95.toFixed(1)}°): PASS`
);
