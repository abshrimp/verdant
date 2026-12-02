import { readAvatar } from './avatar-file.mjs';
// Runtime motion layers on the real controller and fixed VRM:
// foot planting, terrain fitting, braking/turn dynamics, lean and spring bones.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { ExplorerControls } from '../src/controls/ExplorerControls.js';
import { approachVelocity, LOCOMOTION_DYNAMICS } from '../src/controls/input-math.js';
import { parseGLB, AvatarRig } from '../src/engine/vrm.js';
import { Camera, Vec3, transform } from '../src/engine/math.js';
import { swordMatrix, RIGHT_PALM, RIGHT_GRIP_Y, bladePoints } from '../src/engine/sword-combat.js';
import { mul } from '../src/engine/math.js';
import {
  tuckUnderwear,
  UNDERWEAR_VERTICES,
  BODY_VERTEX_COUNT,
  UNDERWEAR_TUCK
} from '../src/engine/avatar-fit.js';
import { readAccessor } from '../src/engine/vrm.js';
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
const saved = [globalThis.document, globalThis.window, globalThis.matchMedia];
globalThis.document = new Dom();
document.createElement = () => new Dom();
globalThis.window = new Dom();
globalThis.matchMedia = () => ({ matches: false });
const raw = readAvatar(),
  g = parseGLB(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength)),
  data = JSON.parse(fs.readFileSync('public/animations/human-basic.json'));
const rig = new AvatarRig(g, { ...data, armSwing: 0.68, torsoStability: true }),
  avatar = { rig, update: (...a) => rig.update(...a), reset: () => rig.reset() };
const ids = rig.motion.ids,
  len = a => Math.hypot(...a),
  sub = (a, b) => a.map((v, i) => v - b[i]);
const world = (height = () => 0) => ({
  size: 16000,
  lake: { x: 5000, z: 5000, radius: 5, level: -50 },
  heightAt: height,
  features: { collision: [], spawn: { x: 0, z: 0, yaw: Math.PI } }
});
const worldPos = (ctrl, name) =>
  transform(rig.model(ctrl.position, ctrl.heading), Array.from(rig.world[ids[name]].slice(12, 15)));
const toeRest = rig.natural.toeRest * rig.scale;
function run(hz, height, script) {
  const ctrl = new ExplorerControls(new Camera(), new Dom(), world(height));
  ctrl.avatar = avatar;
  ctrl.spawn(0, 0, Math.PI);
  ctrl.look.yaw = Math.PI;
  const log = [];
  let t = 0;
  const dt = 1 / hz;
  for (const [duration, keys, extra] of script) {
    const n = Math.round(duration * hz);
    ctrl.look.keys.clear();
    for (const k of keys) ctrl.look.keys.add(k);
    for (let i = 0; i < n; i++) {
      if (extra?.yawRate) ctrl.look.yaw += extra.yawRate * dt;
      ctrl.update(dt);
      t += dt;
      assert.ok(
        rig.palettes.every(p => p.every(Number.isFinite)),
        'finite skin palette'
      );
      log.push({
        t,
        label: extra?.label ?? keys.join('+'),
        speed: ctrl.speed,
        pos: ctrl.position.clone(),
        toes: ['left', 'right'].map(s => worldPos(ctrl, s + 'Toes')),
        feet: rig.natural.state.feet.map(f => f.mode),
        ground: ctrl.onGround
      });
    }
  }
  return { ctrl, log };
}
// Bone lengths of the solved legs equal the bind lengths.
function checkLegs() {
  for (const s of ['left', 'right'])
    for (const [a, b] of [
      ['UpperLeg', 'LowerLeg'],
      ['LowerLeg', 'Foot']
    ]) {
      const u = Array.from(rig.world[ids[s + a]].slice(12, 15)),
        v = Array.from(rig.world[ids[s + b]].slice(12, 15));
      assert.ok(Math.abs(len(sub(u, v)) - len(rig.nodes[ids[s + b]].translation)) < 2e-5, `${s}${a} length`);
    }
}
function slip(log, hz, filter) {
  const v = [];
  for (let i = 1; i < log.length; i++) {
    if (!filter(log[i]) || !log[i].ground) continue;
    for (let k = 0; k < 2; k++) {
      if (log[i].feet[k] !== 'locked' || log[i - 1].feet[k] !== 'locked') continue;
      v.push(
        Math.hypot(log[i].toes[k][0] - log[i - 1].toes[k][0], log[i].toes[k][2] - log[i - 1].toes[k][2]) * hz
      );
    }
  }
  v.sort((a, b) => a - b);
  return {
    n: v.length,
    median: v[v.length >> 1] ?? 0,
    p95: v[Math.floor(v.length * 0.95)] ?? 0,
    max: v.at(-1) ?? 0
  };
}
try {
  // 1. Bounded acceleration: jog stop takes several steps, not an instant halt.
  const v = new Vec3(0, 0, 4.23);
  let tStop = 0,
    dist = 0;
  while (Math.hypot(v.x, v.z) > 0 && tStop < 3) {
    approachVelocity(v, new Vec3(), 1 / 120);
    dist += Math.hypot(v.x, v.z) / 120;
    tStop += 1 / 120;
  }
  assert.ok(tStop > 0.15 && tStop < 0.45, `jog stop time ${tStop}`);
  assert.ok(dist > 0.25 && dist < 0.8, `jog stop distance ${dist}`);
  const a = new Vec3();
  let tGo = 0;
  while (Math.hypot(a.x, a.z) < 4.0 && tGo < 3) {
    approachVelocity(a, new Vec3(0, 0, 4.23), 1 / 120);
    tGo += 1 / 120;
  }
  assert.ok(tGo > 0.3 && tGo < 0.6, `jog start time ${tGo}`);
  console.log(
    `Controller dynamics: jog stop ${tStop.toFixed(2)} s / ${dist.toFixed(2)} m, 0→4 m/s ${tGo.toFixed(2)} s (accel ${LOCOMOTION_DYNAMICS.accel}, brake ${LOCOMOTION_DYNAMICS.brake} m/s²)`
  );
  for (const hz of [30, 60, 120]) {
    // 2. Straight gaits, stop, 90° and 180° direction changes on flat ground.
    const { log } = run(hz, () => 0, [
      [1, [], { label: 'idle' }],
      [2.5, ['KeyW', 'KeyZ'], { label: 'walk' }],
      [2.5, ['KeyW'], { label: 'jog' }],
      [2.5, ['KeyW', 'ShiftLeft'], { label: 'sprint' }],
      [1.4, [], { label: 'stop' }],
      [1.6, ['KeyD'], { label: 'turn' }],
      [1.6, ['KeyA'], { label: 'reverse' }],
      [1.5, [], { label: 'settle' }]
    ]);
    checkLegs();
    const steady = slip(log, hz, e => ['walk', 'jog', 'sprint'].includes(e.label) && e.t % 2.5 > 1.2),
      change = slip(log, hz, e => ['stop', 'turn', 'reverse'].includes(e.label));
    assert.ok(
      steady.n > hz && steady.median < 0.002 && steady.p95 < 0.02,
      `steady planted slip ${JSON.stringify(steady)}`
    );
    assert.ok(
      change.n > hz * 0.5 && change.median < 0.002 && change.p95 < 0.1 && change.max < 0.35,
      `transition planted slip ${JSON.stringify(change)}`
    );
    const end = log.at(-1);
    assert.equal(end.speed, 0);
    assert.deepEqual(end.feet, ['locked', 'locked']);
    const stance = Math.hypot(end.toes[0][0] - end.toes[1][0], end.toes[0][2] - end.toes[1][2]);
    assert.ok(stance > 0.08 && stance < 0.4, `settled stance width ${stance}`);
    for (const k of [0, 1])
      assert.ok(Math.abs(end.toes[k][1] - toeRest) < 0.01, 'settled ball of foot on the floor');
    console.log(
      `${hz} Hz flat: planted ball-of-foot slip steady median ${(steady.median * 1000).toFixed(2)} mm/s p95 ${(steady.p95 * 1000).toFixed(1)} mm/s; stop/turn median ${(change.median * 1000).toFixed(2)} mm/s p95 ${(change.p95 * 1000).toFixed(1)} mm/s; settled stance ${(stance * 100).toFixed(1)} cm`
    );
    // 3. Terrain: on a 14° cross-slope every planted foot rests on its own ground height.
    // Compare with the identical route on flat ground: the recorded stance already
    // lifts the ball of the foot a little at push-off, which is not a terrain error.
    const slope = (x, z) => 0.25 * x + 0.06 * Math.sin(z * 1.7),
      route = [
        [1.2, [], { label: 'idle' }],
        [3, ['KeyW', 'KeyZ'], { label: 'walk', yawRate: 0.7 }],
        [1.5, [], { label: 'stop' }],
        [2.4, ['KeyW'], { label: 'jog', yawRate: -0.9 }],
        [1.6, [], { label: 'stop' }]
      ];
    const heightError = (h, log) => {
      let worst = 0,
        sum = 0,
        n = 0;
      for (const e of log) {
        if (!e.ground) continue;
        for (let k = 0; k < 2; k++) {
          if (e.feet[k] !== 'locked') continue;
          const toe = e.toes[k],
            err = Math.abs(toe[1] - h(toe[0], toe[2]) - toeRest);
          worst = Math.max(worst, err);
          sum += err;
          n++;
        }
      }
      return { worst, mean: sum / n, n };
    };
    const flatErr = heightError(() => 0, run(hz, () => 0, route).log),
      slopeErr = heightError(slope, run(hz, slope, route).log);
    checkLegs();
    assert.ok(
      slopeErr.n > hz * 4 && slopeErr.worst < flatErr.worst + 0.02 && slopeErr.mean < flatErr.mean + 0.006,
      `slope planted toe height ${JSON.stringify(slopeErr)} vs flat ${JSON.stringify(flatErr)}`
    );
    console.log(
      `${hz} Hz 14° slope: ${slopeErr.n} planted samples, ball-of-foot height above local ground mean ${(slopeErr.mean * 100).toFixed(2)} cm / max ${(slopeErr.worst * 100).toFixed(2)} cm (flat route ${(flatErr.mean * 100).toFixed(2)} / ${(flatErr.worst * 100).toFixed(2)} cm)`
    );
  }
  // 4. Spring bones: fixed lengths after real gameplay; the same shove settles to the
  // same shape at 30/60/144 Hz (fixed internal step, sub-stepped root motion).
  const springs = rig.springs;
  assert.ok(springs.joints.length > 40, 'hair, skirt and bust joints');
  {
    const { ctrl } = run(60, () => 0, [
      [0.8, []],
      [1.5, ['KeyW', 'ShiftLeft']],
      [1, ['KeyD']],
      [0.6, []]
    ]);
    const model = rig.model(ctrl.position, ctrl.heading);
    for (const j of springs.joints) {
      const head = transform(model, Array.from(rig.world[j.node].slice(12, 15)));
      assert.ok(Math.abs(len(sub(j.tail, head)) - j.length * rig.scale) < 1e-4, 'spring length');
    }
  }
  const still = rig.motion.sample('idle', 0),
    settle = [];
  for (const hz of [30, 60, 144]) {
    springs.reset();
    const root = { position: { x: 0, y: 0, z: 0 }, heading: 0 };
    springs.apply(still, 0, root);
    let maxDev = 0;
    for (let i = 0; i < Math.round(hz * 3.5); i++) {
      const t = i / hz;
      const u = Math.min(1, t / 0.35);
      root.position = { x: 1.2 * u * u * (3 - 2 * u), y: 0, z: 0 };
      root.heading = (Math.PI / 2) * u * u * (3 - 2 * u);
      const out = springs.apply(still, 1 / hz, root);
      for (const j of springs.joints)
        maxDev = Math.max(maxDev, 2 * Math.acos(Math.min(1, Math.abs(out.rotations[j.node][3]))));
      if (i === Math.round(hz * 3.5) - 1)
        settle.push({ maxDev, rot: springs.joints.map(j => out.rotations[j.node]) });
    }
  }
  let drift = 0;
  for (let k = 0; k < springs.joints.length; k++)
    for (const other of [settle[0], settle[1]]) {
      const a = other.rot[k],
        b = settle[2].rot[k];
      drift = Math.max(
        drift,
        (2 * Math.acos(Math.min(1, Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]))) * 180) /
          Math.PI
      );
    }
  assert.ok(drift < 2, `spring settle shape depends on frame rate: ${drift}°`);
  assert.ok(
    settle.every(s => s.maxDev > 0.15),
    'springs respond to the shove'
  );
  console.log(
    `Spring bones: ${springs.joints.length} joints, constant length; peak swing ${((settle[1].maxDev * 180) / Math.PI).toFixed(0)}°, settled shape within ${drift.toFixed(2)}° across 30/60/144 Hz`
  );
  // 5. Attacks and armed running with the runtime layers: the sword stays in the
  // palm, leg bones keep their lengths, the blade never touches the floor while carried.
  const ctrl = new ExplorerControls(new Camera(), new Dom(), world());
  ctrl.avatar = avatar;
  ctrl.spawn(0, 0, Math.PI);
  ctrl.look.keys.add('KeyW');
  for (let i = 0; i < 60; i++) ctrl.update(1 / 60);
  ctrl.look.keys.clear();
  ctrl.requestAttack();
  let grip = 0,
    lowTip = 9;
  for (let i = 0; i < 300; i++) {
    if (i === 20 || i === 50) ctrl.requestAttack();
    if (i === 200) ctrl.look.keys.add('KeyW');
    ctrl.update(1 / 60);
    if (ctrl.combat.visible) {
      const m = swordMatrix(rig, ctrl.position, ctrl.heading, ctrl.combat.equipped),
        model = rig.model(ctrl.position, ctrl.heading);
      grip = Math.max(
        grip,
        len(
          sub(transform(m, [0, RIGHT_GRIP_Y, 0]), transform(mul(model, rig.world[ids.rightHand]), RIGHT_PALM))
        )
      );
      if (!ctrl.combat.attacking && !ctrl.combat.recovering && ctrl.speed > 1)
        lowTip = Math.min(lowTip, bladePoints(m)[1][1] - ctrl.position.y);
    }
    checkLegs();
  }
  assert.ok(grip < 5e-4, `palm attachment ${grip}`);
  assert.ok(lowTip > 0.15 && lowTip < 9, `carried blade tip height ${lowTip}`);
  console.log(
    `Attack and armed run with runtime layers: palm attachment ${(grip * 1000).toFixed(3)} mm, carried tip ≥ ${(lowTip * 100).toFixed(0)} cm above ground; leg bone lengths exact`
  );
  // 6. Underwear tuck: only the listed body vertices move, inward along their normals,
  // and every one of them belongs to a body-material triangle of the fixed model.
  {
    const body = g.json.meshes.find(m => m.name === 'Body.baked'),
      a = body.primitives[0].attributes,
      pos = readAccessor(g, a.POSITION),
      nrm = readAccessor(g, a.NORMAL),
      before = pos.slice();
    assert.equal(pos.length, BODY_VERTEX_COUNT * 3);
    assert.equal(tuckUnderwear(pos, nrm), UNDERWEAR_VERTICES.length);
    const set = new Set(UNDERWEAR_VERTICES);
    for (let v = 0; v < BODY_VERTEX_COUNT; v++) {
      const d = [0, 1, 2].map(k => pos[v * 3 + k] - before[v * 3 + k]);
      if (!set.has(v)) assert.ok(d.every(x => x === 0));
      else
        assert.ok(
          Math.abs(d[0] * nrm[v * 3] + d[1] * nrm[v * 3 + 1] + d[2] * nrm[v * 3 + 2] + UNDERWEAR_TUCK) < 1e-5
        );
    }
    const bodyMat = g.json.materials.findIndex(m => m.name.includes('Body_00'));
    const used = new Set();
    for (const p of body.primitives)
      if (p.material === bodyMat) for (const i of readAccessor(g, p.indices)) used.add(i);
    assert.ok(UNDERWEAR_VERTICES.every(v => used.has(v)));
    assert.match(
      fs.readFileSync('src/engine/NativeAvatar.js', 'utf8'),
      /mesh\.name==='Body\.baked'\)tuckUnderwear\(pos,normal\)/
    );
    assert.equal(springs.joints.filter(j => j.pelvis >= 0).length, 6);
    console.log(
      `Underwear tuck: ${UNDERWEAR_VERTICES.length} vertices ${(UNDERWEAR_TUCK * rig.scale * 100).toFixed(1)} cm inward; 6 skirt panels constrained outward`
    );
  }
  // 7. Walking and brisk walking must not flare the skirt: panel angle from the pelvis
  // "down" axis stays close to the authored (spring-free) skirt.
  {
    const ref = new AvatarRig(g, { ...data, armSwing: 0.68, torsoStability: true, springs: false }),
      panels = rig.nodes
        .map((n, i) => [n.name, i])
        .filter(([n]) => /^J_Sec_[LR]_Skirt(Front|Back|Side)$/.test(n));
    const lift = (r, v) => {
      const c = {
        position: new Vec3(),
        velocity: new Vec3(0, 0, v),
        heading: 0,
        vy: 0,
        combat: { poseWeight: 0 },
        hurt: { time: 0 },
        ground: () => 0,
        frameDistance: v / 60
      };
      r.reset();
      let sum = 0,
        n = 0,
        max = 0;
      for (let f = 0; f < 300; f++) {
        c.position.z += v / 60;
        r.update(1 / 60, v, true, c);
        if (f < 90) continue;
        const H = r.world[ids.hips],
          down = [-H[4], -H[5], -H[6]];
        for (const [, i] of panels) {
          const a = r.world[i],
            b = r.world[r.nodes[i].children[0]],
            d = [b[12] - a[12], b[13] - a[13], b[14] - a[14]],
            ang =
              (Math.acos(
                Math.max(
                  -1,
                  Math.min(1, (d[0] * down[0] + d[1] * down[1] + d[2] * down[2]) / len(d) / len(down))
                )
              ) *
                180) /
              Math.PI;
          sum += ang;
          n++;
          max = Math.max(max, ang);
        }
      }
      return { mean: sum / n, max };
    };
    for (const v of [1.2, 2.1, 3.0]) {
      const a = lift(rig, v),
        b = lift(ref, v);
      assert.ok(
        a.mean < b.mean + 6 && a.max < b.max + 22,
        `skirt flare at ${v} m/s: ${JSON.stringify(a)} vs authored ${JSON.stringify(b)}`
      );
      console.log(
        `Skirt at ${v} m/s: mean ${a.mean.toFixed(0)}° / max ${a.max.toFixed(0)}° from vertical (authored skirt ${b.mean.toFixed(0)}° / ${b.max.toFixed(0)}°)`
      );
    }
  }
  console.log(
    'Foot planting, settle steps, terrain fit, lean/look, spring bones and controller dynamics: PASS'
  );
} finally {
  [globalThis.document, globalThis.window, globalThis.matchMedia] = saved;
}
