import { readAvatar } from './avatar-file.mjs';
// Armed running: the right fist and the carried blade stay outside the skirt,
// and the frame-rate cap setting is wired to adaptive resolution.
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
const at = name =>
  transform(rig.model(ctrl.position, ctrl.heading), Array.from(rig.world[ids[name]].slice(12, 15)));
ctrl.update(1 / 60);
// Body axes in world space from the heading; the sign is taken from the rig.
const axes = () => {
  const c = Math.cos(ctrl.heading),
    s = Math.sin(ctrl.heading);
  return { right: [c, 0, -s], forward: [s, 0, c] };
};
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
  sub = (a, b) => a.map((v, i) => v - b[i]);
const side = Math.sign(dot(sub(at('rightUpperArm'), at('hips')), axes().right));
// Skirt hem in world units (model half width 0.195, depth about 0.15).
const hemHalf = 0.195 * rig.scale,
  hemDepth = 0.15 * rig.scale;
for (const sprint of [false, true]) {
  ctrl.requestAttack();
  for (let i = 0; i < 60; i++) ctrl.update(1 / 60);
  ctrl.look.keys.add('KeyW');
  if (sprint) ctrl.look.keys.add('ShiftLeft');
  let checked = 0,
    worst = 9;
  for (let i = 0; i < 150; i++) {
    ctrl.update(1 / 60);
    if (i < 60 || !ctrl.combat.visible || ctrl.combat.attacking || ctrl.combat.recovering) continue;
    const { right, forward } = axes(),
      hips = at('hips'),
      m = swordMatrix(rig, ctrl.position, ctrl.heading, ctrl.combat.equipped),
      [base, tip] = bladePoints(m);
    for (const p of [at('rightHand'), base, base.map((v, k) => v * 0.75 + tip[k] * 0.25)]) {
      const d = sub(p, hips),
        lateral = dot(d, right) * side,
        depth = dot(d, forward) / hemDepth;
      if (Math.abs(depth) >= 1 || d[1] > 0.05) continue;
      checked++;
      const margin = lateral - hemHalf * Math.sqrt(1 - depth * depth);
      worst = Math.min(worst, margin);
    }
  }
  assert.ok(checked > 40, `samples beside the skirt: ${checked}`);
  assert.ok(worst > 0, `fist and blade clear the skirt hem (${(worst * 100).toFixed(1)} cm)`);
  console.log(
    `${sprint ? 'Sprint' : 'Run'} with sword: clears skirt hem by ≥ ${(worst * 100).toFixed(1)} cm`
  );
  ctrl.look.keys.clear();
  for (let i = 0; i < 40; i++) ctrl.update(1 / 60);
}

const html = fs.readFileSync('index.html', 'utf8'),
  main = fs.readFileSync('src/main.js', 'utf8');
assert.match(html, /id="frame-rate"/);
assert.match(html, /value="30"[^<]*30 FPS/);
assert.match(main, /adaptive\.setTargetFPS\(fpsCap\|\|60\)/);
assert.match(main, /now-then<1000\/pace\.fps/);
assert.match(main, /pacer\.cap\(now/);
console.log('Frame-rate cap setting: PASS');
