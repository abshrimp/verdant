import { clamp, quatBlend } from './math.js';
import { GAIT_SPEED } from './avatar-motion.js';
import { flightPhase } from './jump-timing.js';
import { ArmSwing } from './arm-swing.js';
import { TorsoStability } from './torso-stability.js';
const blend3 = (a, b, t) => a.map((x, i) => x + (b[i] - x) * t);
const damp = (dt, hz) => 1 - Math.exp(-dt * hz);
const mix = (a, b, t) => a + (b - a) * t;
const smooth = x => {
  x = clamp(x, 0, 1);
  return x * x * (3 - 2 * x);
};
// Curves are baked from the backwards travel of the actual shoe contact points.
// Values are metres, not guessed animation speeds. Each clip spans one stride.
export function distanceAtPhase(c, phase) {
  const p = clamp(phase, 0, 1),
    a = c.distanceCurve;
  if (!a || a.length < 2) return p * (c.strideMeters ?? c.duration * (c.strideSpeed || 1));
  const k = p * (a.length - 1),
    i = Math.min(a.length - 2, Math.floor(k));
  return mix(a[i], a[i + 1], k - i);
}
export function gaitBlend(clips, speed, gait = GAIT_SPEED) {
  if (speed <= gait.walk) return { a: clips.walk, b: clips.walk, f: 0, keys: ['walk', 'walk'] };
  if (speed <= gait.jog)
    return {
      a: clips.walk,
      b: clips.jog,
      f: smooth((speed - gait.walk) / (gait.jog - gait.walk)),
      keys: ['walk', 'jog']
    };
  return {
    a: clips.jog,
    b: clips.sprint ?? clips.jog,
    f: smooth((speed - gait.jog) / (gait.sprint - gait.jog)),
    keys: ['jog', clips.sprint ? 'sprint' : 'jog']
  };
}
export function advancePhase(phase, distance, blend, amplitude = 1) {
  const curve = p =>
    mix(distanceAtPhase(blend.a, p), distanceAtPhase(blend.b, p), blend.f) * Math.max(0.08, amplitude);
  const total = Math.max(0.001, curve(1));
  let desired = (curve(phase) + Math.max(0, distance)) % total;
  let lo = 0,
    hi = 1;
  for (let i = 0; i < 20; i++) {
    const mid = (lo + hi) * 0.5;
    if (curve(mid) < desired) lo = mid;
    else hi = mid;
  }
  return (lo + hi) * 0.5;
}
// Recorded motion drives every joint. No frame-by-frame synthetic leg planning.
export class ClipMotion {
  constructor(rig, data) {
    this.rig = rig;
    this.clips = data.clips;
    this.gaitSpeeds = data.gaitSpeeds ?? GAIT_SPEED;
    this.airTiming = data.airTiming;
    this.ids = Object.fromEntries([...rig.bones].map(([i, n]) => [n, i]));
    this.armSwing = data.armSwing == null ? null : new ArmSwing(rig, this.ids, data.armSwing);
    this.restQ = rig.nodes.map(n => n.rotation || [0, 0, 0, 1]);
    this.restT = rig.nodes.map(n => n.translation || [0, 0, 0]);
    this.torsoStability = data.torsoStability
      ? new TorsoStability(rig, this.ids, this.clips, (key, time) => this.sample(key, time))
      : null;
    this.reset();
  }
  reset() {
    this.phase = 0;
    this.clock = 0;
    this.airTime = 0;
    this.landTime = Infinity;
    this.wasGround = true;
    this.pose = null;
    this.speed = 0;
    this.takeoffPose = null;
    this.landingPose = null;
    this.lastDistance = 0;
    this.jumpKey = 'jump';
    this.landKey = 'land';
    this.airPhase = 0;
  }
  sample(key, time, loop = true) {
    const c = this.clips[key],
      t = loop ? ((time % c.duration) + c.duration) % c.duration : clamp(time, 0, c.duration);
    let lo = 0,
      hi = c.times.length - 1;
    while (hi - lo > 1) {
      const m = (lo + hi) >> 1;
      if (c.times[m] <= t) lo = m;
      else hi = m;
    }
    const u = clamp((t - c.times[lo]) / Math.max(1e-8, c.times[hi] - c.times[lo]), 0, 1);
    const rotations = this.restQ.slice(),
      translations = this.restT.slice();
    for (const [bone, a] of Object.entries(c.rotations)) {
      const i = this.ids[bone];
      if (i === undefined) continue;
      rotations[i] = quatBlend(a.slice(lo * 4, lo * 4 + 4), a.slice(hi * 4, hi * 4 + 4), u);
    }
    translations[this.ids.hips] = blend3(
      c.hips.slice(lo * 3, lo * 3 + 3),
      c.hips.slice(hi * 3, hi * 3 + 3),
      u
    );
    const pose = { rotations, translations };
    return this.armSwing && ['walk', 'jog', 'sprint'].includes(key) ? this.armSwing.apply(pose) : pose;
  }
  mix(a, b, t) {
    return {
      rotations: a.rotations.map((q, i) => quatBlend(q, b.rotations[i], t)),
      translations: a.translations.map((p, i) => blend3(p, b.translations[i], t))
    };
  }
  step(dt, speed, ground, controls) {
    dt = clamp(dt, 0, 0.1);
    this.clock += dt;
    const measured =
      controls?.hurt?.time > 0
        ? 0
        : Number.isFinite(controls?.frameDistance)
          ? Math.max(0, controls.frameDistance)
          : Math.max(0, speed) * dt;
    this.lastDistance = measured;
    const v = dt > 0 ? measured / dt : Math.max(0, speed);
    // Smooth only style/clip selection, not the whole moving pose: temporal pose
    // filtering previously attenuated the foot trajectory and worsened sliding.
    this.speed += (v - this.speed) * damp(dt, 18);
    if (v === 0 && this.speed < 0.03) this.speed = 0;
    if (!ground && this.wasGround) {
      this.airTime = 0;
      this.landTime = Infinity;
      this.takeoffPose = this.pose;
      const moving = this.airTiming && v >= this.airTiming.movingThreshold && this.clips.jumpMoving;
      this.jumpKey = moving ? 'jumpMoving' : 'jump';
      this.landKey = moving ? 'landMoving' : 'land';
      this.airPhase = 0;
    }
    if (ground && !this.wasGround) {
      this.landTime = 0;
      this.landingPose = this.pose;
    }
    this.wasGround = ground;
    this.airTime += dt;
    this.landTime += dt;
    const blend = gaitBlend(this.clips, this.speed, this.gaitSpeeds),
      amplitude = clamp(this.speed / 0.7, 0, 1);
    if (ground && measured > 1e-6) this.phase = advancePhase(this.phase, measured, blend, amplitude);
    const first = this.sample(blend.keys[0], this.phase * blend.a.duration),
      second =
        blend.keys[0] === blend.keys[1] ? first : this.sample(blend.keys[1], this.phase * blend.b.duration);
    let target = this.mix(first, second, blend.f);
    if (this.torsoStability) target = this.torsoStability.apply(target, blend);
    target = this.mix(this.sample('idle', this.clock), target, amplitude);
    if (this.airTiming?.mode === 'physics') {
      if (!ground) {
        const c = this.clips[this.jumpKey],
          p = flightPhase(controls?.vy, this.airTime, controls?.airborneFromJump !== false);
        this.airPhase = Math.max(this.airPhase, p);
        target = this.sample(this.jumpKey, c.duration * this.airPhase, false);
        const fade = this.airTiming.takeoffBlendSeconds;
        if (this.takeoffPose && this.airTime < fade)
          target = this.mix(this.takeoffPose, target, smooth(this.airTime / fade));
      } else if (this.landTime < this.clips[this.landKey].duration) {
        const c = this.clips[this.landKey],
          t = this.landTime,
          fade = Math.min(0.08, c.duration * 0.25);
        let impact = this.sample(this.landKey, t, false);
        if (this.landingPose && t < fade) impact = this.mix(this.landingPose, impact, smooth(t / fade));
        const recovery = c.duration * (1 - this.airTiming.landingBlendFraction);
        target = this.mix(impact, target, smooth((t - recovery) / (c.duration - recovery)));
      }
    } else if (!ground) {
      const c = this.clips.jump;
      target = this.sample('jump', Math.min(c.duration * 0.95, this.airTime), false);
      if (this.takeoffPose && this.airTime < 0.12)
        target = this.mix(this.takeoffPose, target, smooth(this.airTime / 0.12));
    } else if (this.landTime < 0.22) {
      let impact = this.sample('land', Math.min(this.landTime, this.clips.land.duration), false);
      if (this.landingPose && this.landTime < 0.07)
        impact = this.mix(this.landingPose, impact, smooth(this.landTime / 0.07));
      target = this.mix(impact, target, smooth(this.landTime / 0.22));
    }
    this.pose = target;
    return target;
  }
}
