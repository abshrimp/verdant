import { unitQuat } from './math.js';

const identity = [0, 0, 0, 1];
const inverse = ([x, y, z, w]) => [-x, -y, -z, w];
const multiply = (a, b) => {
  const [x, y, z, w] = a,
    [i, j, k, l] = b;
  return unitQuat([
    w * i + x * l + y * k - z * j,
    w * j - x * k + y * l + z * i,
    w * k + x * j - y * i + z * l,
    w * l - x * i - y * j - z * k
  ]);
};
function rotate([x, y, z, w], [a, b, c]) {
  const u = 2 * (y * c - z * b),
    v = 2 * (z * a - x * c),
    t = 2 * (x * b - y * a);
  return [a + w * u + y * t - z * v, b + w * v + z * u - x * t, c + w * t + x * v - y * u];
}
// The fixed avatar faces -Z, with +Y up. Correct only sagittal pitch in
// model coordinates; preserve the recorded pelvic motion and all leg tracks.
const STRENGTH = { walk: 0.3, jog: 0.85, sprint: 0.55 };
export class TorsoStability {
  constructor(rig, ids, clips, sample) {
    this.spine = ids.spine;
    this.neck = ids.neck;
    this.chain = [];
    this.reference = {};
    if (this.spine === undefined || this.neck === undefined) return;
    for (let i = this.neck; i >= 0; i = rig.parents[i]) this.chain.unshift(i);
    if (
      !this.chain.includes(this.spine) ||
      this.spine === this.neck ||
      this.chain.some(i => rig.nodes[i].matrix || rig.nodes[i].scale?.some(s => Math.abs(s - 1) > 1e-5))
    )
      return;
    // Learn the actual mean lean of each recorded gait, not an imposed upright pose.
    for (const key of ['walk', 'jog', 'sprint']) {
      if (!clips[key]) continue;
      let mean = 0;
      const count = 64;
      for (let i = 0; i < count; i++)
        mean += this.measure(sample(key, (clips[key].duration * (i + 0.5)) / count)).pitch / count;
      this.reference[key] = mean;
    }
    this.ready = Number.isFinite(this.reference.walk) && Number.isFinite(this.reference.jog);
  }
  measure(pose) {
    let q = identity,
      p = [0, 0, 0],
      spineP,
      parentSpine,
      parentNeck;
    for (const i of this.chain) {
      const t = rotate(q, pose.translations[i]);
      p = [p[0] + t[0], p[1] + t[1], p[2] + t[2]];
      if (i === this.spine) {
        spineP = p;
        parentSpine = q;
      }
      if (i === this.neck) {
        parentNeck = q;
        break;
      }
      q = multiply(q, pose.rotations[i]);
    }
    return { pitch: Math.atan2(p[2] - spineP[2], p[1] - spineP[1]), parentSpine, parentNeck };
  }
  apply(pose, blend) {
    if (!this.ready) return pose;
    const [a, b] = blend.keys,
      f = blend.f;
    const target = this.reference[a] + (this.reference[b] - this.reference[a]) * f;
    if (!Number.isFinite(target)) return pose;
    const strength = STRENGTH[a] + (STRENGTH[b] - STRENGTH[a]) * f;
    const { pitch, parentSpine, parentNeck } = this.measure(pose);
    const delta = (target - pitch) * strength;
    if (!Number.isFinite(delta) || Math.abs(delta) < 1e-7) return pose;
    const correction = [Math.sin(delta * 0.5), 0, 0, Math.cos(delta * 0.5)];
    const rotations = pose.rotations.slice();
    rotations[this.spine] = multiply(
      multiply(inverse(parentSpine), multiply(correction, parentSpine)),
      rotations[this.spine]
    );
    // Undo only the added spine rotation at the neck: retain the source head
    // orientation instead of introducing a compensating nod or gaze change.
    rotations[this.neck] = multiply(
      multiply(inverse(parentNeck), multiply(inverse(correction), parentNeck)),
      rotations[this.neck]
    );
    return { ...pose, rotations };
  }
}
