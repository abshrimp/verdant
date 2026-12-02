import { fetchEarly } from './asset-prefetch.js';
import { buffer, uniformBuffer, uniformEntry, bg, buf, moduleChecked } from '../native/gpu.js';
import { SWORD, SWORD_FX } from './sword-shader.js';
import { ATTACKS, swordMatrix, bladePoints } from './sword-combat.js';
import { waterLevelAt } from './wading.js';
import { Vec3, clamp } from './math.js';
import { HDR_FORMAT } from './hdr-format.js';
const sub = (a, b) => a.map((v, i) => v - b[i]),
  mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t),
  cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]],
  len = a => Math.hypot(...a);
const bytes = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
export function unpackSword(data) {
  const output = [];
  for (const p of data.primitives) {
    const raw = bytes(p.positions),
      ix = bytes(p.faces),
      v = new DataView(raw.buffer);
    if (raw.length !== p.vertices * 6 || ix.length !== p.indices * p.indexBytes)
      throw Error('Invalid sword mesh');
    const positions = Array.from({ length: p.vertices }, (_, i) =>
      [0, 1, 2].map(k => v.getInt16(i * 6 + k * 2, true) * data.scale)
    );
    const ids = Array.from({ length: p.indices }, (_, i) =>
      p.indexBytes === 1 ? ix[i] : new DataView(ix.buffer).getUint16(i * 2, true)
    );
    for (let i = 0; i < ids.length; i += 3) {
      const [a, b, c] = ids.slice(i, i + 3).map(k => positions[k]);
      if (!a || !b || !c) throw Error('Invalid sword index');
      const rawN = cross(sub(b, a), sub(c, a)),
        l = len(rawN);
      if (l < 1e-9) continue;
      const n = rawN.map(x => x / l);
      for (const point of [a, b, c])
        output.push(
          ...point,
          ...n,
          ...p.color,
          p.material === 'Metal' ? 0.95 : p.material === 'Gold' ? 0.72 : 0.05
        );
    }
  }
  return new Float32Array(output);
}
const MAX_RIBBON = 40,
  MAX_SPARKS = 180,
  MAX_RINGS = 12,
  MAX_VERTICES = (MAX_RIBBON - 1) * 6 + MAX_SPARKS * 6 + MAX_RINGS * 6;
export class SwordEffects {
  constructor() {
    this.reset();
    this.vertices = new Float32Array(MAX_VERTICES * 10);
  }
  reset() {
    this.clock = 0;
    this.ribbon = [];
    this.sparks = [];
    this.rings = [];
    this.last = null;
    this.serial = -1;
    this.emitTime = 0;
    this.burst = false;
    this.randState = 731;
  }
  random() {
    this.randState = (Math.imul(this.randState, 1664525) + 1013904223) >>> 0;
    return this.randState / 4294967296;
  }
  spark(p, v, color, size, life, gravity) {
    if (this.sparks.length >= MAX_SPARKS) return;
    this.sparks.push({ p: p.slice(), v: v.slice(), color, size, life, age: 0, gravity });
  }
  impact(e) {
    const gold = e.kind === 'enemy',
      color = gold ? [1, 0.52, 0.09] : [1, 0.12, 0.08],
      p = [e.x, e.y, e.z],
      heavy = e.heavy || e.killed;
    const count = heavy ? 40 : 25;
    for (let i = 0; i < count; i++) {
      const a = this.random() * Math.PI * 2,
        speed = 1.3 + this.random() * (heavy ? 6 : 4),
        up = (this.random() - 0.18) * 3.7;
      this.spark(
        p,
        [Math.cos(a) * speed + e.dx * 1.7, up, Math.sin(a) * speed + e.dz * 1.7],
        i % 4 === 0 ? [1, 0.93, 0.62] : color,
        0.035 + this.random() * (heavy ? 0.1 : 0.065),
        0.24 + this.random() * 0.32,
        4.2
      );
    }
    for (let i = 0; i < 2; i++) {
      if (this.rings.length >= MAX_RINGS) this.rings.shift();
      this.rings.push({
        p: p.slice(),
        color,
        age: -i * 0.035,
        life: heavy ? 0.42 : 0.31,
        size: (heavy ? 1.45 : 1.0) * (1 - i * 0.34),
        energy: i === 0 ? 4.6 : 2.6
      });
    }
  }
  step(dt, combat, points, controls) {
    dt = clamp(dt, 0, 0.05);
    this.clock += dt;
    this.ribbon = this.ribbon.filter(s => this.clock - s.time < 0.29);
    for (const p of this.sparks) {
      p.age += dt;
      p.v[1] -= dt * p.gravity;
      for (let k = 0; k < 3; k++) p.p[k] += dt * p.v[k];
    }
    this.sparks = this.sparks.filter(p => p.age < p.life);
    for (const ring of this.rings) ring.age += dt;
    this.rings = this.rings.filter(r => r.age < r.life);
    if (!combat?.striking || !points) {
      this.last = null;
      return;
    }
    const [base, tip] = points;
    const serial = combat.serial;
    if (serial !== this.serial) {
      this.serial = serial;
      this.last = null;
      this.burst = false;
      this.emitTime = 0;
    }
    if (this.last && len(sub(tip, this.last.tip)) > 2.5) this.last = null; // teleport/respawn safety
    const n = this.last ? Math.min(6, Math.max(1, Math.ceil(len(sub(tip, this.last.tip)) / 0.1))) : 1;
    for (let i = 1; i <= n; i++) {
      const t = i / n;
      this.ribbon.push({
        a: this.last ? mix(this.last.base, base, t) : base.slice(),
        b: this.last ? mix(this.last.tip, tip, t) : tip.slice(),
        time: this.clock - dt * (1 - t),
        serial
      });
    }
    this.ribbon.splice(0, Math.max(0, this.ribbon.length - MAX_RIBBON));
    this.emitTime += dt;
    if (this.last && this.emitTime > 0.026) {
      this.emitTime = 0;
      const delta = sub(tip, this.last.tip),
        m = len(delta) || 1;
      for (let i = 0; i < 2; i++) {
        const p = mix(base, tip, 0.58 + 0.42 * this.random());
        const v = delta.map(x => (x / m) * (0.75 + this.random() * 1.2) + (this.random() - 0.5) * 1.2);
        this.spark(p, v, [1.0, 0.58, 0.13], 0.032 + this.random() * 0.035, 0.2 + this.random() * 0.22, 2.4);
      }
    }
    if (!this.burst && combat.phase >= ATTACKS[combat.index].impact) {
      this.burst = true;
      const pos = controls.position,
        level = waterLevelAt(controls.world, pos.x, pos.z),
        wet = level - pos.y > 0.025; // environmental accents, not hit simulation
      for (let i = 0; i < 9; i++) {
        const a = this.random() * Math.PI * 2,
          r = 0.28 + this.random() * 0.35;
        const p = [
          pos.x + Math.cos(a) * r,
          Math.max(pos.y + 0.07, wet ? level + 0.01 : pos.y + 0.07),
          pos.z + Math.sin(a) * r
        ];
        this.spark(
          p,
          [
            Math.cos(a) * (0.5 + this.random()),
            wet ? 1.5 + this.random() * 1.1 : 0.28 + this.random() * 0.55,
            Math.sin(a) * (0.5 + this.random())
          ],
          wet ? [0.36, 0.72, 0.9] : [0.48, 0.34, 0.17],
          wet ? 0.046 : 0.075,
          wet ? 0.43 : 0.32,
          wet ? 5 : 1.1
        );
      }
      if (wet && controls.ripples?.events) {
        const r = controls.ripples;
        r.events.unshift({ x: pos.x, z: pos.z, time: r.clock, level });
        r.events.length = Math.min(6, r.events.length);
      }
    }
    this.last = { base: base.slice(), tip: tip.slice() };
  }
  pack(camera) {
    let o = 0;
    const dst = this.vertices;
    const put = (p, u, v, e, c, k) => {
      dst.set([...p, u, v, e, ...c, k], o);
      o += 10;
    };
    const color = [1, 0.43, 0.065];
    for (let i = 1; i < this.ribbon.length; i++) {
      const a = this.ribbon[i - 1],
        b = this.ribbon[i];
      if (a.serial !== b.serial) continue;
      const ea = clamp(1 - (this.clock - a.time) / 0.29, 0, 1),
        eb = clamp(1 - (this.clock - b.time) / 0.29, 0, 1);
      const ra = mix(a.a, a.b, 0.23 + 0.13 * (1 - ea)),
        rb = mix(b.a, b.b, 0.23 + 0.13 * (1 - eb));
      const ta = mix(a.a, a.b, 1.06),
        tb = mix(b.a, b.b, 1.06);
      put(ra, 0, 0, ea, color, 0);
      put(ta, 1, 0, ea, color, 0);
      put(rb, 0, 1, eb, color, 0);
      put(ta, 1, 0, ea, color, 0);
      put(tb, 1, 1, eb, color, 0);
      put(rb, 0, 1, eb, color, 0);
    }
    const right = camera.right,
      up = camera.up;
    for (const s of this.sparks) {
      const age = s.age / s.life,
        e = (1 - age) ** 1.5 * (s.color[0] > 0.9 ? 2.4 : 1.2),
        k = s.size * (0.7 + age * 0.5);
      const vx = s.v[0] * right.x + s.v[1] * right.y + s.v[2] * right.z,
        vy = s.v[0] * up.x + s.v[1] * up.y + s.v[2] * up.z,
        l = Math.hypot(vx, vy),
        ux = l > 0.01 ? vx / l : 1,
        uy = l > 0.01 ? vy / l : 0,
        stretch = s.color[0] > 0.9 ? 1 + Math.min(3, l * 0.42) : 1;
      const point = (x, y) => {
        const a = k * (ux * x * stretch - uy * y),
          b = k * (uy * x * stretch + ux * y);
        return [
          s.p[0] + right.x * a + up.x * b,
          s.p[1] + right.y * a + up.y * b,
          s.p[2] + right.z * a + up.z * b
        ];
      };
      const a = point(-1, -1),
        b = point(1, -1),
        c = point(-1, 1),
        d = point(1, 1);
      put(a, 0, 0, e, s.color, 1);
      put(b, 1, 0, e, s.color, 1);
      put(c, 0, 1, e, s.color, 1);
      put(b, 1, 0, e, s.color, 1);
      put(d, 1, 1, e, s.color, 1);
      put(c, 0, 1, e, s.color, 1);
    }
    for (const r of this.rings) {
      if (r.age < 0) continue;
      const t = r.age / r.life,
        k = r.size * (0.13 + 0.87 * (1 - (1 - t) ** 2)),
        e = r.energy * (1 - t) ** 2;
      const point = (x, y) => [
        r.p[0] + k * (right.x * x + up.x * y),
        r.p[1] + k * (right.y * x + up.y * y),
        r.p[2] + k * (right.z * x + up.z * y)
      ];
      const a = point(-1, -1),
        b = point(1, -1),
        c = point(-1, 1),
        d = point(1, 1);
      put(a, 0, 0, e, r.color, 2);
      put(b, 1, 0, e, r.color, 2);
      put(c, 0, 1, e, r.color, 2);
      put(b, 1, 0, e, r.color, 2);
      put(d, 1, 1, e, r.color, 2);
      put(c, 0, 1, e, r.color, 2);
    }
    return dst.subarray(0, o);
  }
}
export class NativeSword {
  constructor(d) {
    this.d = d;
    this.effects = new SwordEffects();
    this.visible = false;
    this.fxCount = 0;
  }
  async init() {
    const d = this.d,
      r = await fetchEarly(import.meta.env.BASE_URL + 'models/weapons/quaternius-sword.json');
    if (!r.ok) throw Error('Missing sword model');
    const mesh = unpackSword(await r.json());
    this.meshCount = mesh.length / 10;
    this.mesh = buffer(d, 'Quaternius sword vertices', mesh, GPUBufferUsage.VERTEX);
    this.fx = buffer(d, 'Sword FX dynamic vertices', this.effects.vertices, GPUBufferUsage.VERTEX);
    this.frame = uniformBuffer(d, 'Sword frame', 160);
    this.data = new Float32Array(40);
    const bl = d.createBindGroupLayout({
      entries: [uniformEntry(0, GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT)]
    });
    this.bg = bg(d, bl, [[0, buf(this.frame)]]);
    const layout = d.createPipelineLayout({ bindGroupLayouts: [bl] });
    const [m, fx] = await Promise.all([
      moduleChecked(d, SWORD, 'Sword mesh'),
      moduleChecked(d, SWORD_FX, 'Sword trail and sparks')
    ]);
    const meshVertex = {
      module: m,
      entryPoint: 'vert',
      buffers: [
        {
          arrayStride: 40,
          attributes: [
            { shaderLocation: 0, offset: 0, format: 'float32x3' },
            { shaderLocation: 1, offset: 12, format: 'float32x3' },
            { shaderLocation: 2, offset: 24, format: 'float32x4' }
          ]
        }
      ]
    };
    const fxVertex = {
      module: fx,
      entryPoint: 'vert',
      buffers: [
        {
          arrayStride: 40,
          attributes: [
            { shaderLocation: 0, offset: 0, format: 'float32x3' },
            { shaderLocation: 1, offset: 12, format: 'float32x2' },
            { shaderLocation: 2, offset: 20, format: 'float32' },
            { shaderLocation: 3, offset: 24, format: 'float32x4' }
          ]
        }
      ]
    };
    const base = { layout, primitive: { topology: 'triangle-list', cullMode: 'none' } };
    const fxPipe = entryPoint =>
      d.createRenderPipelineAsync({
        ...base,
        label: 'Sword FX ' + entryPoint,
        vertex: fxVertex,
        fragment: {
          module: fx,
          entryPoint,
          targets: [
            {
              format: HDR_FORMAT,
              blend: {
                color: { srcFactor: 'one', dstFactor: 'one' },
                alpha: { srcFactor: 'zero', dstFactor: 'one' }
              }
            }
          ]
        },
        depthStencil: { format: 'depth32float', depthWriteEnabled: false, depthCompare: 'greater-equal' }
      });
    [this.pipe, this.below, this.above] = await Promise.all([
      d.createRenderPipelineAsync({
        ...base,
        label: 'Native sword',
        vertex: meshVertex,
        fragment: { module: m, entryPoint: 'frag', targets: [{ format: HDR_FORMAT }] },
        depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'greater-equal' }
      }),
      fxPipe('fragBelow'),
      fxPipe('fragAbove')
    ]);
  }
  reset() {
    this.effects.reset();
    this.visible = false;
    this.fxCount = 0;
    this.blade = null;
  }
  prepare(frame, controls, rig, camera, dt) {
    const c = controls.combat;
    this.visible = !!c?.visible && controls.mode === 'walk';
    let points = null;
    this.data.set(frame.viewProj, 0);
    if (this.visible) {
      const m = swordMatrix(rig, controls.position, controls.heading, c.equipped);
      this.data.set(m, 16);
      points = bladePoints(m);
    }
    this.blade = points;
    this.effects.step(dt, c, points, controls);
  }
  flush(frame, controls, camera) {
    const vertices = this.effects.pack(camera);
    this.fxCount = vertices.length / 10;
    if (!this.visible && !this.fxCount) return;
    this.data.set(
      [
        frame.sun.x,
        frame.sun.y,
        frame.sun.z,
        waterLevelAt(controls.world, controls.position.x, controls.position.z)
      ],
      32
    );
    this.data.set([...frame.camera.toArray(), 0], 36);
    this.d.queue.writeBuffer(this.frame, 0, this.data);
    if (this.fxCount) this.d.queue.writeBuffer(this.fx, 0, vertices);
  }
  draw(p) {
    if (!this.visible) return;
    p.setPipeline(this.pipe);
    p.setBindGroup(0, this.bg);
    p.setVertexBuffer(0, this.mesh);
    p.draw(this.meshCount);
  }
  drawFx(p, above) {
    if (!this.fxCount) return;
    p.setPipeline(above ? this.above : this.below);
    p.setBindGroup(0, this.bg);
    p.setVertexBuffer(0, this.fx);
    p.draw(this.fxCount);
  }
}
