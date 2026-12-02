// Runtime "naturalness" layer for the fixed VRM, applied after the recorded gait,
// sword and stagger poses. Recorded joint motion is kept; this layer only adds the
// things a looping clip cannot know about:
//  * foot planting: a foot in ground contact stays where it touched down (world
//    space), pivots on the ball of the foot when the body turns, and is re-placed
//    with a short lifted step when it falls too far behind (stops, pivots, knockback);
//  * terrain fitting: each foot is put on the local ground height and slope, and the
//    pelvis drops to let the lower foot reach it;
//  * whole-body lean into the measured horizontal acceleration (turns lean inwards,
//    braking leans back, accelerating leans forward), pivoting about the feet;
//  * head stabilisation and look-ahead: the head turns into a turn before the trunk,
//    stays more upright than the torso, and glances where the camera looks when idle.
// References: inward body lean while running a curve to produce the centripetal
// force (Ishimura & Sakurai; Churchill et al.), head anticipation in curved walking
// (Grasso, Berthoz et al. 1996/1998; Hicheur et al. 2005), COM kept posterior when
// terminating running (Cesar & Sigward 2015), foot locking/orientation warping as used
// by distance-matched game locomotion.
import { clamp } from './math.js';

const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]],
  sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
  scale = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
  len = a => Math.hypot(a[0], a[1], a[2]),
  norm = a => scale(a, 1 / (len(a) || 1));
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const qmul = ([x, y, z, w], [a, b, c, d]) => [
  w * a + x * d + y * c - z * b,
  w * b - x * c + y * d + z * a,
  w * c + x * b - y * a + z * d,
  w * d - x * a - y * b - z * c
];
const qinv = ([x, y, z, w]) => [-x, -y, -z, w];
const qnorm = q => {
  const n = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
  return [q[0] / n, q[1] / n, q[2] / n, q[3] / n];
};
const rot = (q, v) => {
  const u = [q[0], q[1], q[2]],
    t = scale(cross(u, v), 2);
  return add(v, add(scale(t, q[3]), cross(u, t)));
};
const axisAngle = (a, t) => {
  const s = Math.sin(t / 2);
  return [a[0] * s, a[1] * s, a[2] * s, Math.cos(t / 2)];
};
const rx = t => axisAngle([1, 0, 0], t),
  ry = t => axisAngle([0, 1, 0], t),
  rz = t => axisAngle([0, 0, 1], t);
const I = [0, 0, 0, 1];
function fromTo(a, b) {
  a = norm(a);
  b = norm(b);
  const d = dot(a, b);
  if (d < -0.999999) {
    let axis = cross([1, 0, 0], a);
    if (len(axis) < 1e-6) axis = cross([0, 1, 0], a);
    return [...norm(axis), 0];
  }
  return qnorm([...cross(a, b), 1 + d]);
}
function nlerp(a, b, t) {
  const s = dot(a, b) + a[3] * b[3] < 0 ? -1 : 1;
  return qnorm(a.map((v, i) => v + (b[i] * s - v) * t));
}
const mix = (a, b, t) => a + (b - a) * t,
  mix3 = (a, b, t) => [mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t)];
const smooth = x => {
    x = clamp(x, 0, 1);
    return x * x * (3 - 2 * x);
  },
  smoother = x => {
    x = clamp(x, 0, 1);
    return x * x * x * (x * (6 * x - 15) + 10);
  };
const damp = (dt, k) => 1 - Math.exp(-dt * k),
  wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
const G = 9.81;

export const NATURAL_MOTION = Object.freeze({
  leanGain: 0.55,
  maxRoll: 0.21,
  maxPitchForward: 0.11,
  maxPitchBack: 0.13,
  lockToe: 0.014,
  releaseToe: 0.026,
  lockAnkle: 0.065,
  releaseAnkle: 0.085,
  forcedRelease: 0.17,
  maxFootYaw: 0.62,
  settleError: 0.075,
  settleYaw: 0.42,
  maxHipDrop: 0.24,
  maxStretchDrop: 0.13,
  lookAhead: 0.17,
  maxLookYaw: 0.9
});

export class NaturalMotion {
  constructor(rig) {
    this.rig = rig;
    const ids = (this.ids = Object.fromEntries([...rig.bones].map(([i, n]) => [n, i])));
    const nodes = rig.nodes;
    const T = i => (nodes[i].translation ?? [0, 0, 0]).slice();
    this.legs = ['left', 'right'].map(side => {
      const upper = ids[side + 'UpperLeg'],
        lower = ids[side + 'LowerLeg'],
        foot = ids[side + 'Foot'],
        toes = ids[side + 'Toes'];
      return {
        side,
        upper,
        lower,
        foot,
        toes,
        l1: len(T(lower)),
        l2: len(T(foot)),
        toeOff: toes !== undefined ? T(toes) : [0, -0.07, -0.1]
      };
    });
    this.ready =
      this.legs.every(l => [l.upper, l.lower, l.foot].every(i => i !== undefined)) && ids.hips !== undefined;
    // Rest (bind) heights of the ankle and the ball of the foot above the floor.
    const restPos = i => {
      let p = [0, 0, 0];
      for (let k = i; k >= 0; k = rig.parents[k]) p = add(p, T(k));
      return p;
    };
    if (this.ready) {
      this.ankleRest = restPos(this.legs[0].foot)[1];
      this.toeRest = this.ankleRest + this.legs[0].toeOff[1];
    }
    this.chain = ['hips', 'spine', 'chest', 'upperChest', 'neck', 'head']
      .map(n => ids[n])
      .filter(i => i !== undefined);
    this.reset();
  }
  reset() {
    this.state = null;
  }
  init(control) {
    const p = control.position;
    this.state = {
      lastPos: [p.x, p.y, p.z],
      lastHeading: control.heading,
      vel: [0, 0, 0],
      prevVel: [0, 0, 0],
      acc: [0, 0, 0],
      roll: 0,
      pitch: 0,
      yawRate: 0,
      lookYaw: 0,
      lookPitch: 0,
      idle: 0,
      adapt: 1,
      landT: 9,
      wasGround: true,
      hipOffset: 0,
      cool: 0,
      feet: this.legs.map(() => ({ mode: 'free', lock: null, lockHeading: 0, align: 0, swing: null, yaw: 0 }))
    };
  }
  apply(pose, dt, control, ground = true, speed = 0) {
    if (!this.ready || !control?.position) return pose;
    dt = clamp(Number.isFinite(dt) ? dt : 0, 0, 0.05);
    const rig = this.rig,
      s = rig.scale,
      P = control.position,
      heading = control.heading,
      R = ry(heading + Math.PI),
      Ri = qinv(R),
      base = [P.x, P.y + rig.offset, P.z];
    if (!this.state || Math.hypot(P.x - this.state.lastPos[0], P.z - this.state.lastPos[2]) > 2.5)
      this.init(control);
    const st = this.state,
      cfg = NATURAL_MOTION;
    const toWorld = l => add(base, rot(R, scale(l, s))),
      toLocal = w => scale(rot(Ri, sub(w, base)), 1 / s);
    const groundW = (x, z) => {
      const g = control.footGround ? control.footGround(x, z) : control.ground ? control.ground(x, z) : P.y;
      return Number.isFinite(g) ? g : P.y;
    };
    const groundDelta = (x, z) => clamp(groundW(x, z) - P.y, -0.4, 0.4);
    const attacking = !!control.combat?.attacking,
      hurt = (control.hurt?.time ?? 0) > 0,
      combatW = clamp(control.combat?.poseWeight ?? 0, 0, 1);

    // --- Measured motion of the character controller (what the body has to react to).
    if (dt > 0) {
      const v = [(P.x - st.lastPos[0]) / dt, 0, (P.z - st.lastPos[2]) / dt];
      st.prevVel = st.vel;
      st.vel = mix3(st.vel, v, damp(dt, 18));
      const a = scale(sub(st.vel, st.prevVel), 1 / dt);
      st.acc = mix3(st.acc, [clamp(a[0], -40, 40), 0, clamp(a[2], -40, 40)], damp(dt, 9));
      st.yawRate = mix(st.yawRate, clamp(wrap(heading - st.lastHeading) / dt, -9, 9), damp(dt, 10));
    }
    st.lastPos = [P.x, P.y, P.z];
    st.lastHeading = heading;
    const hspeed = len(st.vel),
      moving = smooth(hspeed / 0.9),
      fwd = [Math.sin(heading), 0, Math.cos(heading)],
      right = rot(R, [1, 0, 0]);
    st.adapt = mix(st.adapt, ground ? 1 : 0, damp(dt, ground ? 22 : 12));
    // The recorded landing clips move the feet while absorbing the impact; let planted
    // feet follow them briefly instead of fighting the authored recovery.
    if (ground && !st.wasGround) st.landT = 0;
    st.wasGround = ground;
    st.landT += dt;
    const landing = ground && st.landT < 0.42;
    const steady = (ground ? 1 : 0) * (attacking ? 0 : 1) * (hurt ? 0 : 1);
    const aF = dot(st.acc, fwd),
      aR = dot(st.acc, right);
    const pitchT =
      clamp(Math.atan(aF / G) * cfg.leanGain, -cfg.maxPitchBack, cfg.maxPitchForward) *
      smooth(hspeed / 0.5) *
      steady;
    const rollT = clamp(Math.atan(aR / G) * cfg.leanGain, -cfg.maxRoll, cfg.maxRoll) * moving * steady;
    st.pitch = mix(st.pitch, pitchT, damp(dt, 8));
    st.roll = mix(st.roll, rollT, damp(dt, 7));
    // Head leads the turn; when standing it follows the camera's view direction.
    st.idle = hspeed < 0.3 && ground && !attacking ? st.idle + dt : 0;
    let lookYawT = clamp(st.yawRate * cfg.lookAhead, -0.45, 0.45) * moving,
      lookPitchT = 0;
    const look = control.look;
    if (look && Number.isFinite(look.yaw)) {
      const rel = wrap(look.yaw + Math.PI - heading),
        facing = 1 - smooth((Math.abs(rel) - 1.3) / 0.45),
        idleW = smooth((st.idle - 0.5) / 0.9) * (1 - moving) * facing;
      lookYawT += clamp(rel, -cfg.maxLookYaw, cfg.maxLookYaw) * idleW;
      lookPitchT = clamp((look.pitch ?? 0) * 0.45, -0.28, 0.14) * idleW;
    }
    const lookGate = (1 - combatW) * (hurt ? 0 : 1);
    st.lookYaw = mix(st.lookYaw, lookYawT * lookGate, damp(dt, 5.5));
    st.lookPitch = mix(st.lookPitch, lookPitchT * lookGate, damp(dt, 5));

    // --- Animated (recorded) pose, before any of the corrections below.
    const rotations = pose.rotations.slice(),
      translations = pose.translations.slice(),
      out = { ...pose, rotations, translations };
    const gq = [],
      gp = [],
      par = rig.parents;
    const calc = i => {
      if (gq[i]) return;
      const p = par[i];
      if (p < 0) {
        gq[i] = rotations[i];
        gp[i] = translations[i];
        return;
      }
      calc(p);
      gq[i] = qnorm(qmul(gq[p], rotations[i]));
      gp[i] = add(gp[p], rot(gq[p], translations[i]));
    };
    const anim = this.legs.map(l => {
      calc(l.foot);
      const A = gp[l.foot],
        Q = gq[l.foot];
      return { A, Q, T: add(A, rot(Q, l.toeOff)) };
    });

    // --- Lean about the floor under the pelvis, then distribute the rest up the spine.
    const hips = this.ids.hips,
      hp = par[hips];
    calc(hips);
    const parentQ = hp < 0 ? I : gq[hp],
      parentP = hp < 0 ? [0, 0, 0] : gp[hp];
    const pelvisLean = qmul(rx(-st.pitch * 0.35), rz(-st.roll * 0.8)),
      pivot = [gp[hips][0], 0, gp[hips][2]];
    let hipsP = add(pivot, rot(pelvisLean, sub(gp[hips], pivot)));
    const hipsQ = qnorm(qmul(pelvisLean, gq[hips]));
    hipsP[1] += st.hipOffset;
    rotations[hips] = qnorm(qmul(qinv(parentQ), hipsQ));
    translations[hips] = rot(qinv(parentQ), sub(hipsP, parentP));
    const gq2 = [],
      gp2 = [];
    const calc2 = i => {
      if (gq2[i]) return;
      const p = par[i];
      if (p < 0) {
        gq2[i] = rotations[i];
        gp2[i] = translations[i];
        return;
      }
      calc2(p);
      gq2[i] = qnorm(qmul(gq2[p], rotations[i]));
      gp2[i] = add(gp2[p], rot(gq2[p], translations[i]));
    };
    const spineShare = {
      spine: [0.3, 0.2, 0.08, 0.1],
      chest: [0.3, 0.2, 0.12, 0.12],
      upperChest: [0.2, 0.1, 0.15, 0.13],
      neck: [-0.25, -0.3, 0.25, 0.3],
      head: [-0.2, -0.3, 0.4, 0.7]
    };
    for (const name of ['spine', 'chest', 'upperChest', 'neck', 'head']) {
      const i = this.ids[name];
      if (i === undefined) continue;
      const [kp, kr, ky, kl] = spineShare[name];
      const q = qmul(
        ry(st.lookYaw * ky),
        qmul(
          rx(-st.pitch * 0.65 * kp + (name === 'neck' || name === 'head' ? st.lookPitch * kl : 0)),
          rz(-st.roll * kr)
        )
      );
      calc2(par[i]);
      const pq = gq2[par[i]];
      rotations[i] = qnorm(qmul(qmul(qmul(qinv(pq), q), pq), rotations[i]));
    }

    // --- Foot contact, locking and re-stepping (world space).
    const feet = st.feet,
      targets = [];
    for (let k = 0; k < 2; k++) {
      const leg = this.legs[k],
        f = feet[k],
        a = anim[k],
        toeW = toWorld(a.T),
        animH = a.T[1] * s;
      const adaptedY = (x, z, h) => base[1] + h + st.adapt * groundDelta(x, z);
      const contact =
        ground &&
        (f.mode === 'locked'
          ? !(a.T[1] > this.toeRest + cfg.releaseToe || a.A[1] > this.ankleRest + cfg.releaseAnkle)
          : a.T[1] < this.toeRest + cfg.lockToe && a.A[1] < this.ankleRest + cfg.lockAnkle);
      let target,
        yaw = 0;
      const startSwing = (from, fromYaw, duration, lift) => {
        f.mode = 'swing';
        f.swing = { from, fromYaw, t: 0, dur: duration, lift };
        f.lock = null;
      };
      if (f.mode === 'locked') {
        if (landing && hspeed < 1.2) {
          const k = damp(dt, 14);
          f.lock = [mix(f.lock[0], toeW[0], k), mix(f.lock[1], toeW[2], k)];
        }
        target = [f.lock[0], adaptedY(f.lock[0], f.lock[1], animH), f.lock[1]];
        yaw = wrap(f.lockHeading - heading);
        const err = Math.hypot(f.lock[0] - toeW[0], f.lock[1] - toeW[2]);
        f.err = err;
        f.yaw = yaw;
        if (!ground) startSwing(target, yaw, 0.1, 0);
        else if (!contact)
          startSwing(target, yaw, clamp(0.1 + 0.6 * err, 0.08, 0.26), Math.min(0.05, 0.35 * err));
        else if (err > cfg.forcedRelease + 0.03 * hspeed || Math.abs(yaw) > cfg.maxFootYaw)
          startSwing(target, yaw, clamp(0.16 + 0.45 * err, 0.16, 0.3), clamp(0.25 * err + 0.02, 0.02, 0.07));
      }
      if (f.mode === 'swing') {
        const w = f.swing;
        w.t += dt;
        const u = clamp(w.t / Math.max(0.01, w.dur), 0, 1),
          e = smoother(u);
        const end = [toeW[0], adaptedY(toeW[0], toeW[2], animH), toeW[2]];
        target = mix3(w.from, end, e);
        target[1] += w.lift * Math.sin(Math.PI * u);
        yaw = w.fromYaw * (1 - e);
        if (u >= 1) f.mode = 'free';
      }
      if (f.mode === 'free') {
        target = [toeW[0], adaptedY(toeW[0], toeW[2], animH), toeW[2]];
        yaw = 0;
        if (contact) {
          f.mode = 'locked';
          f.lock = [target[0], target[2]];
          f.lockHeading = heading;
          f.err = 0;
          f.yaw = 0;
        }
      }
      f.align = mix(
        f.align,
        (f.mode === 'locked' || (f.mode === 'free' && contact) ? 1 : 0) * st.adapt,
        damp(dt, f.mode === 'swing' ? 10 : 16)
      );
      targets.push({ target, yaw, contact });
    }
    // Settling steps once the body has (nearly) stopped: move the foot that is
    // furthest from the animated stance, one foot at a time.
    st.cool = Math.max(0, st.cool - dt);
    if (
      ground &&
      !landing &&
      !attacking &&
      hspeed < 0.35 &&
      st.cool <= 0 &&
      feet.every(f => f.mode === 'locked')
    ) {
      let pick = -1,
        worst = 0;
      for (let k = 0; k < 2; k++) {
        const f = feet[k],
          score = Math.max(f.err / cfg.settleError, Math.abs(f.yaw) / cfg.settleYaw);
        if (score > 1 && score > worst) {
          worst = score;
          pick = k;
        }
      }
      if (pick >= 0) {
        const f = feet[pick],
          t = targets[pick],
          dur = clamp(0.24 + 0.5 * f.err, 0.24, 0.38);
        f.mode = 'swing';
        f.swing = {
          from: t.target.slice(),
          fromYaw: t.yaw,
          t: 0,
          dur,
          lift: clamp(0.035 + 0.12 * f.err, 0.035, 0.065)
        };
        f.lock = null;
        st.cool = dur + 0.06;
      }
    }

    // --- Pelvis height: let the lower foot reach the ground and keep planted legs
    // inside their reach, then solve each leg as a two-bone chain.
    const footData = this.legs.map((leg, k) => {
      const { target, yaw } = targets[k],
        f = feet[k],
        a = anim[k];
      const e = 0.17,
        x = target[0],
        z = target[2],
        n = norm([
          -(groundW(x + e, z) - groundW(x - e, z)) / (2 * e),
          1,
          -(groundW(x, z + e) - groundW(x, z - e)) / (2 * e)
        ]);
      const align = nlerp(I, fromTo([0, 1, 0], rot(Ri, n)), clamp(f.align, 0, 1) * 0.85);
      const Q = qnorm(qmul(ry(yaw), qmul(align, a.Q))),
        toeL = toLocal(target);
      const planted = f.mode === 'locked' || targets[k].contact;
      // Continuous "planted" weight, so the reach easing below does not jump
      // when a foot locks or lifts.
      f.firm = mix(f.firm ?? 1, planted ? 1 : 0, damp(dt, 22));
      return { Q, ankle: sub(toeL, rot(Q, leg.toeOff)), planted, firm: f.firm };
    });
    let baseDrop = 0;
    if (ground)
      for (let k = 0; k < 2; k++)
        if (footData[k].planted || feet[k].mode === 'swing') {
          const t = targets[k].target;
          baseDrop = Math.min(baseDrop, groundDelta(t[0], t[2]) / s);
        }
    baseDrop = Math.max(-cfg.maxHipDrop, baseDrop * st.adapt);
    calc2(this.legs[0].upper);
    calc2(this.legs[1].upper);
    // Positive stretch: a planted leg cannot reach its foot at the current pelvis height.
    // Negative: there is slack, so the pelvis may rise back toward its terrain height.
    let stretch = -Infinity;
    if (ground)
      for (let k = 0; k < 2; k++) {
        if (!footData[k].planted) continue;
        const leg = this.legs[k],
          H = gp2[leg.upper],
          A = footData[k].ankle,
          L = (leg.l1 + leg.l2) * 0.992,
          dx = A[0] - H[0],
          dz = A[2] - H[2];
        stretch = Math.max(stretch, H[1] - (A[1] + Math.sqrt(Math.max(0, L * L - dx * dx - dz * dz))));
      }
    const want = Math.max(
      -cfg.maxHipDrop,
      Math.min(baseDrop, st.hipOffset - clamp(stretch, -1, cfg.maxStretchDrop))
    );
    const next = want < st.hipOffset ? want : mix(st.hipOffset, want, damp(dt, 7)),
      shift = next - st.hipOffset;
    st.hipOffset = next;
    if (Math.abs(shift) > 1e-7) {
      translations[hips] = add(translations[hips], rot(qinv(parentQ), [0, shift, 0]));
      gq2.length = 0;
      gp2.length = 0;
    }
    // Knees point forward. The leg solve works in the rig's model space, where
    // the character faces -z (not in world space: a world-space direction was
    // only right while the character faced the starting direction).
    const forwardW = [0, 0, -1];
    for (let k = 0; k < 2; k++)
      this.solveLeg(this.legs[k], footData[k], rotations, translations, calc2, gq2, gp2, forwardW);
    return out;
  }
  // Analytic two-bone solve that keeps the animated knee direction.
  solveLeg(leg, data, rotations, translations, calc, gq, gp, forward = null) {
    calc(leg.upper);
    const Qp = gq[this.rig.parents[leg.upper]],
      H = gp[leg.upper],
      Qu = gq[leg.upper];
    const tl = translations[leg.lower],
      tf = translations[leg.foot],
      K = add(H, rot(Qu, tl)),
      Ql = qnorm(qmul(Qu, rotations[leg.lower])),
      A = add(K, rot(Ql, tf));
    const l1 = len(tl),
      l2 = len(tf),
      raw = sub(data.ankle, H),
      dir = norm(raw),
      total = l1 + l2,
      reach = len(raw),
      // A swinging foot that is a little out of reach (toe-off, re-stepping)
      // would snap the knee straight for a frame. Ease the reach in instead;
      // the foot is in the air, so falling a centimetre short is invisible.
      // Planted feet keep the exact reach (the pelvis drops for them).
      soft = total * mix(0.95, 0.9995, clamp(data.firm ?? 1, 0, 1)),
      eased =
        reach > soft
          ? soft + (total * 0.9995 - soft) * (1 - Math.exp(-(reach - soft) / Math.max(1e-6, total - soft)))
          : reach,
      d = clamp(eased, Math.abs(l1 - l2) + 1e-3, total * 0.9995);
    // Bend plane: the direction the clip's knee points relative to the clip's
    // own hip-ankle line, carried over to the new line. (Measuring the animated
    // knee against the new line instead turned the knee sideways or backwards
    // whenever a planted foot was held far from where the clip puts it, as when
    // starting off and stopping.) A nearly straight clip leg has no reliable
    // knee direction, so it falls back to the facing direction.
    const dirA = norm(sub(A, H)),
      kneeA = sub(K, H),
      clipBend = sub(kneeA, scale(dirA, dot(kneeA, dirA))),
      clipLen = len(clipBend);
    let pole = forward ? sub(forward, scale(dir, dot(forward, dir))) : rot(Qu, [0, 0, -1]);
    pole = len(pole) > 1e-4 ? norm(pole) : rot(Qu, [0, 0, -1]);
    const straight = clamp(1 - clipLen / (0.12 * l1), 0, 1);
    // Rotate the clip's knee direction with the leg (clip line -> new line).
    const carried = clipLen > 1e-6 ? rot(fromTo(dirA, dir), scale(clipBend, 1 / clipLen)) : pole;
    let bend = add(scale(carried, 1 - straight), scale(pole, straight));
    bend = sub(bend, scale(dir, dot(bend, dir)));
    bend = len(bend) > 1e-5 ? norm(bend) : pole;
    // Never fold the knee backwards.
    if (forward) {
      const w = clamp((0.2 - dot(bend, pole)) / 0.4, 0, 1);
      if (w > 0) bend = norm(add(scale(bend, 1 - w), scale(pole, w)));
    }
    const along = (l1 * l1 - l2 * l2 + d * d) / (2 * d),
      h = Math.sqrt(Math.max(0, l1 * l1 - along * along)),
      K2 = add(H, add(scale(dir, along), scale(bend, h))),
      A2 = add(H, scale(dir, d));
    const dU = fromTo(sub(K, H), sub(K2, H)),
      Qu2 = qnorm(qmul(dU, Qu)),
      dL = fromTo(rot(dU, sub(A, K)), sub(A2, K2)),
      Ql2 = qnorm(qmul(dL, qmul(dU, Ql)));
    rotations[leg.upper] = qnorm(qmul(qinv(Qp), Qu2));
    rotations[leg.lower] = qnorm(qmul(qinv(Qu2), Ql2));
    rotations[leg.foot] = qnorm(qmul(qinv(Ql2), data.Q));
  }
}
