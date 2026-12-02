// Skinned glTF monsters for the strong enemy tiers.
// Models: Quaternius "Ultimate Monsters" (CC0), see credits/monsters.md.
// CPU: parse once, sample clips (linear TRS), blend two clips, build the joint
// palette. GPU: one skinned draw per visible strong enemy (at most six).
import { parseGLB, readAccessor } from './vrm.js';

const qmul = (a, b) => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
  a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
  a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]
];
function nlerp(a, b, t) {
  const s = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3] < 0 ? -1 : 1;
  const q = [0, 1, 2, 3].map(i => a[i] + (b[i] * s - a[i]) * t);
  const n = Math.hypot(...q) || 1;
  return q.map(v => v / n);
}
// Column-major 4x4 from translation, quaternion, scale.
export function composeTRS(t, q, s, out = new Float32Array(16)) {
  const [x, y, z, w] = q,
    x2 = x + x,
    y2 = y + y,
    z2 = z + z,
    xx = x * x2,
    xy = x * y2,
    xz = x * z2,
    yy = y * y2,
    yz = y * z2,
    zz = z * z2,
    wx = w * x2,
    wy = w * y2,
    wz = w * z2;
  out[0] = (1 - (yy + zz)) * s[0];
  out[1] = (xy + wz) * s[0];
  out[2] = (xz - wy) * s[0];
  out[3] = 0;
  out[4] = (xy - wz) * s[1];
  out[5] = (1 - (xx + zz)) * s[1];
  out[6] = (yz + wx) * s[1];
  out[7] = 0;
  out[8] = (xz + wy) * s[2];
  out[9] = (yz - wx) * s[2];
  out[10] = (1 - (xx + yy)) * s[2];
  out[11] = 0;
  out[12] = t[0];
  out[13] = t[1];
  out[14] = t[2];
  out[15] = 1;
  return out;
}
export function mat4mul(a, b, out = new Float32Array(16)) {
  for (let c = 0; c < 4; c++)
    for (let r = 0; r < 4; r++) {
      let v = 0;
      for (let k = 0; k < 4; k++) v += a[k * 4 + r] * b[c * 4 + k];
      out[c * 4 + r] = v;
    }
  return out;
}

export class MonsterModel {
  // bytes: ArrayBuffer of a GLB. height: target standing height in metres.
  constructor(bytes, { height = 2, hover = 0 } = {}) {
    const g = parseGLB(bytes),
      j = g.json;
    this.g = g;
    this.nodes = j.nodes;
    this.parents = new Int32Array(j.nodes.length).fill(-1);
    j.nodes.forEach((n, i) => n.children?.forEach(c => (this.parents[c] = i)));
    this.order = [];
    const visit = i => {
      this.order.push(i);
      j.nodes[i].children?.forEach(visit);
    };
    for (const r of j.scenes[j.scene ?? 0].nodes) visit(r);
    const skin = j.skins[0];
    this.joints = skin.joints;
    this.inverseBind = readAccessor(g, skin.inverseBindMatrices);
    this.rest = j.nodes.map(n => ({
      t: n.translation ?? [0, 0, 0],
      r: n.rotation ?? [0, 0, 0, 1],
      s: n.scale ?? [1, 1, 1]
    }));
    this.clips = new Map();
    for (const a of j.animations ?? []) {
      const name = a.name.split('|').pop();
      const channels = [];
      let duration = 0;
      for (const c of a.channels) {
        const s = a.samplers[c.sampler];
        const times = readAccessor(g, s.input),
          values = readAccessor(g, s.output);
        duration = Math.max(duration, times[times.length - 1]);
        channels.push({
          node: c.target.node,
          path: c.target.path,
          times,
          values,
          w: c.target.path === 'rotation' ? 4 : 3
        });
      }
      this.clips.set(name, { name, channels, duration });
    }
    // Merge all skinned primitives: position, normal, joints, weights, material colour.
    const verts = [];
    const mats = j.materials ?? [];
    for (const n of j.nodes) {
      if (n.mesh == null || n.skin == null) continue;
      for (const p of j.meshes[n.mesh].primitives) {
        const pos = readAccessor(g, p.attributes.POSITION),
          nor = readAccessor(g, p.attributes.NORMAL),
          jo = readAccessor(g, p.attributes.JOINTS_0),
          we = readAccessor(g, p.attributes.WEIGHTS_0),
          idx =
            p.indices != null
              ? readAccessor(g, p.indices)
              : Uint32Array.from({ length: pos.length / 3 }, (_, i) => i);
        const m = mats[p.material] ?? {},
          c = m.pbrMetallicRoughness?.baseColorFactor ?? [0.6, 0.6, 0.6, 1],
          name = (m.name ?? '').toLowerCase(),
          glow = /eye_white|gold|horn/.test(name) ? 1 : 0;
        for (const i of idx)
          verts.push(
            pos[i * 3],
            pos[i * 3 + 1],
            pos[i * 3 + 2],
            nor[i * 3],
            nor[i * 3 + 1],
            nor[i * 3 + 2],
            jo[i * 4],
            jo[i * 4 + 1],
            jo[i * 4 + 2],
            jo[i * 4 + 3],
            we[i * 4],
            we[i * 4 + 1],
            we[i * 4 + 2],
            we[i * 4 + 3],
            c[0],
            c[1],
            c[2],
            glow
          );
      }
    }
    this.vertexCount = verts.length / 18;
    // Interleaved: 6 floats, 4 u32 joints, 4 weights, 4 colour = 18 x 4 bytes.
    const buf = new ArrayBuffer(this.vertexCount * 72),
      f = new Float32Array(buf),
      u = new Uint32Array(buf);
    for (let v = 0; v < this.vertexCount; v++) {
      const o = v * 18;
      for (let k = 0; k < 18; k++) {
        if (k >= 6 && k < 10) u[o + k] = verts[o + k];
        else f[o + k] = verts[o + k];
      }
    }
    this.vertices = buf;
    // Normalise: rest-pose bounds -> feet on y=0, requested height.
    const palette = this.palette(null);
    let lo = [Infinity, Infinity, Infinity],
      hi = [-Infinity, -Infinity, -Infinity];
    for (let v = 0; v < this.vertexCount; v += 7) {
      const p = this.skinPoint(palette, v, f, u);
      for (let k = 0; k < 3; k++) {
        lo[k] = Math.min(lo[k], p[k]);
        hi[k] = Math.max(hi[k], p[k]);
      }
    }
    this.bounds = { lo, hi };
    const h = hi[1] - lo[1];
    this.unit = height / h;
    this.height = height;
    this.hover = hover;
    this.footOffset = -lo[1] * this.unit;
    this.halfWidth = Math.max(hi[0] - lo[0], hi[2] - lo[2]) * 0.5 * this.unit;
    this.local = this.rest.map(() => ({ t: [0, 0, 0], r: [0, 0, 0, 1], s: [1, 1, 1] }));
    this.global = this.nodes.map(() => new Float32Array(16));
  }
  skinPoint(palette, v, f, u) {
    const o = v * 18,
      p = [f[o], f[o + 1], f[o + 2], 1],
      out = [0, 0, 0];
    for (let k = 0; k < 4; k++) {
      const w = f[o + 10 + k];
      if (!w) continue;
      const m = palette.subarray(u[o + 6 + k] * 16, u[o + 6 + k] * 16 + 16);
      for (let r = 0; r < 3; r++) out[r] += w * (m[r] * p[0] + m[4 + r] * p[1] + m[8 + r] * p[2] + m[12 + r]);
    }
    return out;
  }
  has(name) {
    return this.clips.has(name);
  }
  // Sample a clip into this.local (overwrites from rest), optionally blended over the current local pose.
  sample(name, time, weight = 1) {
    const clip = this.clips.get(name);
    if (!clip) return;
    const t = clip.duration ? ((time % clip.duration) + clip.duration) % clip.duration : 0;
    for (const c of clip.channels) {
      const T = c.times;
      let i = 0;
      while (i < T.length - 2 && T[i + 1] < t) i++;
      const t0 = T[i],
        t1 = T[Math.min(i + 1, T.length - 1)],
        k = t1 > t0 ? Math.min(1, Math.max(0, (t - t0) / (t1 - t0))) : 0;
      const a = Array.from(c.values.subarray(i * c.w, i * c.w + c.w)),
        b = Array.from(
          c.values.subarray(Math.min(i + 1, T.length - 1) * c.w, Math.min(i + 1, T.length - 1) * c.w + c.w)
        );
      const v = c.path === 'rotation' ? nlerp(a, b, k) : a.map((x, n) => x + (b[n] - x) * k);
      const L = this.local[c.node],
        key = c.path === 'rotation' ? 'r' : c.path === 'translation' ? 't' : 's';
      L[key] =
        weight >= 1
          ? v
          : key === 'r'
            ? nlerp(L[key], v, weight)
            : L[key].map((x, n) => x + (v[n] - x) * weight);
    }
  }
  // pose: [{clip,time,weight}] applied in order (first weight should be 1). null = rest pose.
  palette(pose, out = new Float32Array(this.joints.length * 16)) {
    if (!this.local) this.local = this.rest.map(() => ({ t: [0, 0, 0], r: [0, 0, 0, 1], s: [1, 1, 1] }));
    if (!this.global) this.global = this.nodes.map(() => new Float32Array(16));
    this.rest.forEach((r, i) => {
      this.local[i].t = r.t.slice();
      this.local[i].r = r.r.slice();
      this.local[i].s = r.s.slice();
    });
    for (const p of pose ?? []) this.sample(p.clip, p.time, p.weight ?? 1);
    const tmp = new Float32Array(16);
    for (const i of this.order) {
      const L = this.local[i];
      composeTRS(L.t, L.r, L.s, tmp);
      const parent = this.parents[i];
      if (parent < 0) this.global[i].set(tmp);
      else mat4mul(this.global[parent], tmp, this.global[i]);
    }
    const m = new Float32Array(16);
    this.joints.forEach((jn, k) => {
      mat4mul(this.global[jn], this.inverseBind.subarray(k * 16, k * 16 + 16), m);
      out.set(m, k * 16);
    });
    return out;
  }
  clipDuration(name) {
    return this.clips.get(name)?.duration ?? 1;
  }
}

// Which clip an enemy plays, and its time, from the combat state.
// Walkers (orc, yeti) and fliers (dragon) use different clip names.
export function monsterPose(model, e, clock) {
  const fly = model.has('Flying_Idle'),
    idle = fly ? 'Flying_Idle' : 'Idle',
    move = fly ? 'Fast_Flying' : e.aggro ? 'Run' : 'Walk';
  const attack = model.has('Punch') ? 'Punch' : 'Headbutt',
    heavy = model.has('Headbutt') ? 'Headbutt' : model.has('Weapon') ? 'Weapon' : attack;
  const T = n => model.clipDuration(n);
  if (e.hp <= 0) return { clip: 'Death', time: Math.min(T('Death') - 0.02, (e.dead ?? 0) * 1.4) };
  if (e.mode === 'hurt')
    return { clip: 'HitReact', time: (1 - e.timer / Math.max(0.01, e.hurtDuration)) * T('HitReact') };
  const s = e.strike;
  if (e.mode === 'telegraph' && s) {
    const k = Math.min(1, s.t / s.time);
    if (s.move === 'leap')
      return {
        clip: fly ? 'Fast_Flying' : model.has('Jump') ? 'Jump' : move,
        time: k * (fly ? T('Fast_Flying') : T('Jump') * 0.8)
      };
    const clip = s.move === 'slam' || s.move === 'ring' ? heavy : attack;
    return { clip, time: k * T(clip) * 0.45 };
  }
  if (e.mode === 'strike') {
    if (e.dash) return { clip: move, time: clock * 1.6 };
    return { clip: heavy, time: T(heavy) * (0.45 + 0.55 * Math.min(1, 1 - e.timer / 0.5)) };
  }
  if ((e.moveBlend ?? 0) > 0.3) return { clip: move, time: clock * (e.aggro ? 1.15 : 0.9) + e.seed * 3 };
  return { clip: idle, time: clock + e.seed * 5 };
}

export const MONSTER_WGSL = `struct MFrame {
  vp:mat4x4f,sun:vec4f,camera:vec4f,right:vec4f,up:vec4f,
};
@group(0) @binding(0) var<uniform> f:MFrame;
struct MInst {
  model:mat4x4f,params:vec4f,extra:vec4f,
};
@group(1) @binding(0) var<uniform> inst:MInst;
@group(1) @binding(1) var<storage,read> joints:array<mat4x4f>;
struct Out{
  @builtin(position) pos:vec4f,@location(0) wp:vec3f,@location(1) n:vec3f,@location(2) color:vec4f,
};
@vertex fn vert(@location(0) p:vec3f,@location(1) n:vec3f,@location(2) j:vec4u,@location(3) w:vec4f,@location(4) color:vec4f)->Out{
  let ws=w/max(dot(w,vec4f(1.0)),1e-5);
  let skin=joints[j.x]*ws.x+joints[j.y]*ws.y+joints[j.z]*ws.z+joints[j.w]*ws.w;
  let m=inst.model*skin;
  var o:Out;
  let wp=m*vec4f(p,1.0);
  o.wp=wp.xyz;
  o.pos=f.vp*wp;
  o.n=normalize((m*vec4f(n,0.0)).xyz);
  o.color=color;
  return o;
}
@fragment fn frag(v:Out,@builtin(front_facing) front:bool)->@location(0) vec4f{
  // params: hit flash, telegraph glow, fade, tier. extra.x: near-camera fade.
  let camDist=length(f.camera.xyz-v.wp);
  let cell=fract(dot(floor(v.pos.xy),vec2f(.5,.25)));
  let see=min(min(smoothstep(.9,2.6,camDist),1.0-inst.extra.x*.82),inst.params.z);
  if(see<1.0&&cell+.125>see){
    discard;
  }
  let n=normalize(v.n)*select(-1.0,1.0,front);
  let sunDir=normalize(f.sun.xyz);
  let day=daylight(sunDir.y);
  let view=normalize(f.camera.xyz-v.wp);
  let ndl=dot(n,sunDir);
  let lit=smoothstep(-.08,.20,ndl)*smoothstep(-.05,.12,sunDir.y);
  let shade=mix(shadowTint(sunDir.y)*.62,vec3f(1.08),lit)+vec3f(.10,.12,.16)*max(n.y,0.0)+vec3f(.55,.65,.85)*max(dot(n,-sunDir),0.0)*.25*(1.0-day);
  let rim=pow(1.0-clamp(dot(n,view),0.0,1.0),3.5);
  var rgb=v.color.rgb*1.35*shade*lightTint(sunDir.y)+mix(vec3f(.30,.36,.48),sunTint(sunDir.y)*.5,day)*rim*.45*(.4+.6*v.color.rgb);
  let tier=u32(inst.params.w+.5);
  let glowCol=array<vec3f,3>(vec3f(1.7,.6,.12),vec3f(.6,.85,1.8),vec3f(1.9,.5,.12))[min(max(tier,1u),3u)-1u];
  rgb+=glowCol*(v.color.a*(.45+inst.params.y*1.2)+rim*inst.params.y*.9);
  rgb=mix(rgb,vec3f(2.2,1.9,1.6),inst.params.x*.55);
  let fog=clamp(1.0-exp(-camDist*f.sun.w),0.0,.9);
  return vec4f(mix(rgb,fogTint(sunDir.y),fog),1.0);
}
`;
