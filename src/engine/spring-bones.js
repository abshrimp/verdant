// VRM 0.x secondary animation (hair, skirt, bust) for the fixed avatar.
// Follows the reference UniVRM / three-vrm spring-bone joint: a verlet tail with
// drag, a restoring push along the rest bone axis, a fixed bone length and sphere
// colliders. It is evaluated in world space, so running, turning and jumping give
// the hair and skirt real inertia. Only spring nodes are rotated; humanoid bones
// and every other part of the pose are left untouched.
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
  const n = Math.hypot(...q) || 1;
  return q.map(v => v / n);
};
const rot = (q, v) => {
  const u = [q[0], q[1], q[2]],
    t = scale(cross(u, v), 2);
  return add(v, add(scale(t, q[3]), cross(u, t)));
};
const yawQ = a => [0, Math.sin(a / 2), 0, Math.cos(a / 2)];
function fromTo(a, b) {
  a = norm(a);
  b = norm(b);
  const d = dot(a, b);
  if (d < -0.999999) {
    let axis = cross([1, 0, 0], a);
    if (len(axis) < 1e-6) axis = cross([0, 1, 0], a);
    axis = norm(axis);
    return [...axis, 0];
  }
  return qnorm([...cross(a, b), 1 + d]);
}
function slerpYaw(a, b, t) {
  const d = Math.atan2(Math.sin(b - a), Math.cos(b - a));
  return a + d * t;
}

export const SPRING_STEP = 1 / 60;
// Fraction of the character's own travel/turning that the springs feel as inertia.
// VRM's "center" space would be 0 (fully character-relative); 1 is pure world space,
// where a 6 m/s sprint blows short hair horizontal under the authored drag. A partial
// value keeps visible trailing, turns and stops without wind-tunnel hair.
export const SPRING_WORLD_INERTIA = 0.32;
// The sample model authors skirt/bust drag at 0.05, which rings for several cycles.
// Woven cloth and soft tissue are strongly damped; keep at least this much drag.
export const SPRING_MIN_DRAG = 0.24;
// Skirt panels are parented to the thighs in this VRM and keep following them
// (SKIRT_PELVIS_FOLLOW=0 keeps the authored thigh frame). The springs may let a panel
// swing outward and trail, but never closer to the body than the authored panel, and
// the whole panel segment is pushed out of the leg colliders; spring lag toward the
// body made the underwear poke through the skirt while running/attacking. No
// extra hip spheres (they flared the skirt while walking) and a bounded swing.
export const SKIRT_PELVIS_FOLLOW = 0;
// Extra lift of the front (back) panel when its thigh swings forward (back), so the
// raised knee pushes the cloth ahead of it instead of passing through it.
export const SKIRT_LEAD = 0.2;
// A panel may swing at most this far away from the authored panel (no flaring up).
export const SKIRT_MAX_SWING = (20 * Math.PI) / 180;
// Hair strand pivots (tools/hair_pivots.py) turn the whole strand about the scalp.
// They are long levers, so they get a stiffer spring than the authored chain below
// them: the strand sways as a whole while the lower joints still add the flick.
export const HAIR_PIVOT = /^HairPivot_/;
export const HAIR_PIVOT_STIFFNESS = 3;

export class SpringBones {
  constructor(rig) {
    this.rig = rig;
    const json = rig.g.json,
      nodes = json.nodes,
      sa = json.extensions?.VRM?.secondaryAnimation;
    this.joints = [];
    this.colliderGroups = [];
    this.ready = false;
    this.needsInit = true;
    if (!sa?.boneGroups) return;
    // VRM 0.x stores collider offsets in Unity's coordinate convention: z is mirrored.
    this.colliderGroups = (sa.colliderGroups ?? []).map(g =>
      (g.colliders ?? []).map(c => ({
        node: g.node,
        offset: [c.offset?.x ?? 0, c.offset?.y ?? 0, -(c.offset?.z ?? 0)],
        radius: c.radius ?? 0
      }))
    );
    const human = new Map((json.extensions?.VRM?.humanoid?.humanBones ?? []).map(h => [h.bone, h.node])),
      hips = human.get('hips'),
      legs = new Set(['leftUpperLeg', 'rightUpperLeg'].map(b => human.get(b)).filter(i => i !== undefined));
    const restQ = i => {
      let q = [0, 0, 0, 1];
      for (let k = i; k >= 0; k = rig.parents[k]) q = qmul(nodes[k].rotation ?? [0, 0, 0, 1], q);
      return qnorm(q);
    };
    for (const group of sa.boneGroups) {
      const comment = String(group.comment ?? '').toLowerCase(),
        inertia = /bust|breast|chest/.test(comment) ? SPRING_WORLD_INERTIA * 0.35 : SPRING_WORLD_INERTIA;
      const settings = {
        inertia,
        stiffness: group.stiffiness ?? group.stiffness ?? 1,
        drag: clamp(Math.max(group.dragForce ?? 0.4, SPRING_MIN_DRAG), 0, 1),
        gravityPower: group.gravityPower ?? 0,
        gravityDir: [group.gravityDir?.x ?? 0, group.gravityDir?.y ?? -1, group.gravityDir?.z ?? 0],
        hitRadius: group.hitRadius ?? 0
      };
      let colliders = (group.colliderGroups ?? []).flatMap(i => this.colliderGroups[i] ?? []);
      const visit = i => {
        const n = nodes[i],
          child = n.children?.[0] ?? -1,
          t = n.translation ?? [0, 0, 0];
        const localChild =
          child >= 0 ? (nodes[child].translation ?? [0, 0, 0]).slice() : scale(norm(t), 0.07);
        const par = rig.parents[i],
          skirt = legs.has(par) && hips !== undefined;
        if (len(localChild) > 1e-6)
          this.joints.push({
            node: i,
            parent: par,
            child,
            initQ: (n.rotation ?? [0, 0, 0, 1]).slice(),
            localChild,
            axis: norm(localChild),
            length: len(localChild),
            ...settings,
            ...(HAIR_PIVOT.test(n.name ?? '')
              ? { stiffness: settings.stiffness * HAIR_PIVOT_STIFFNESS }
              : {}),
            colliders,
            tail: null,
            prev: null,
            pelvis: skirt ? hips : -1,
            restRel: skirt ? qmul(qinv(restQ(hips)), restQ(par)) : null,
            panel: /Front/.test(n.name ?? '') ? 1 : /Back/.test(n.name ?? '') ? -1 : 0
          });
        for (const c of n.children ?? []) visit(c);
      };
      for (const root of group.bones ?? []) visit(root);
    }
    this.ready = this.joints.length > 0;
    this.lastRoot = null;
  }
  reset() {
    this.needsInit = true;
    this.lastRoot = null;
  }
  // Rest frame a joint hangs from: its parent, or for skirt panels mostly the pelvis.
  frameQ(G, j) {
    let q = G.q[j.parent];
    if (j.pelvis < 0) return q;
    if (j.panel && SKIRT_LEAD) {
      const hq = qmul(G.q[j.pelvis], j.restRel),
        rel = qmul(qinv(hq), q),
        d = rot(rel, [0, -1, 0]),
        pitch = Math.atan2(-d[2], -d[1]),
        extra = (j.panel > 0 ? Math.max(0, pitch) : Math.min(0, pitch)) * SKIRT_LEAD;
      if (extra) {
        const h = Math.sin(extra / 2),
          r = [h, 0, 0, Math.cos(extra / 2)];
        q = qnorm(qmul(hq, qmul(r, rel)));
      }
    }
    if (!SKIRT_PELVIS_FOLLOW) return q;
    const pelvis = qmul(G.q[j.pelvis], j.restRel),
      k = SKIRT_PELVIS_FOLLOW,
      sgn = q[0] * pelvis[0] + q[1] * pelvis[1] + q[2] * pelvis[2] + q[3] * pelvis[3] < 0 ? -1 : 1;
    return qnorm(q.map((v, i) => v * (1 - k) + pelvis[i] * sgn * k));
  }
  // Global avatar-space transforms for every ancestor of every joint and collider.
  globals(pose) {
    const q = [],
      p = [],
      P = this.rig.parents;
    const calc = i => {
      if (q[i]) return;
      const par = P[i];
      if (par < 0) {
        q[i] = pose.rotations[i];
        p[i] = pose.translations[i];
        return;
      }
      calc(par);
      q[i] = qnorm(qmul(q[par], pose.rotations[i]));
      p[i] = add(p[par], rot(q[par], pose.translations[i]));
    };
    for (const j of this.joints) calc(j.node);
    for (const g of this.colliderGroups) for (const c of g) calc(c.node);
    return { q, p };
  }
  apply(pose, dt, control) {
    if (!this.ready || !control?.position) return pose;
    const s = this.rig.scale,
      off = this.rig.offset,
      pos = control.position,
      root = { x: pos.x, y: pos.y + off, z: pos.z, yaw: control.heading + Math.PI };
    const rotations = pose.rotations.slice(),
      out = { ...pose, rotations };
    if (
      this.lastRoot &&
      Math.hypot(root.x - this.lastRoot.x, root.y - this.lastRoot.y, root.z - this.lastRoot.z) > 2.5
    )
      this.needsInit = true;
    const G = this.globals(out);
    const frame = (r, local) => add([r.x, r.y, r.z], rot(yawQ(r.yaw), scale(local, s)));
    if (this.needsInit || !(dt > 0)) {
      for (const j of this.joints) {
        const parentQ = this.frameQ(G, j),
          headP = add(G.p[j.parent], rot(parentQ, pose.translations[j.node])),
          tail = add(headP, rot(qmul(parentQ, j.initQ), j.localChild));
        j.tail = frame(root, tail);
        j.prev = j.tail.slice();
      }
      this.needsInit = false;
      this.lastRoot = root;
      return pose;
    }
    dt = clamp(dt, 0, 0.05);
    const steps = Math.max(1, Math.ceil(dt / SPRING_STEP - 1e-6)),
      h = dt / steps,
      last = this.lastRoot ?? root;
    for (let k = 1; k <= steps; k++) {
      const u = k / steps,
        r = {
          x: last.x + (root.x - last.x) * u,
          y: last.y + (root.y - last.y) * u,
          z: last.z + (root.z - last.z) * u,
          yaw: slerpYaw(last.yaw, root.yaw, u)
        },
        R = yawQ(r.yaw);
      // Carry most of the root's own motion along with the tails (partial center space).
      const prevR =
        k === 1
          ? last
          : {
              x: last.x + ((root.x - last.x) * (k - 1)) / steps,
              y: last.y + ((root.y - last.y) * (k - 1)) / steps,
              z: last.z + ((root.z - last.z) * (k - 1)) / steps,
              yaw: slerpYaw(last.yaw, root.yaw, (k - 1) / steps)
            };
      const dYaw = Math.atan2(Math.sin(r.yaw - prevR.yaw), Math.cos(r.yaw - prevR.yaw)),
        pivot = [prevR.x, prevR.y, prevR.z],
        move = [r.x - prevR.x, r.y - prevR.y, r.z - prevR.z];
      const follow = (w, carry) =>
        add(add(pivot, rot(yawQ(dYaw * carry), sub(w, pivot))), scale(move, carry));
      for (const j of this.joints) {
        const carry = 1 - j.inertia;
        j.tail = follow(j.tail, carry);
        j.prev = follow(j.prev, carry);
      }
      const colliderCache = new Map();
      const sphere = c => {
        let w = colliderCache.get(c);
        if (!w) {
          w = frame(r, add(G.p[c.node], rot(G.q[c.node], c.offset)));
          colliderCache.set(c, w);
        }
        return w;
      };
      for (const j of this.joints) {
        const realQ = G.q[j.parent],
          parentQ = this.frameQ(G, j),
          headLocal = add(G.p[j.parent], rot(realQ, pose.translations[j.node]));
        const head = frame(r, headLocal),
          initWorldQ = qmul(R, qmul(parentQ, j.initQ)),
          axis = rot(initWorldQ, j.axis),
          length = j.length * s;
        const keep = Math.pow(1 - j.drag, h * 60);
        let next = add(
          add(j.tail, scale(sub(j.tail, j.prev), keep)),
          add(scale(axis, j.stiffness * h * s), scale(j.gravityDir, j.gravityPower * h * s))
        );
        next = add(head, scale(norm(sub(next, head)), length));
        // Segment collision: push the closest point of the bone (not just its tip) out
        // of each sphere by rotating the bone about its head.
        // (VRM's tip-only test for hair and bust; skirt panels use the segment test.)
        for (let pass = 0; pass < (j.pelvis >= 0 ? 2 : 1); pass++)
          for (const c of j.colliders) {
            const center = sphere(c),
              seg = sub(next, head),
              t = j.pelvis >= 0 ? clamp(dot(sub(center, head), seg) / (length * length), 0, 1) : 1,
              closest = add(head, scale(seg, t)),
              d = sub(closest, center),
              dist = len(d) - (j.hitRadius + c.radius) * s;
            if (dist < 0) {
              const n = len(d) > 1e-6 ? norm(d) : norm(cross(seg, [0, 1, 0]));
              next = add(next, scale(n, -dist / Math.max(t, j.pelvis >= 0 ? 0.35 : 1)));
              next = add(head, scale(norm(sub(next, head)), length));
            }
          }
        // Skirt panels may swing outward and trail, but never closer to the body than
        // the authored (thigh-attached) panel: inward lag is what let the underwear
        // show through the cloth while running and attacking.
        if (j.pelvis >= 0) {
          const anim = add(head, scale(rot(qmul(R, qmul(realQ, j.initQ)), j.localChild), s)),
            centre = frame(r, G.p[j.pelvis]),
            up = rot(qmul(R, G.q[j.pelvis]), [0, 1, 0]);
          const radial = p => {
              const d = sub(p, centre);
              return sub(d, scale(up, dot(d, up)));
            },
            ra = radial(anim),
            rn = radial(next),
            la = len(ra),
            ln = dot(rn, norm(ra));
          if (ln < la) {
            next = add(next, scale(norm(ra), la - ln));
            next = add(head, scale(norm(sub(next, head)), length));
          }
          // Bound how far a panel may swing away from the authored panel (no flipping up).
          const a = norm(sub(anim, head)),
            b = norm(sub(next, head)),
            c = clamp(dot(a, b), -1, 1),
            ang = Math.acos(c),
            lim = SKIRT_MAX_SWING;
          if (ang > lim) {
            const perp = norm(sub(b, scale(a, c)));
            next = add(head, scale(add(scale(a, Math.cos(lim)), scale(perp, Math.sin(lim))), length));
          }
        }
        j.prev = j.tail;
        j.tail = next;
        const to = rot(qinv(initWorldQ), sub(next, head));
        const world = qnorm(qmul(parentQ, qmul(j.initQ, fromTo(j.axis, to))));
        rotations[j.node] = qnorm(qmul(qinv(realQ), world));
        G.q[j.node] = world;
        G.p[j.node] = headLocal;
      }
    }
    this.lastRoot = root;
    return out;
  }
}
