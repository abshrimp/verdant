import { clamp, quatBlend, unitQuat, trs, mul, transform } from './math.js';
import { SWORD_BONES, SWORD_CLIPS } from './sword-clips.js';
const smooth = x => {
  x = clamp(x, 0, 1);
  return x * x * (3 - 2 * x);
};
const add = (a, b) => a.map((v, i) => v + b[i]),
  sub = (a, b) => a.map((v, i) => v - b[i]),
  scale = (a, k) => a.map(v => v * k),
  dot = (a, b) => a.reduce((s, v, i) => s + v * b[i], 0),
  cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]],
  norm = a => scale(a, 1 / (Math.hypot(...a) || 1)),
  mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
const inv = ([x, y, z, w]) => [-x, -y, -z, w];
const qmul = ([x, y, z, w], [a, b, c, d]) =>
  unitQuat([
    w * a + x * d + y * c - z * b,
    w * b - x * c + y * d + z * a,
    w * c + x * b - y * a + z * d,
    w * d - x * a - y * b - z * c
  ]);
const rot = (q, p) => {
  const v = q.slice(0, 3),
    t = scale(cross(v, p), 2);
  return add(p, add(scale(t, q[3]), cross(v, t)));
};
const axis = (a, t) => [...scale(norm(a), Math.sin(t / 2)), Math.cos(t / 2)];
function basisQuat(x, y, z) {
  // columns of a proper rotation matrix
  const m00 = x[0],
    m11 = y[1],
    m22 = z[2],
    tr = m00 + m11 + m22;
  let q;
  if (tr > 0) {
    const s = 2 * Math.sqrt(tr + 1);
    q = [(y[2] - z[1]) / s, (z[0] - x[2]) / s, (x[1] - y[0]) / s, s / 4];
  } else if (m00 >= m11 && m00 >= m22) {
    const s = 2 * Math.sqrt(1 + m00 - m11 - m22);
    q = [s / 4, (y[0] + x[1]) / s, (z[0] + x[2]) / s, (y[2] - z[1]) / s];
  } else if (m11 >= m22) {
    const s = 2 * Math.sqrt(1 + m11 - m00 - m22);
    q = [(y[0] + x[1]) / s, s / 4, (z[1] + y[2]) / s, (z[0] - x[2]) / s];
  } else {
    const s = 2 * Math.sqrt(1 + m22 - m00 - m11);
    q = [(z[0] + x[2]) / s, (z[1] + y[2]) / s, s / 4, (x[1] - y[0]) / s];
  }
  return unitQuat(q);
}
// Sword attachment in the right palm.
export const RIGHT_GRIP_Y = 0.22,
  LEFT_GRIP_Y = -0.27;
export const RIGHT_PALM = [0.058, -0.012, 0],
  LEFT_PALM = [-0.058, -0.012, 0];
export const GRIP_TILT = 0.24;
const gripAxis = side => [Math.sin(GRIP_TILT) * (side === 'right' ? 1 : -1), 0, -Math.cos(GRIP_TILT)];
const rad = d => (d * Math.PI) / 180;
// Source sword y=.22 is the centre of the grip; its blade points along +Y.
// Place the hilt in the palm of the original VRM and scale to ~1.1 m in world.
export const SWORD_SCALE = 0.235;
export function swordLocal(equip = 1) {
  const k = SWORD_SCALE * Math.max(0.001, equip),
    dir = gripAxis('right');
  return trs(
    sub(RIGHT_PALM, scale(dir, RIGHT_GRIP_Y * k)),
    qmul(axis([0, 1, 0], -GRIP_TILT), axis([1, 0, 0], -Math.PI / 2)),
    [k, k, k]
  );
}
export function swordMatrix(rig, position, heading, equip = 1) {
  const hand = [...rig.bones].find(([, n]) => n === 'rightHand')?.[0];
  return mul(mul(rig.model(position, heading), rig.world[hand]), swordLocal(equip));
}
export const bladePoints = m => [transform(m, [0, 0.78, 0]), transform(m, [0, 3.859, 0])];

// ---------------------------------------------------------------------------
// Attacks are recorded keyframe animation, not procedural key poses.
// Quaternius Universal Animation Library 2 (CC0): Sword_Regular_A -> B -> C
// form the three-hit combo; A_Rec / B_Rec return to the ready stance when the
// combo is not continued, and C contains its own recovery. The clips were
// retargeted offline to AvatarSample_D (tools/retarget_ual2_sword.py) and carry
// their root travel, which the controller sweeps through collision as before.
// The sword is one-handed, as in the source animation; the free hand balances.
// Cut windows and impact times were measured from the actual blade-tip speed.
const STRIKES = [
  { clip: 'A', rec: 'A_Rec', cut: [0.17, 0.33], impact: 0.25, end: null },
  { clip: 'B', rec: 'B_Rec', cut: [0.2, 0.33], impact: 0.27, end: null },
  { clip: 'C', rec: null, cut: [0.57, 0.77], impact: 0.665, end: 0.87 }
];
export const ATTACKS = Object.freeze(
  STRIKES.map(s => {
    const c = SWORD_CLIPS[s.clip],
      end = s.end ?? c.duration;
    return Object.freeze({
      clip: s.clip,
      rec: s.rec,
      duration: end,
      clipDuration: c.duration,
      cut: [s.cut[0] / end, s.cut[1] / end],
      impact: s.impact / end,
      advance: clipTravel(c, end)
    });
  })
);
export const READY_CLIP = 'A';
// Ready stance: the shared first/last frame of the source combo. Late combo input
// during the first part of a recovery continues with the next strike.
const CHAIN_WINDOW = 0.36,
  ENTRY_BLEND = 0.1,
  CHAIN_BLEND = 0.07,
  EXIT_BLEND = 0.18,
  HOLD_TIME = 3.2;
function clipFrame(clip, time) {
  const f = clamp(time, 0, clip.duration) * clip.fps,
    k = Math.min(clip.frames - 2, Math.floor(f));
  return { k, u: clamp(f - k, 0, 1) };
}
export function clipTravel(clip, time) {
  const { k, u } = clipFrame(clip, time);
  return clip.travel[k] + (clip.travel[k + 1] - clip.travel[k]) * u;
}
export function sampleClip(clip, time) {
  const { k, u } = clipFrame(clip, time),
    B = SWORD_BONES.length,
    rot = new Array(B);
  for (let b = 0; b < B; b++) {
    const o0 = (k * B + b) * 4,
      o1 = o0 + B * 4;
    rot[b] = quatBlend(
      [clip.rot[o0], clip.rot[o0 + 1], clip.rot[o0 + 2], clip.rot[o0 + 3]],
      [clip.rot[o1], clip.rot[o1 + 1], clip.rot[o1 + 2], clip.rot[o1 + 3]],
      u
    );
  }
  return {
    rot,
    hips: [0, 1, 2].map(d => clip.hips[k * 3 + d] + (clip.hips[k * 3 + 3 + d] - clip.hips[k * 3 + d]) * u)
  };
}
export function rootProgress(index, phase) {
  const a = ATTACKS[index];
  return clipTravel(SWORD_CLIPS[a.clip], clamp(phase, 0, 1) * a.duration);
}
export class SwordCombat {
  constructor() {
    this.reset();
  }
  reset() {
    this.index = 0;
    this.elapsed = 0;
    this.attacking = false;
    this.queued = false;
    this.equipped = 0;
    this.hold = 0;
    this.serial = 0;
    this.rootDelta = 0;
    this.recovering = false;
    this.recClip = null;
    this.recTime = 0;
    this.recWeight = 0;
    this.chainBlend = 0;
    this.carrySpeed = null;
    this.entrySerial = -1;
  }
  interrupt() {
    this.attacking = false;
    this.queued = false;
    this.elapsed = 0;
    this.rootDelta = 0;
    this.recovering = false;
    this.recWeight = 0;
    this.carrySpeed = null;
    this.hold = this.visible ? HOLD_TIME : 0;
  }
  get phase() {
    return this.attacking ? clamp(this.elapsed / ATTACKS[this.index].duration, 0, 1) : 0;
  }
  get striking() {
    if (!this.attacking) return false;
    const [a, b] = ATTACKS[this.index].cut;
    return this.phase >= a && this.phase <= b;
  }
  get movement() {
    return this.attacking ? 0 : 1;
  }
  get gripWeight() {
    return this.attacking ? 1 : this.recWeight;
  }
  get poseWeight() {
    return Math.max(this.equipped, this.attacking ? 1 : 0);
  }
  get visible() {
    return this.equipped > 0.015;
  }
  get release() {
    return this.recovering ? this.recWeight : 0;
  }
  request(ground = true) {
    if (!ground) return false;
    if (this.attacking) {
      if (this.index < ATTACKS.length - 1) this.queued = true;
      return true;
    }
    const chain =
      this.recovering &&
      this.recTime < CHAIN_WINDOW &&
      this.recWeight > 0.5 &&
      this.index < ATTACKS.length - 1;
    this.start(chain ? this.index + 1 : 0, chain ? CHAIN_BLEND : ENTRY_BLEND);
    return true;
  }
  start(index, blend) {
    this.index = index;
    this.elapsed = 0;
    this.attacking = true;
    this.queued = false;
    this.recovering = false;
    this.recWeight = 0;
    this.hold = HOLD_TIME;
    this.serial++;
    this.entrySerial = this.serial;
    this.entryBlend = blend;
  }
  update(dt, ground = true, speed = null) {
    dt = clamp(dt, 0, 0.1);
    this.rootDelta = 0;
    if (Number.isFinite(speed) && !this.attacking)
      this.carrySpeed =
        this.carrySpeed === null
          ? speed
          : this.carrySpeed + (speed - this.carrySpeed) * (1 - Math.exp(-dt * 14));
    if (!ground) {
      this.attacking = false;
      this.queued = false;
      this.recovering = false;
      this.recWeight = 0;
      this.hold = 0;
    }
    if (this.attacking) {
      const a = ATTACKS[this.index],
        clip = SWORD_CLIPS[a.clip],
        before = clipTravel(clip, this.elapsed);
      this.elapsed = Math.min(a.duration, this.elapsed + dt);
      this.rootDelta = clipTravel(clip, this.elapsed) - before;
      if (this.elapsed >= a.duration - 1e-9) {
        if (this.queued && this.index < ATTACKS.length - 1) this.start(this.index + 1, CHAIN_BLEND);
        else {
          this.attacking = false;
          this.recovering = true;
          this.recWeight = 1;
          // A and B have separate recovery clips; C continues its own clip.
          if (a.rec) {
            this.recClip = a.rec;
            this.recTime = 0;
          } else {
            this.recClip = a.clip;
            this.recTime = a.duration;
          }
        }
      }
    } else if (this.recovering) {
      const clip = SWORD_CLIPS[this.recClip],
        moving = (this.carrySpeed ?? 0) > 0.35;
      // Moving cancels the recovery smoothly: the legs go back to the gait at once.
      this.recWeight = moving ? Math.max(0, this.recWeight - dt / EXIT_BLEND) : this.recWeight;
      const before = clipTravel(clip, this.recTime);
      this.recTime = Math.min(clip.duration, this.recTime + dt);
      if (!moving) this.rootDelta = (clipTravel(clip, this.recTime) - before) * this.recWeight;
      if (this.recTime >= clip.duration - 1e-9 || this.recWeight <= 0) {
        this.recovering = false;
        this.recWeight = 0;
      }
      this.hold = Math.max(0, this.hold - dt);
    } else this.hold = Math.max(0, this.hold - dt);
    const want = this.attacking || this.recovering || this.hold > 0;
    this.equipped = clamp(this.equipped + (want ? dt / 0.12 : -dt / 0.28), 0, 1);
  }
}
// Armed movement keeps the recorded gait (legs, pelvis, free arm). The sword arm
// keeps its natural swing at reduced amplitude, is held slightly away from the
// thigh, and the forearm/wrist turn the blade to trail low behind the body.
const BLADE_LOCAL = (() => {
  const m = swordLocal(1),
    d = [m[4], m[5], m[6]];
  return norm(d);
})();
const LIFT_UP = 0.5;
const YAW_OUT = 8;
function carryArm(rig, out, ids, speed, weight) {
  if (weight <= 0) return;
  const q = out.rotations,
    upper = ids.rightUpperArm,
    lower = ids.rightLowerArm,
    hand = ids.rightHand,
    shoulder = ids.rightShoulder;
  const fast = smooth((speed - 2.2) / 4);
  // Keep the recorded swing but slightly damped, and carry the arm a little away
  // from the thigh so the blade clears the leg.
  // A little wider at a run so the arm and blade stay clear of the skirt.
  q[upper] = qmul(
    axis([0, 0, 1], rad(-13 - 9 * fast) * weight),
    quatBlend(q[upper], qmul(axis([0, 0, 1], -rad(70)), axis([1, 0, 0], rad(2))), 0.25 * weight)
  );
  if (shoulder !== undefined) q[shoulder] = qmul(axis([0, 0, 1], rad(-3) * weight), q[shoulder]);
  keepHandOutsideSkirt(rig, out, ids, weight);
  // Relaxed low carry: the blade leaves the thumb side of the fist and points
  // forward-down and slightly out, swinging a little with the arm's pendulum.
  const { qs, ps } = hierarchy(rig, out, [hand]),
    blade = rot(qs[hand], BLADE_LOCAL);
  const armDir = norm(sub(ps[hand], ps[upper])),
    swing = Math.atan2(-armDir[2], -armDir[1]);
  const elev = -rad(27 - 9 * fast) + clamp(swing, -0.6, 0.6) * 0.25,
    // Tip forward along the run, only slightly out (it used to point well out).
    yaw = rad(YAW_OUT);
  const aim = [Math.sin(yaw) * Math.cos(elev), Math.sin(elev), -Math.cos(yaw) * Math.cos(elev)];
  // A held sword leaves the fist across the forearm (hammer grip). Aiming the
  // blade at a fixed direction made it line up with the forearm when the arm
  // swung forward, which reads as a reverse grip. Keep the blade mostly square
  // to the forearm, as close to the aim as that allows.
  const a = norm(rot(qs[lower], out.translations[hand])),
    // As the forearm swings forward, the thumb (and blade) turns up rather than
    // sticking out sideways. The rig faces -z.
    lift = Math.max(0, -a[2]) * LIFT_UP,
    tilted = norm([aim[0], aim[1] + lift, aim[2]]),
    along = dot(tilted, a),
    square = norm(sub(tilted, scale(a, along * 0.85))),
    // Keep the tip close to the running direction: little sideways (+x is out).
    want = norm([clamp(square[0], -0.05, 0.22), square[1], square[2]]);
  const full = quatBlend([0, 0, 0, 1], unitQuat([...cross(blade, want), 1 + dot(blade, want)]), weight);
  // Spread the correction: roll about the forearm into pronation, the rest in the wrist.
  const p = dot([full[0], full[1], full[2]], a),
    twist = unitQuat([a[0] * p, a[1] * p, a[2] * p, full[3]]);
  const lowerGlobal = qmul(twist, qs[lower]);
  q[lower] = qmul(inv(qs[upper]), lowerGlobal);
  q[hand] = qmul(inv(lowerGlobal), qmul(full, qs[hand]));
}
// Skirt hem as an ellipse around the hips (model units, measured from the VRM's
// Bottoms material: half width 0.195, depth -0.137..0.150) plus room for the fist
// and the skirt's spring flare.
const SKIRT_CLEAR = 0.245,
  SKIRT_DEPTH = 0.2,
  SKIRT_SOFT = 0.05;
// The running arm swing can carry the fist across the front of the hips, where
// it and the blade pass through the skirt. If the hand would come closer to the
// hip midline than SKIRT_CLEAR, swing the upper arm outward about the body's
// forward axis. A soft limit keeps the motion smooth (no kink at the boundary).
function keepHandOutsideSkirt(rig, out, ids, weight) {
  const upper = ids.rightUpperArm,
    hand = ids.rightHand,
    hips = ids.hips;
  if (hips === undefined) return;
  const q = out.rotations,
    { qs, ps } = hierarchy(rig, out, [hand, hips]);
  const side = Math.sign(ps[upper][0] - ps[hips][0]) || 1;
  const vx = (ps[hand][0] - ps[upper][0]) * side,
    vy = ps[hand][1] - ps[upper][1],
    reach = Math.hypot(vx, vy);
  // The rig faces -z (the carried blade points that way). A fist far in front of
  // the hips may come closer to the midline; behind the hips the blade points
  // forward past the skirt, so the full clearance holds there.
  const ahead = (ps[hips][2] - ps[hand][2]) / SKIRT_DEPTH,
    depth = Math.max(0, ahead);
  if (depth >= 1) return;
  const need = SKIRT_CLEAR * Math.sqrt(1 - depth * depth) - (ps[upper][0] - ps[hips][0]) * side;
  if (vx >= need + SKIRT_SOFT || reach < 1e-4) return;
  const want = Math.min(need + SKIRT_SOFT * Math.exp((vx - need - SKIRT_SOFT) / SKIRT_SOFT), reach * 0.9);
  // Angles measured from straight down in the side plane.
  const from = Math.atan2(vx, -vy),
    to = Math.asin(want / reach),
    delta = (to - from) * weight;
  if (!(delta > 0)) return;
  const parent = qmul(qs[upper], inv(q[upper]));
  q[upper] = qmul(inv(parent), qmul(axis([0, 0, 1], delta * side), qs[upper]));
}
function closeGrip(q, ids, side, weight) {
  const sign = side === 'right' ? 1 : -1;
  for (const digit of ['Index', 'Middle', 'Ring', 'Little'])
    for (const [joint, ang] of [
      ['Proximal', -0.88],
      ['Intermediate', -1.23],
      ['Distal', -0.72]
    ]) {
      const i = ids[side + digit + joint];
      if (i !== undefined) q[i] = quatBlend(q[i], axis([0, 0, 1], ang * sign), weight);
    }
  const ti = ids[side + 'ThumbProximal'];
  if (ti !== undefined)
    q[ti] = quatBlend(q[ti], qmul(axis([0, 1, 0], -0.66 * sign), axis([0, 0, 1], -0.41 * sign)), weight);
  for (const [joint, ang] of [
    ['Intermediate', -0.42],
    ['Distal', -0.26]
  ]) {
    const i = ids[side + 'Thumb' + joint];
    if (i !== undefined) q[i] = quatBlend(q[i], axis([0, 0, 1], ang * sign), weight);
  }
}
function blendClip(rig, out, ids, sample, weight) {
  if (weight <= 0) return;
  const q = out.rotations,
    t = out.translations;
  SWORD_BONES.forEach((b, k) => {
    const i = ids[b];
    if (i !== undefined) q[i] = quatBlend(q[i], sample.rot[k], weight);
  });
  const h = ids.hips;
  t[h] = mix(t[h], sample.hips, weight);
}
// Subtle breathing and weight shift so the held ready stance never freezes.
function breathe(rig, out, ids, clock, weight) {
  if (weight <= 0) return;
  const q = out.rotations,
    b = Math.sin(clock * 2.3),
    s = Math.sin(clock * 0.9);
  for (const [name, k] of [
    ['spine', 0.6],
    ['chest', 0.8],
    ['upperChest', 0.6]
  ]) {
    const i = ids[name];
    if (i !== undefined) q[i] = qmul(q[i], axis([1, 0, 0], rad(-0.9) * b * k * weight));
  }
  const h = ids.hips;
  out.translations[h] = add(out.translations[h], [0.006 * s * weight, 0.004 * b * weight, 0]);
}
export function combatPose(rig, pose, combat, speed = 0, control = null, ground = true) {
  const w = combat?.poseWeight ?? 0;
  if (w <= 0) return pose;
  const ids = rig.motion.ids ?? Object.fromEntries([...rig.bones].map(([i, n]) => [n, i]));
  const out = { rotations: pose.rotations.slice(), translations: pose.translations.slice() },
    q = out.rotations;
  const carrySpeed = ground ? (combat.carrySpeed ?? speed) : Math.max(2.1, speed),
    move = smooth(carrySpeed / 1.2),
    clock = rig.motion.clock ?? 0;
  // Entry: blend from whatever the body was doing when the attack started.
  if (combat.attacking && rig.swordEntry?.serial !== combat.entrySerial)
    rig.swordEntry = {
      serial: combat.entrySerial,
      pose: rig.lastPose ?? pose,
      blend: combat.entryBlend ?? ENTRY_BLEND
    };
  // 1) armed locomotion / ready stance
  const readyW = ground ? w * (1 - move) : 0;
  if (readyW > 0) {
    blendClip(rig, out, ids, sampleClip(SWORD_CLIPS[READY_CLIP], 0), readyW);
    breathe(rig, out, ids, clock, readyW);
  }
  carryArm(rig, out, ids, carrySpeed, w * move * (combat.attacking ? 0 : 1 - combat.recWeight));
  // 2) recovery and strikes override the base completely while they play
  if (combat.recovering && ground) {
    blendClip(rig, out, ids, sampleClip(SWORD_CLIPS[combat.recClip], combat.recTime), combat.recWeight);
  }
  if (combat.attacking && ground) {
    const a = ATTACKS[combat.index],
      sample = sampleClip(SWORD_CLIPS[a.clip], combat.elapsed),
      e = rig.swordEntry,
      k = e ? smooth(combat.elapsed / Math.max(0.01, e.blend)) : 1;
    if (e && k < 1) {
      const from = { rotations: e.pose.rotations.slice(), translations: e.pose.translations.slice() };
      blendClip(rig, from, ids, sample, k);
      SWORD_BONES.forEach(b => {
        const i = ids[b];
        if (i !== undefined) q[i] = from.rotations[i];
      });
      out.translations[ids.hips] = from.translations[ids.hips];
    } else blendClip(rig, out, ids, sample, 1);
  }
  closeGrip(q, ids, 'right', w);
  return out;
}
function hierarchy(rig, pose, indices) {
  const qs = [],
    ps = [];
  function calc(i) {
    if (qs[i]) return;
    const p = rig.parents[i],
      q = pose.rotations[i],
      t = pose.translations[i];
    if (p < 0) {
      qs[i] = q;
      ps[i] = t;
    } else {
      calc(p);
      qs[i] = qmul(qs[p], q);
      ps[i] = add(ps[p], rot(qs[p], t));
    }
  }
  for (const i of indices) if (i !== undefined) calc(i);
  return { qs, ps };
}
function triangle(S, raw, pole, a, b, blade = null) {
  const d0 = sub(raw, S),
    dir = norm(d0),
    dist = clamp(Math.hypot(...d0), Math.abs(a - b) + 0.014, a + b - (blade ? 0.035 : 0.007));
  let bend = norm(sub(pole, scale(dir, dot(pole, dir))));
  if (Math.hypot(...bend) < 0.1) bend = norm(cross(dir, [1, 0, 0]));
  const along = (a * a + dist * dist - b * b) / (2 * dist),
    h = Math.sqrt(Math.max(0, a * a - along * along));
  // Optimize the elbow circle for a more neutral wrist without moving the hand.
  if (blade)
    for (let i = 0; i < 8; i++) {
      const tangent = norm(cross(dir, bend)),
        err = ((dist - along) * dot(dir, blade) - h * dot(bend, blade)) / b,
        grad = (-h * dot(tangent, blade)) / b,
        step = clamp(-2.2 * err * grad, -0.36, 0.36);
      bend = norm(add(scale(bend, Math.cos(step)), scale(tangent, Math.sin(step))));
    }
  return { E: add(S, add(scale(dir, along), scale(bend, h))), H: add(S, scale(dir, dist)), bend };
}
function oriented(direction, reference, localDirection, localReference) {
  const x = norm(direction),
    z = norm(cross(x, reference)),
    y = norm(cross(z, x)),
    lx = norm(localDirection),
    lz = norm(cross(lx, localReference)),
    ly = norm(cross(lz, lx));
  return qmul(basisQuat(x, y, z), inv(basisQuat(lx, ly, lz)));
}
function leg(rig, out, ids, side, target, yaw, weight, rotation = null, heel = 0) {
  const q = out.rotations,
    t = out.translations,
    upper = ids[side + 'UpperLeg'],
    lower = ids[side + 'LowerLeg'],
    foot = ids[side + 'Foot'];
  if ([upper, lower, foot].some(i => i === undefined)) return;
  const { qs, ps } = hierarchy(rig, out, [upper]),
    S = ps[upper],
    pole = [Math.sin(yaw) * -0.6, 0, -1],
    { E, H } = triangle(S, target, pole, Math.hypot(...t[lower]), Math.hypot(...t[foot]));
  const normal = norm(cross(sub(H, S), sub(E, S))),
    refUpper = norm(cross(normal, sub(E, S))),
    refLower = norm(cross(normal, sub(H, E)));
  const uq = oriented(sub(E, S), refUpper, t[lower], [0, 0, -1]),
    lq = oriented(sub(H, E), refLower, t[foot], [0, 0, -1]),
    fq = rotation ?? axis([0, 1, 0], yaw);
  // Local rotations reconstruct the two-bone triangle and a flat shoe.
  q[upper] = quatBlend(q[upper], qmul(inv(qs[rig.parents[upper]]), uq), weight);
  q[lower] = quatBlend(q[lower], qmul(inv(uq), lq), weight);
  q[foot] = quatBlend(q[foot], qmul(inv(lq), fq), weight);
  if (ids[side + 'Toes'] !== undefined)
    q[ids[side + 'Toes']] = quatBlend(q[ids[side + 'Toes']], axis([1, 0, 0], heel * 0.85), weight);
}

// Grounded hit reaction uses a short, directional recoil, followed by a brace
// and recovery. Feet are solved with the existing anatomical leg IK.
export function staggerPose(rig, pose, control, ground) {
  const h = control?.hurt;
  if (!h || h.time <= 0) return pose;
  const t = clamp(1 - h.time / h.duration, 0, 1),
    attack = smooth(t / 0.12),
    recover = 1 - smooth((t - 0.26) / 0.74),
    w = attack * recover;
  if (w <= 0) return pose;
  const ids = Object.fromEntries([...rig.bones].map(([i, n]) => [n, i])),
    out = { rotations: pose.rotations.slice(), translations: pose.translations.slice() },
    q = out.rotations,
    tr = out.translations;
  const forward = h.dx * Math.sin(control.heading) + h.dz * Math.cos(control.heading),
    side = h.dx * Math.cos(control.heading) - h.dz * Math.sin(control.heading);
  const addRotation = (name, x, y, z) => {
    const i = ids[name];
    if (i !== undefined)
      q[i] = qmul(q[i], qmul(axis([1, 0, 0], x * w), qmul(axis([0, 1, 0], y * w), axis([0, 0, 1], z * w))));
  };
  const footPositions = ground ? hierarchy(rig, pose, [ids.leftFoot, ids.rightFoot]).ps : null;
  addRotation('hips', -0.24 * forward, 0.18 * side, 0.18 * side);
  addRotation('spine', -0.42 * forward, 0.27 * side, 0.22 * side);
  addRotation('chest', -0.3 * forward, 0.22 * side, 0.14 * side);
  addRotation('upperChest', -0.16 * forward, 0.1 * side, 0.09 * side);
  addRotation('neck', 0.2 * forward, -0.1 * side, -0.08 * side);
  addRotation('leftShoulder', 0, 0.12, 0.16);
  addRotation('rightShoulder', 0, -0.1, -0.13);
  addRotation('leftUpperArm', -0.22, 0.38, 0.36);
  addRotation('rightUpperArm', -0.15, -0.3, -0.28);
  addRotation('leftLowerArm', 0, 0.22, -0.08);
  addRotation('rightLowerArm', 0, -0.2, 0.08);
  if (ground && footPositions) {
    tr[ids.hips] = add(tr[ids.hips], [side * 0.035 * w, -0.075 * w, forward * 0.04 * w]);
    for (const s of ['left', 'right']) {
      const i = ids[s + 'Foot'];
      if (footPositions[i]) leg(rig, out, ids, s, footPositions[i], s === 'left' ? 0.09 : -0.09, w);
    }
  }
  if (h.entryPose && t < 0.18) {
    const a = smooth(t / 0.18);
    for (let i = 0; i < q.length; i++) {
      q[i] = quatBlend(h.entryPose.rotations[i], q[i], a);
      tr[i] = mix(h.entryPose.translations[i], tr[i], a);
    }
  }
  return out;
}
