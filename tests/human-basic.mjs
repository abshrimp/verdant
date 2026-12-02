import { readAvatar } from './avatar-file.mjs';
import fs from 'node:fs';
import { parseGLB, readAccessor, AvatarRig } from '../src/engine/vrm.js';
import { transform } from '../src/engine/math.js';
const b = readAvatar(),
  g = parseGLB(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)),
  j = g.json,
  data = JSON.parse(fs.readFileSync('public/animations/human-basic.json'));
const body = j.nodes.find(n => n.name === 'Body'),
  p = j.meshes[body.mesh].primitives.find(p => j.materials[p.material].name.includes('Shoes')),
  [pos, joints, weights] = ['POSITION', 'JOINTS_0', 'WEIGHTS_0'].map(k => readAccessor(g, p.attributes[k]));
const verts = [...new Set(readAccessor(g, p.indices))];
const supports = [];
for (let side of [-1, 1]) {
  const ids = verts.filter(i => pos[3 * i] * side > 0);
  const ymin = Math.min(...ids.map(i => pos[3 * i + 1]));
  const bottom = ids
    .filter(i => pos[3 * i + 1] < ymin + 0.018)
    .sort((a, b) => pos[a * 3 + 2] - pos[b * 3 + 2]);
  const n = Math.max(1, Math.round(bottom.length * 0.15));
  supports.push(bottom.slice(0, n), bottom.slice(-n));
}
function skin(rig, i) {
  const p = [0, 0, 0];
  for (let k = 0; k < 4; k++) {
    const w = weights[i * 4 + k];
    if (w <= 0) continue;
    const v = transform(
      rig.palettes[body.skin].subarray(joints[4 * i + k] * 16, joints[4 * i + k] * 16 + 16),
      pos.subarray(i * 3, i * 3 + 3)
    );
    for (let n = 0; n < 3; n++) p[n] += v[n] * w;
  }
  return p;
}
function markers(rig) {
  return supports.map(ids => {
    const a = [0, 0, 0];
    for (const i of ids) {
      const v = skin(rig, i);
      for (let k = 0; k < 3; k++) a[k] += (v[k] * rig.scale) / ids.length;
    }
    a[1] += rig.offset;
    return a;
  });
}
for (const key of ['walk', 'jog', 'sprint'])
  for (const which of ['new']) {
    const speed = which === 'old' ? { walk: 1.25, jog: 2.7, sprint: 4.4 }[key] : data.gaitSpeeds[key];
    const rig = new AvatarRig(g, which === 'old' ? old : data);
    const dt = 1 / 120;
    let last,
      err = [],
      forward = [],
      ys = [],
      contact = 0,
      sel = [];
    for (let frame = 0; frame < 600; frame++) {
      rig.update(dt, speed, true, { frameDistance: speed * dt });
      const m = markers(rig);
      if (frame > 120 && last) {
        for (let k = 0; k < 4; k++) {
          const v = (m[k][2] - last[k][2]) / dt,
            y = (m[k][1] + last[k][1]) * 0.5;
          if (y < 0.035 && Math.abs(m[k][1] - last[k][1]) / dt < 0.4) {
            err.push(Math.abs(speed - v));
            forward.push(v);
            ys.push(y);
            contact++;
          }
        }
      }
      last = m;
    }
    const avg = a => a.reduce((s, v) => s + v, 0) / a.length;
    err.sort((a, b) => a - b);
    console.log(
      speed,
      which,
      'samples',
      contact,
      'mean abs longitudinal sliding',
      avg(err).toFixed(3),
      'rms',
      Math.sqrt(avg(err.map(e => e * e))).toFixed(3),
      'median',
      err[Math.floor(err.length / 2)]?.toFixed(3),
      'p90',
      err[Math.floor(err.length * 0.9)]?.toFixed(3),
      'mean shoe backward speed',
      avg(forward).toFixed(3),
      'mean height',
      avg(ys).toFixed(3)
    );
  }
import assert from 'node:assert/strict';
for (const key of ['idle', 'walk', 'jog', 'sprint']) {
  const c = data.clips[key];
  assert.match(c.source, /Human Basic Motions FREE \/ HumanF@/);
  assert.ok(c.times.length >= 17);
  assert.equal(c.times[0], 0);
  assert.ok(Math.abs(c.times.at(-1) - c.duration) < 1e-6);
  assert.equal(c.hips.length, c.times.length * 3);
  assert.deepEqual(c.hips.slice(0, 3), c.hips.slice(-3));
  for (const v of Object.values(c.rotations)) {
    assert.equal(v.length, c.times.length * 4);
    for (let i = 0; i < v.length; i += 4) assert.ok(Math.abs(Math.hypot(...v.slice(i, i + 4)) - 1) < 2e-6);
    assert.ok(Math.abs(v.slice(0, 4).reduce((n, x, i) => n + x * v[v.length - 4 + i], 0)) > 0.99999);
  }
  if (key !== 'idle') {
    assert.ok(Math.abs(c.sourceRootSpeed - data.gaitSpeeds[key]) < 0.01);
    assert.ok(Math.abs(c.strideSpeed - c.sourceRootSpeed) / c.sourceRootSpeed < 0.1);
    assert.ok(c.distanceCurve.every((x, i) => i === 0 || x > c.distanceCurve[i - 1]));
  }
}
for (const k of ['jump', 'land', 'jumpMoving', 'landMoving']) assert.ok(data.clips[k], k);
const rig = new AvatarRig(g, data);
for (let f = 0; f < 720; f++) {
  const speed =
      f < 90
        ? 0
        : f < 180
          ? data.gaitSpeeds.walk
          : f < 270
            ? data.gaitSpeeds.jog
            : f < 360
              ? data.gaitSpeeds.sprint
              : f < 450
                ? data.gaitSpeeds.jog
                : f < 540
                  ? 0
                  : data.gaitSpeeds.walk,
    dt = f % 2 === 0 ? 1 / 30 : 1 / 90,
    ground = f < 300 || f >= 325;
  rig.update(dt, speed, ground, {
    frameDistance: speed * dt,
    vy: ground ? 0 : 5.7 - (16 * (f - 300)) / 60,
    airborneFromJump: !ground
  });
  assert.ok(rig.palettes.every(p => p.every(Number.isFinite)));
  assert.ok(Math.abs(Object.values(rig.weights).reduce((a, b) => a + b, 0) - 1) < 1e-6);
}
assert.match(fs.readFileSync('src/engine/NativeAvatar.js', 'utf8'), /animations\/human-basic.json/);
assert.match(fs.readFileSync('src/controls/ExplorerControls.js', 'utf8'), /rig\?\.gaitSpeeds/);
console.log(
  'Female FBX track completeness, loop seams, original root speeds, gait transition, old jump preservation: PASS'
);
