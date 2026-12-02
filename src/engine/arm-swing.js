import { clamp, unitQuat, trs } from './math.js';

export const DEFAULT_ARM_SWING = 0.68;
const radians = deg => (deg * Math.PI) / 180;
const inverse = ([x, y, z, w]) => [-x, -y, -z, w];
function multiply(a, b) {
  const [x, y, z, w] = a,
    [i, j, k, l] = b;
  return unitQuat([
    w * i + x * l + y * k - z * j,
    w * j - x * k + y * l + z * i,
    w * k + x * j - y * i + z * l,
    w * l - x * i - y * j - z * k
  ]);
}
function rotate(q, v) {
  const m = trs([0, 0, 0], q);
  return [
    m[0] * v[0] + m[4] * v[1] + m[8] * v[2],
    m[1] * v[0] + m[5] * v[1] + m[9] * v[2],
    m[2] * v[0] + m[6] * v[1] + m[10] * v[2]
  ];
}
// This fixed VRM has its anatomical right at +X, up at +Y, and its
// sagittal (forward/back) axis at Z. Work relative to the animated chest,
// not the world or an Euler component of the source FBX quaternion.
export class ArmSwing {
  constructor(rig, ids, strength = DEFAULT_ARM_SWING) {
    this.strength = strength;
    const chest = ids.upperChest ?? ids.chest ?? ids.spine;
    this.arms = ['left', 'right']
      .map(side => {
        const upper = ids[side + 'UpperArm'],
          lower = ids[side + 'LowerArm'];
        if (chest === undefined || upper === undefined || lower === undefined || rig.parents[lower] !== upper)
          return null;
        const path = [];
        let p = rig.parents[upper];
        while (p >= 0 && p !== chest) {
          path.unshift(p);
          p = rig.parents[p];
        }
        if (p !== chest) return null;
        const offset = rig.nodes[lower].translation ?? [0, 0, 0];
        if (Math.hypot(...offset) < 1e-6) return null;
        return { upper, path, offset, sign: side === 'left' ? -1 : 1 };
      })
      .filter(Boolean);
  }
  apply(pose) {
    const strength = clamp(this.strength, 0, 1);
    if (!strength) return pose;
    const rotations = pose.rotations.slice();
    for (const { upper, path, offset, sign } of this.arms) {
      let parent = [0, 0, 0, 1];
      for (const i of path) parent = multiply(parent, rotations[i]);
      const q = multiply(parent, rotations[upper]);
      const [x, y] = rotate(q, offset);
      if (sign * x <= 0 || y >= 0) continue;
      const angle = Math.atan2(sign * x, -y),
        excess = Math.max(0, angle - radians(12));
      // Compress only outward abduction above 12°. Retain the recorded Z
      // trajectory, elbow bend, wrist rotation and the entire lower body.
      const a = -sign * strength * excess;
      if (Math.abs(a) < 1e-6) continue;
      const correction = [0, 0, Math.sin(a / 2), Math.cos(a / 2)];
      rotations[upper] = multiply(inverse(parent), multiply(correction, q));
    }
    return { ...pose, rotations };
  }
}
