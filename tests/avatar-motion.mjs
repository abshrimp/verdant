import { readAvatar } from './avatar-file.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parseGLB, readAccessor, AvatarRig } from '../src/engine/vrm.js';
import { transform } from '../src/engine/math.js';
import { GAIT_SPEED, solveLeg } from '../src/engine/avatar-motion.js';
const b = readAvatar();
const g = parseGLB(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)),
  rig = new AvatarRig(g),
  j = g.json;
const ids = Object.fromEntries([...rig.bones].map(([i, n]) => [n, i]));
const jointPos = name => Array.from(rig.world[ids[name]].slice(12, 15));
const sol = solveLeg([0, 1, 0], [0, 0.3, 0], 0.4, 0.4);
assert.ok(Math.abs(Math.hypot(...sol.knee.map((x, i) => x - [0, 1, 0][i])) - 0.4) < 1e-8);
assert.ok(sol.knee[2] < 0);
const body = j.nodes.find(n => n.name === 'Body');
const p = j.meshes[body.mesh].primitives.find(p => j.materials[p.material].name.includes('Shoes'));
const [pos, joints, weights] = ['POSITION', 'JOINTS_0', 'WEIGHTS_0'].map(k =>
  readAccessor(g, p.attributes[k])
);
const vertices = [...new Set(readAccessor(g, p.indices))];
const shoes = [vertices.filter(i => pos[i * 3] < 0), vertices.filter(i => pos[i * 3] > 0)];
assert.ok(shoes.every(x => x.length > 100));
function skin(i) {
  const a = [0, 0, 0];
  for (let k = 0; k < 4; k++) {
    const w = weights[i * 4 + k];
    if (!w) continue;
    const id = joints[i * 4 + k],
      v = transform(rig.palettes[body.skin].subarray(id * 16, id * 16 + 16), pos.subarray(i * 3, i * 3 + 3));
    for (let n = 0; n < 3; n++) a[n] += w * v[n];
  }
  return a;
}
const c = {
  position: { x: 1234, y: 57, z: -912 },
  heading: 0,
  velocity: { x: 0, z: 0 },
  vy: 0,
  ground: () => 57
};
function checkFinite() {
  assert.ok(rig.palettes.every(p => p.every(Number.isFinite)));
  for (const side of ['left', 'right'])
    for (const [a, b] of [
      ['UpperLeg', 'LowerLeg'],
      ['LowerLeg', 'Foot'],
      ['UpperArm', 'LowerArm'],
      ['LowerArm', 'Hand']
    ]) {
      const u = jointPos(side + a),
        v = jointPos(side + b),
        expected = Math.hypot(...j.nodes[ids[side + b]].translation);
      assert.ok(Math.abs(Math.hypot(...u.map((x, i) => x - v[i])) - expected) < 2e-6);
    }
}
for (const speed of [0, ...Object.values(GAIT_SPEED)]) {
  rig.reset();
  c.position = { x: 1234, y: 57, z: -912 };
  c.heading = 0;
  c.velocity = { x: 0, z: speed };
  c.vy = 0;
  let previous = [],
    maxFloor = 0,
    maxSlide = 0,
    samples = 0,
    maxLift = 0;
  for (let f = 0; f < 240; f++) {
    c.position.z += speed / 60;
    rig.update(1 / 60, speed, true, c);
    checkFinite();
    if (f < 90) continue;
    for (let side = 0; side < 2; side++) {
      const d = rig.motion.diag[side];
      assert.ok(d.ikError < 0.001);
      if (d.planted) {
        const sole = Math.min(...shoes[side].map(i => skin(i)[1] * rig.scale + rig.offset));
        maxFloor = Math.max(maxFloor, Math.abs(sole));
        samples++;
        if (previous[side]?.planted && speed > 0)
          maxSlide = Math.max(
            maxSlide,
            Math.hypot(d.anchor[0] - previous[side].anchor[0], d.anchor[2] - previous[side].anchor[2])
          );
      } else maxLift = Math.max(maxLift, d.soleY);
    }
    previous = rig.motion.diag;
  }
  assert.ok(samples > 50);
  assert.ok(maxFloor < 0.001, `sole height: ${maxFloor}`);
  assert.ok(maxSlide < 0.001, `stance drift: ${maxSlide}`);
  assert.ok(maxLift < 0.28);
  console.log(
    `Gait ${speed}m/s: ${samples} planted shoe samples, max sole error ${(1000 * maxFloor).toFixed(3)} mm, max stance-anchor drift ${(1000 * maxSlide).toFixed(3)} mm`
  );
}
// Change heading, accelerate, land, stop, then respawn far from the previous anchors.
rig.reset();
c.position = { x: 1000, y: 42, z: 2000 };
c.ground = (x, z) => 42 + 0.12 * (z - 2000) + 0.05 * Math.sin(x - 1000);
let maxErr = 0,
  maxSole = 0;
for (let f = 0; f < 720; f++) {
  const t = f / 60,
    dt = 1 / 60,
    speed =
      t < 1
        ? 0
        : t < 2
          ? 2.7 * (t - 1)
          : t < 6
            ? 2.7
            : t < 7
              ? 4.4
              : t < 9
                ? 2.7
                : t < 10
                  ? 2.7 * (10 - t)
                  : 0;
  c.heading = t < 4 ? 0 : t < 6 ? ((t - 4) * Math.PI) / 4 : Math.PI / 2;
  c.velocity = { x: speed * Math.sin(c.heading), z: speed * Math.cos(c.heading) };
  c.position.x += c.velocity.x * dt;
  c.position.z += c.velocity.z * dt;
  const y = c.ground(c.position.x, c.position.z),
    air = t > 7.1 && t < 7.8,
    a = t - 7.1;
  c.position.y = y + (air ? Math.max(0, 5.7 * a - 8 * a * a) : 0);
  c.vy = air ? 5.7 - 16 * a : 0;
  rig.update(dt, speed, !air, c);
  checkFinite();
  for (let side = 0; side < 2; side++) {
    const d = rig.motion.diag[side];
    maxErr = Math.max(maxErr, d.ikError);
    if (d.planted) {
      const a = c.heading + Math.PI,
        co = Math.cos(a),
        si = Math.sin(a),
        floor = Math.min(
          ...shoes[side].map(i => {
            const [x, y, z] = skin(i),
              wx = c.position.x + (x * co + z * si) * rig.scale,
              wz = c.position.z + (z * co - x * si) * rig.scale;
            return c.position.y + rig.offset + y * rig.scale - c.ground(wx, wz);
          })
        );
      maxSole = Math.max(maxSole, Math.abs(floor));
    }
  }
}
assert.ok(maxErr < 0.04, `transition IK error ${maxErr}`);
assert.ok(maxSole < 0.04, `slope sole error ${maxSole}`);
assert.ok(rig.motion.gait < 0.01);
rig.reset();
c.position = { x: -3500, y: 44, z: 200 };
c.ground = () => 44;
c.heading = 1.2;
c.velocity = { x: 0, z: 0 };
rig.update(1 / 60, 0, true, c);
for (const d of rig.motion.diag)
  assert.ok(Math.hypot(d.anchor[0] - c.position.x, d.anchor[2] - c.position.z) < 0.2);
console.log(
  `Turn/slope/jump/stop/respawn: PASS; max IK clamp ${(maxErr * 100).toFixed(2)} cm, slope sole discrepancy ${(maxSole * 100).toFixed(2)} cm`
);
