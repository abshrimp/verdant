// Target-specific locomotion for AvatarSample_D (VRM 0.x, forward = -Z).
// Native JS only. The feet are planned in world space; the rig is solved in avatar space.
import { clamp, unitQuat, quatBlend } from './math.js';
export const GAIT_SPEED = { walk: 1.25, jog: 2.7, sprint: 4.4 };
const TAU = 2 * Math.PI,
  I = [0, 0, 0, 1],
  X = [1, 0, 0],
  Y = [0, 1, 0],
  Z = [0, 0, 1];
const add = (a, b) => a.map((v, i) => v + b[i]),
  sub = (a, b) => a.map((v, i) => v - b[i]),
  scale = (a, s) => a.map(v => v * s),
  dot = (a, b) => a.reduce((n, v, i) => n + v * b[i], 0),
  len = a => Math.hypot(...a),
  norm = a => scale(a, 1 / (len(a) || 1)),
  cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const mix = (a, b, t) => a + (b - a) * t,
  mix3 = (a, b, t) => a.map((v, i) => mix(v, b[i], t)),
  smooth = t => {
    t = clamp(t, 0, 1);
    return t * t * (3 - 2 * t);
  },
  damp = (dt, k) => 1 - Math.exp(-dt * k);
const rad = d => (d * Math.PI) / 180,
  angle = (a, b) => Math.atan2(Math.sin(a - b), Math.cos(a - b));
export function qmul(a, b) {
  const [x, y, z, w] = a,
    [u, v, s, t] = b;
  return [
    w * u + x * t + y * s - z * v,
    w * v - x * s + y * t + z * u,
    w * s + x * v - y * u + z * t,
    w * t - x * u - y * v - z * s
  ];
}
const qi = q => [-q[0], -q[1], -q[2], q[3]];
const qa = (axis, a) => [...scale(axis, Math.sin(a / 2)), Math.cos(a / 2)];
const rx = a => qa(X, a),
  ry = a => qa(Y, a),
  rz = a => qa(Z, a);
export function rotate(q, v) {
  const xyz = q.slice(0, 3),
    t = scale(cross(xyz, v), 2);
  return add(v, add(scale(t, q[3]), cross(xyz, t)));
}
function between(a, b) {
  a = norm(a);
  b = norm(b);
  const d = dot(a, b);
  if (d < -0.99999) {
    const axis = norm(cross(a, Math.abs(a[0]) < 0.9 ? X : Y));
    return qa(axis, Math.PI);
  }
  return unitQuat([...cross(a, b), 1 + d]);
}
// Analytic two-bone IK; knee stays on the forward side of the leg, even at full extension.
export function solveLeg(hip, ankle, l1, l2, pole = [0, 0, -1]) {
  const delta = sub(ankle, hip),
    raw = len(delta),
    dir = raw > 1e-7 ? scale(delta, 1 / raw) : [0, -1, 0];
  const d = clamp(raw, Math.abs(l1 - l2) + 0.002, l1 + l2 - 0.004),
    end = add(hip, scale(dir, d));
  let bend = sub(pole, scale(dir, dot(pole, dir)));
  if (len(bend) < 1e-5) bend = sub(X, scale(dir, dot(X, dir)));
  bend = norm(bend);
  const along = (l1 * l1 - l2 * l2 + d * d) / (2 * d),
    height = Math.sqrt(Math.max(0, l1 * l1 - along * along));
  return {
    knee: add(add(hip, scale(dir, along)), scale(bend, height)),
    ankle: end,
    error: Math.abs(raw - d)
  };
}
export class AvatarMotion {
  constructor(rig, shoePoints) {
    this.rig = rig;
    this.nodes = rig.nodes;
    this.ids = Object.fromEntries([...rig.bones].map(([i, b]) => [b, i]));
    this.restT = this.nodes.map(n => (n.translation || [0, 0, 0]).slice());
    this.restQ = this.nodes.map(n => (n.rotation || I).slice());
    this.shoes = shoePoints;
    this.legs = ['left', 'right'].map((s, i) => ({
      s,
      sign: i === 0 ? -1 : 1,
      upper: this.ids[s + 'UpperLeg'],
      lower: this.ids[s + 'LowerLeg'],
      foot: this.ids[s + 'Foot'],
      toe: this.ids[s + 'Toes'],
      points: shoePoints[i]
    }));
    this.skirt = this.nodes
      .map((n, i) => ({ name: n.name, i }))
      .filter(n => /J_Sec_[LR]_Skirt(?:Back|Front|Side)$/.test(n.name));
    this.hair = this.nodes.map((n, i) => ({ name: n.name, i })).filter(n => n.name?.startsWith('HairJoint-'));
    this.reset();
  }
  reset() {
    this.phase = 0;
    this.clock = 0;
    this.gait = 0;
    this.run = 0;
    this.fast = 0;
    this.airBlend = 0;
    this.landTime = 1;
    this.lastGround = true;
    this.turn = 0;
    this.heading = null;
    this.virtual = [0, 0, 0];
    this.steps = [{}, {}];
    this.hairTilt = 0;
    this.diag = [];
    this.contextKind = null;
    this.lastPosition = null;
    this.hipY = null;
  }
  // Space conversion matches AvatarRig.model exactly, including scale and bind-floor offset.
  context(c, speed, dt) {
    if (c?.position) {
      const { x, y, z } = c.position;
      return {
        pos: [x, y, z],
        heading: c.heading,
        vel: [c.velocity.x, 0, c.velocity.z],
        vy: c.vy,
        groundAt: (x, z) => c.ground(x, z)
      };
    }
    this.virtual[2] += speed * dt;
    return { pos: this.virtual.slice(), heading: 0, vel: [0, 0, speed], vy: 0, groundAt: () => 0 };
  }
  toWorld(local, c) {
    const a = c.heading + Math.PI;
    return add([c.pos[0], c.pos[1] + this.rig.offset, c.pos[2]], rotate(ry(a), scale(local, this.rig.scale)));
  }
  toLocal(world, c) {
    return scale(
      rotate(ry(-c.heading - Math.PI), sub(world, [c.pos[0], c.pos[1] + this.rig.offset, c.pos[2]])),
      1 / this.rig.scale
    );
  }
  home(leg, c, lead = 0) {
    const p = this.toWorld([leg.sign * 0.067, 0, -0.012], c);
    p[0] += c.vel[0] * lead;
    p[2] += c.vel[2] * lead;
    return [p[0], 0, p[2]];
  }
  footPlan(leg, i, c, dt, speed, ground, frequency, stance) {
    const st = this.steps[i],
      p = (this.phase + i * 0.5) % 1,
      standing = this.gait < 0.1;
    const home = this.home(leg, c);
    if (!st.point)
      Object.assign(st, {
        point: home.slice(),
        anchor: home.slice(),
        from: home.slice(),
        target: home.slice(),
        stance: true
      });
    let lift = 0,
      pitch = 0,
      planted = false;
    if (!ground) {
      if (!st.wasAir) {
        st.takeoff = st.lastAnkle?.slice();
        st.takeoffQ = st.lastQ?.slice();
      }
      st.stance = false;
      st.anchor = home.slice();
      st.from = home.slice();
      st.target = home.slice();
      st.point = home.slice();
      st.wasAir = true;
    } else if (st.wasAir) {
      Object.assign(st, {
        point: home.slice(),
        anchor: home.slice(),
        from: home.slice(),
        target: home.slice(),
        stance: p < stance,
        wasAir: false
      });
    }
    if (ground && standing) {
      st.point = mix3(st.point, home, damp(dt, 13));
      st.anchor = st.point.slice();
      st.from = st.point.slice();
      st.target = st.point.slice();
      st.stance = true;
      planted = true;
    } else if (ground) {
      const on = p < stance;
      if (on) {
        if (!st.stance) st.anchor = st.target.slice();
        st.point = st.anchor.slice();
        planted = true;
        const a = p / stance; // restrained heel strike and toe-off, flat through mid-stance.
        pitch =
          rad(mix(10, 8, this.run)) * (1 - smooth(a / 0.2)) -
          rad(mix(12, 22, this.run)) * smooth((a - 0.68) / 0.32);
      } else {
        const u = clamp((p - stance) / (1 - stance), 0, 1),
          remaining = (1 - p) / frequency;
        const desired = this.home(leg, c, remaining + stance / (2 * frequency));
        if (st.stance) {
          st.from = st.point.slice();
          st.target = desired.slice();
        } else st.target = mix3(st.target, desired, damp(dt, 9));
        st.point = mix3(st.from, st.target, smooth(u));
        lift = (mix(0.065, 0.15, this.run) + 0.035 * this.fast) * Math.sin(Math.PI * u) ** 1.5 * this.gait;
        pitch = rad(-14) * Math.cos(Math.PI * u) * this.gait;
      }
      st.stance = on;
    }
    // Keep exceptional rapid turns/steep terrain inside the anatomical reach envelope.
    // Ordinary straight-line stance points remain fixed in world space.
    const point = st.point.slice();
    let local = this.toLocal([point[0], c.pos[1], point[2]], c);
    local[0] = clamp(local[0], leg.sign < 0 ? -0.24 : 0.025, leg.sign < 0 ? -0.025 : 0.24);
    local[2] = clamp(local[2], -0.47, 0.49);
    const xz = this.toWorld([local[0], 0, local[2]], c);
    point[0] = xz[0];
    point[2] = xz[2];
    if (
      ground &&
      planted &&
      this.gait > 0.1 &&
      Math.hypot(point[0] - st.point[0], point[2] - st.point[2]) > 0.0001
    ) {
      st.point = point.slice();
      st.anchor = point.slice();
    }
    const y = clamp(c.groundAt(point[0], point[2]) - c.pos[1], -0.19, 0.19);
    point[1] = c.pos[1] + y + lift * this.rig.scale;
    const l = this.toLocal(point, c);
    const toeOut = ry(rad(leg.sign * -5));
    const yaw = ry(c.heading + Math.PI),
      groundSlope = axis => {
        const v = rotate(yaw, axis),
          d = 0.16;
        return clamp(
          (c.groundAt(point[0] + v[0] * d, point[2] + v[2] * d) -
            c.groundAt(point[0] - v[0] * d, point[2] - v[2] * d)) /
            (2 * d),
          -0.35,
          0.35
        );
      };
    const sx = ground ? groundSlope(X) : 0,
      sz = ground ? groundSlope(Z) : 0;
    let q = qmul(qmul(rz(Math.atan(sx)), rx(-Math.atan(sz))), qmul(toeOut, rx(pitch * this.gait)));
    // Sole height uses the actual VRM shoe vertices and the local ground tangent plane.
    const low = Math.min(
      ...leg.points.map(v => {
        const r = rotate(q, v);
        return r[1] - sx * r[0] - sz * r[2];
      })
    );
    l[1] -= low;
    const up = smooth(this.airBlend);
    if (!ground && st.takeoff) {
      l.splice(0, 3, ...st.takeoff);
      q = st.takeoffQ || q;
    }
    const t = clamp(c.vy / 5.7, -1, 1),
      lead = leg.sign === -1 ? -0.075 : 0.065;
    const airborne = [
      leg.sign * 0.075,
      0.18 + 0.075 * Math.max(0, t) + (leg.sign === -1 ? 0.025 : 0),
      lead - 0.055 * Math.max(0, t)
    ];
    l[0] = mix(l[0], airborne[0], up);
    l[1] = mix(l[1], airborne[1], up);
    l[2] = mix(l[2], airborne[2], up);
    q = quatBlend(q, qmul(toeOut, rx(rad(-14 + 6 * t))), up);
    st.lastAnkle = l.slice();
    st.lastQ = q.slice();
    return {
      ankle: l,
      q,
      phase: p,
      planted: ground && planted && up < 0.01,
      anchor: [point[0], point[1], point[2]],
      lift
    };
  }
  step(dt, speed, ground, control) {
    dt = clamp(dt, 0, 0.05);
    this.clock += dt;
    const c = this.context(control, speed, dt);
    const kind = control?.position ? 'world' : 'virtual';
    if (
      this.contextKind !== kind ||
      (this.lastPosition && Math.hypot(c.pos[0] - this.lastPosition[0], c.pos[2] - this.lastPosition[2]) > 2)
    ) {
      this.steps = [{}, {}];
      this.heading = c.heading;
    }
    this.contextKind = kind;
    this.lastPosition = c.pos.slice();
    if (ground && !this.lastGround) this.landTime = 0;
    if (!ground) this.landTime = 1;
    this.lastGround = ground;
    this.landTime += dt;
    const movement = smooth((speed - 0.035) / 0.5),
      run = smooth((speed - GAIT_SPEED.walk) / (GAIT_SPEED.jog - GAIT_SPEED.walk)),
      fast = smooth((speed - GAIT_SPEED.jog) / (GAIT_SPEED.sprint - GAIT_SPEED.jog));
    this.gait = mix(this.gait, movement, damp(dt, ground ? 13 : 9));
    this.run = mix(this.run, run, damp(dt, 8));
    this.fast = mix(this.fast, fast, damp(dt, 8));
    this.airBlend = mix(this.airBlend, ground ? 0 : 1, damp(dt, ground ? 20 : 13));
    if (this.heading === null) this.heading = c.heading;
    const yawRate = dt > 0 ? angle(c.heading, this.heading) / dt : 0;
    this.heading = c.heading;
    this.turn = mix(this.turn, clamp(yawRate, -4, 4), damp(dt, 10));
    const frequency =
      mix(mix(0.83, 1.16, smooth(speed / GAIT_SPEED.walk)), 1.86, this.run) + 0.35 * this.fast;
    const stance = mix(0.64, 0.49, this.run) - 0.055 * this.fast;
    if (ground && this.gait > 0.05) this.phase = (this.phase + dt * frequency * mix(0.45, 1, this.gait)) % 1;
    if (!ground) this.phase = (this.phase + dt * 0.6) % 1;
    const feet = this.legs.map((leg, i) => this.footPlan(leg, i, c, dt, speed, ground, frequency, stance));
    return this.pose(feet, c, dt);
  }
  pose(feet, c, dt) {
    const q = this.restQ.map(v => v.slice()),
      t = this.restT.map(v => v.slice()),
      id = this.ids;
    // All bones in this exact VRM have identity bind rotations and unit scale.
    const get = i => {
      const p = this.rig.parents[i];
      if (p < 0) return { q: q[i], p: t[i] };
      const a = get(p);
      return { q: qmul(a.q, q[i]), p: add(a.p, rotate(a.q, t[i])) };
    };
    const setGlobal = (i, worldQ) => {
      const p = this.rig.parents[i];
      q[i] = unitQuat(p < 0 ? worldQ : qmul(qi(get(p).q), worldQ));
    };
    const a = TAU * this.phase,
      g = this.gait,
      r = this.run,
      f = this.fast,
      air = this.airBlend;
    const breath = Math.sin((this.clock * TAU) / 3.6),
      idleShift = Math.sin((this.clock * TAU) / 5.1) * 0.003;
    const impact = this.landTime < 0.26 ? 0.055 * Math.sin((Math.PI * this.landTime) / 0.26) : 0;
    const pelvicYaw = rad(3.2) * Math.sin(a) * g * (1 - air),
      roll = rad(1.8) * Math.cos(a) * g * (1 - air);
    const hipQ = qmul(ry(pelvicYaw), qmul(rz(roll), rx(rad(-1 - 2 * r))));
    q[id.hips] = hipQ;
    const h = t[id.hips];
    h[0] += mix(idleShift, 0.013 * Math.cos(a), g) * (1 - air);
    h[2] -= 0.006 * r;
    h[1] =
      0.902 -
      0.018 * g -
      0.037 * r -
      0.022 * f +
      (0.004 * breath * (1 - g) + (0.007 + 0.006 * r) * Math.cos(2 * a) * g) * (1 - air) -
      impact;
    // Constrain hip height before IK so stance ankles stay reachable.
    let cap = Infinity;
    for (let i = 0; i < 2; i++) {
      const leg = this.legs[i],
        base = rotate(hipQ, t[leg.upper]),
        goal = feet[i].ankle,
        l1 = len(t[leg.lower]),
        l2 = len(t[leg.foot]);
      const dx = goal[0] - h[0] - base[0],
        dz = goal[2] - h[2] - base[2],
        reach = l1 + l2 - 0.009;
      const height = goal[1] - base[1] + Math.sqrt(Math.max(0.16, reach * reach - dx * dx - dz * dz));
      if (feet[i].planted) cap = Math.min(cap, height);
    }
    const desired = Math.min(h[1], cap);
    this.hipY = this.hipY === null ? desired : mix(this.hipY, desired, damp(dt, 15));
    h[1] = clamp(Math.min(this.hipY, cap), 0.64, 0.97);
    this.hipY = h[1];
    // For a swing foot, raise the trajectory rather than yanking the whole pelvis down.
    for (let i = 0; i < 2; i++) {
      if (feet[i].planted) continue;
      const leg = this.legs[i],
        base = rotate(hipQ, t[leg.upper]),
        goal = feet[i].ankle;
      const dx = goal[0] - h[0] - base[0],
        dz = goal[2] - h[2] - base[2],
        reach = len(t[leg.lower]) + len(t[leg.foot]) - 0.009;
      const lowest = h[1] + base[1] - Math.sqrt(Math.max(0.12, reach * reach - dx * dx - dz * dz));
      goal[1] = Math.max(goal[1], lowest);
    }

    // Small opposing pelvis/chest rotations, less forward lean than the original combat-style clips.
    const lean = rad(-2 - 7 * r - 5 * f - 4 * air);
    q[id.spine] = qmul(rx(lean * 0.46), rz(-roll * 0.45));
    q[id.chest] = qmul(ry(-pelvicYaw * 0.9), rx(lean * 0.34));
    q[id.upperChest] = qmul(ry(-pelvicYaw * 0.35), rz(-roll * 0.35));
    q[id.neck] = rx(-lean * 0.31);
    q[id.head] = qmul(
      ry(-this.turn * 0.018),
      qmul(rx(-lean * 0.2 + rad(0.7) * breath), rz(rad(0.7) * Math.sin(this.clock * 1.5) * (1 - g)))
    );
    this.diag = [];
    for (let i = 0; i < 2; i++) {
      const leg = this.legs[i],
        foot = feet[i],
        hip = get(leg.upper).p,
        upperV = t[leg.lower],
        lowerV = t[leg.foot],
        base = get(id.hips).q;
      const sol = solveLeg(
        hip,
        foot.ankle,
        len(upperV),
        len(lowerV),
        rotate(ry(pelvicYaw * 0.3), [leg.sign * 0.04, 0, -1])
      );
      const uq = qmul(between(rotate(base, upperV), sub(sol.knee, hip)), base);
      setGlobal(leg.upper, uq);
      const lq = qmul(between(rotate(uq, lowerV), sub(sol.ankle, sol.knee)), uq);
      setGlobal(leg.lower, lq);
      setGlobal(leg.foot, foot.q);
      q[leg.toe] = I.slice();
      const localSole = Math.min(...leg.points.map(v => add(sol.ankle, rotate(foot.q, v))[1]));
      this.diag.push({
        planted: foot.planted,
        anchor: foot.anchor.slice(),
        ankle: get(leg.foot).p,
        knee: get(leg.lower).p,
        ikError: sol.error,
        soleY: localSole,
        phase: foot.phase
      });
      const side = leg.s,
        sign = leg.sign,
        armWave = -Math.cos(TAU * foot.phase);
      // Relaxed elbows and modest shoulder abduction; arms remain close to the silhouette.
      const swing = rad(6 - 14 * r - 4 * f + (12 + 9 * r + 3 * f) * armWave * g) * (1 - air) + rad(16) * air;
      const spread = rad(mix(74, 76, r) - 11 * air),
        flex = rad(12 + 54 * r + 9 * f + 11 * air);
      const upper = qmul(rx(swing), rz(-sign * spread));
      const lower = qmul(rx(swing + flex), rz(-sign * (spread + rad(2))));
      q[id[side + 'Shoulder']] = qmul(rz(sign * rad(1 + 1.5 * r)), ry(sign * rad(1.5) * armWave * g));
      q[id[side + 'UpperArm']] = upper;
      q[id[side + 'LowerArm']] = qmul(qi(upper), lower);
      q[id[side + 'Hand']] = qmul(ry(sign * rad(3 + 4 * r)), rz(-sign * rad(3)));
      for (const [k, finger] of ['Index', 'Middle', 'Ring', 'Little'].entries())
        for (const [n, seg] of ['Proximal', 'Intermediate', 'Distal'].entries()) {
          const curl = [13, 19, 9][n] + k * 2 + r * [17, 22, 11][n];
          const bone = id[side + finger + seg];
          q[bone] = rz(-sign * rad(curl));
        }
      q[id[side + 'ThumbProximal']] = qmul(ry(-sign * rad(7)), rz(-sign * rad(7)));
      q[id[side + 'ThumbIntermediate']] = rz(-sign * rad(12 + 4 * r));
      q[id[side + 'ThumbDistal']] = rz(-sign * rad(7));
    }
    // The skirt is parented to each thigh in this VRM. Stabilize each panel around the pelvis,
    // but allow the front/back panels to follow their corresponding leg without splitting the hem.
    const pelvis = get(id.hips);
    for (const panel of this.skirt) {
      const i = panel.i,
        par = this.rig.parents[i],
        leg = get(par),
        localLeg = rotate(qi(pelvis.q), rotate(leg.q, [0, -1, 0]));
      const pitch = Math.atan2(-localLeg[2], -localLeg[1]);
      const rollLeg = Math.atan2(localLeg[0], -localLeg[1]);
      const front = panel.name.endsWith('Front'),
        back = panel.name.endsWith('Back');
      const follow = front ? Math.max(0, pitch) * 0.84 : back ? Math.min(0, pitch) * 0.84 : pitch * 0.25;
      const target = qmul(
        pelvis.q,
        qmul(rx(clamp(follow, -0.57, 0.57)), rz(clamp(rollLeg * 0.45, -0.13, 0.13)))
      );
      const origin = add(leg.p, rotate(pelvis.q, this.restT[i]));
      t[i] = rotate(qi(leg.q), sub(origin, leg.p));
      setGlobal(i, target);
    }
    // Restrained secondary hair sway, not a full collision/spring-bone simulation.
    this.hairTilt = mix(this.hairTilt, rad(2.4) * g * Math.sin(a - 0.7) + rad(1.5) * r, damp(dt, 10));
    for (const { i } of this.hair) {
      const root = this.rig.parents[i] === id.head;
      q[i] = qmul(
        rx(this.hairTilt * (root ? 0.65 : 0.38)),
        rz(clamp(-this.turn * 0.012, -0.055, 0.055) * (root ? 1 : 0.4))
      );
    }
    return { rotations: q, translations: t };
  }
}
