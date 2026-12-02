import { combatPose, staggerPose } from './sword-combat.js';
import { mul, trs } from './math.js';
import { locomotionWeights } from '../controls/input-math.js';
import { AvatarMotion } from './avatar-motion.js';
import { ClipMotion } from './clip-motion.js';
import { NaturalMotion } from './natural-motion.js';
import { SpringBones } from './spring-bones.js';
export function parseGLB(bytes) {
  const d = new DataView(bytes),
    magic = d.getUint32(0, true);
  if (magic !== 0x46546c67 || d.getUint32(4, true) !== 2 || d.getUint32(8, true) !== bytes.byteLength)
    throw Error('Invalid GLB');
  let json, bin;
  for (let o = 12; o < bytes.byteLength;) {
    const n = d.getUint32(o, true),
      type = d.getUint32(o + 4, true);
    if (o + 8 + n > bytes.byteLength) throw Error('Invalid GLB chunk');
    if (type === 0x4e4f534a) json = JSON.parse(new TextDecoder().decode(new Uint8Array(bytes, o + 8, n)));
    if (type === 0x004e4942) bin = new Uint8Array(bytes, o + 8, n);
    o += 8 + n;
  }
  if (!json || !bin) throw Error('VRM missing JSON or BIN');
  return { json, bin };
}
const widths = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };
const types = {
  5121: [1, 'getUint8'],
  5123: [2, 'getUint16'],
  5125: [4, 'getUint32'],
  5126: [4, 'getFloat32'],
  5120: [1, 'getInt8'],
  5122: [2, 'getInt16']
};
export function readAccessor(g, i) {
  const a = g.json.accessors[i],
    v = g.json.bufferViews[a.bufferView];
  if (!v || a.sparse) throw Error('Unsupported VRM accessor ' + i);
  const [size, method] = types[a.componentType],
    w = widths[a.type],
    stride = v.byteStride || size * w,
    offset = (v.byteOffset || 0) + (a.byteOffset || 0);
  const data = new DataView(g.bin.buffer, g.bin.byteOffset, g.bin.byteLength);
  const integer = a.componentType !== 5126 && !a.normalized;
  const out = integer ? new Uint32Array(a.count * w) : new Float32Array(a.count * w);
  for (let n = 0; n < a.count; n++)
    for (let k = 0; k < w; k++) {
      let x = data[method](offset + n * stride + k * size, true);
      if (a.normalized && integer === false && a.componentType !== 5126)
        x =
          a.componentType === 5120
            ? Math.max(-1, x / 127)
            : a.componentType === 5122
              ? Math.max(-1, x / 32767)
              : x / (size === 1 ? 255 : 65535);
      out[n * w + k] = x;
    }
  return out;
}
// Use the fixed model's actual shoe geometry as the IK ground-contact reference.
function shoeSupport(g, rig) {
  const sets = [[], []];
  for (const m of g.json.meshes)
    for (const p of m.primitives) {
      if (!g.json.materials[p.material].name.includes('Shoes')) continue;
      const pos = readAccessor(g, p.attributes.POSITION),
        ids = new Set(readAccessor(g, p.indices));
      for (const i of ids) {
        const v = Array.from(pos.subarray(i * 3, i * 3 + 3)),
          side = v[0] < 0 ? 0 : 1;
        sets[side].push(v);
      }
    }
  return sets.map((pts, i) => {
    const id = [...rig.bones].find(([, n]) => n === (i ? 'rightFoot' : 'leftFoot'))[0];
    let p = [0, 0, 0],
      k = id;
    while (k >= 0) {
      const t = rig.nodes[k].translation || [0, 0, 0];
      p = p.map((x, j) => x + t[j]);
      k = rig.parents[k];
    }
    return pts.map(v => v.map((x, j) => x - p[j]));
  });
}
export class AvatarRig {
  constructor(g, data) {
    this.g = g;
    this.nodes = g.json.nodes;
    this.clips = data?.clips;
    this.gaitSpeeds = data?.gaitSpeeds;
    this.bones = new Map(g.json.extensions.VRM.humanoid.humanBones.map(h => [h.node, h.bone]));
    this.parents = new Int32Array(this.nodes.length).fill(-1);
    this.nodes.forEach((n, i) => n.children?.forEach(c => (this.parents[c] = i)));
    this.skinData = g.json.skins.map(s => ({
      joints: s.joints,
      inverse: readAccessor(g, s.inverseBindMatrices)
    }));
    let lo = Infinity,
      hi = -Infinity;
    for (const m of g.json.meshes)
      for (const p of m.primitives) {
        const a = g.json.accessors[p.attributes.POSITION];
        lo = Math.min(lo, a.min[1]);
        hi = Math.max(hi, a.max[1]);
      }
    this.scale = 1.78 / (hi - lo);
    this.offset = -lo * this.scale;
    this.motion = data?.clips ? new ClipMotion(this, data) : new AvatarMotion(this, shoeSupport(g, this));
    const recorded = !!data?.clips;
    this.natural = recorded && data.natural !== false ? new NaturalMotion(this) : null;
    this.springs = recorded && data.springs !== false ? new SpringBones(this) : null;
    this.reset();
  }
  reset() {
    this.motion.reset();
    this.natural?.reset();
    this.springs?.reset();
    this.weights = { idle: 1, walk: 0, jog: 0, sprint: 0, jump: 0, land: 0 };
    this.applyPose(this.motion.step(0, 0, true));
  }
  update(dt, speed, ground, control) {
    const base = locomotionWeights(speed, this.gaitSpeeds);
    this.weights = { ...base, jump: 0, land: 0 };
    if (!ground) this.weights = { idle: 0, walk: 0, jog: 0, sprint: 0, jump: 1, land: 0 };
    const pose = this.motion.step(dt, speed, ground, control);
    const armed =
      control?.combat?.poseWeight > 0 ? combatPose(this, pose, control.combat, speed, control, ground) : pose;
    const authored = staggerPose(this, armed, control, ground);
    // Runtime layers: foot planting/terrain fit/lean/head, then hair and skirt inertia.
    let final = this.natural ? this.natural.apply(authored, dt, control, ground, speed) : authored;
    if (this.springs) final = this.springs.apply(final, dt, control);
    this.applyPose(final, authored);
  }
  applyPose({ rotations, translations }, authored = null) {
    this.lastPose = authored
      ? { rotations: authored.rotations, translations: authored.translations }
      : { rotations, translations };
    const world = [];
    const local = this.nodes.map((n, i) =>
      n.matrix ? Float32Array.from(n.matrix) : trs(translations[i], rotations[i], n.scale)
    );
    const calc = i =>
      world[i] ?? (world[i] = this.parents[i] < 0 ? local[i] : mul(calc(this.parents[i]), local[i]));
    this.nodes.forEach((_, i) => calc(i));
    this.world = world;
    this.palettes = this.skinData.map(s => {
      const out = new Float32Array(s.joints.length * 16);
      s.joints.forEach((j, k) => out.set(mul(world[j], s.inverse.subarray(k * 16, k * 16 + 16)), k * 16));
      return out;
    });
  }
  model(position, heading) {
    const a = (heading + Math.PI) / 2;
    return trs(
      [position.x, position.y + this.offset, position.z],
      [0, Math.sin(a), 0, Math.cos(a)],
      [this.scale, this.scale, this.scale]
    );
  }
}
