import { fetchEarly } from './asset-prefetch.js';
import { buffer, uniformBuffer, uniformEntry, storageEntry, bg, buf, moduleChecked } from '../native/gpu.js';
import { MonsterModel, monsterPose, MONSTER_WGSL } from './monster-model.js';
import { LIGHT_WGSL } from './day-night.js';
import { EnemyCombat, ENEMY_LIMIT, ENEMY_HP, ENEMY_TYPES, unpackSlime } from './enemy-combat.js';
// Strong tiers use CC0 Quaternius monsters (credits/monsters.md). Heights in metres.
export const MONSTER_MODELS = [
  null,
  { file: 'orc.glb', height: 2.3 },
  { file: 'yeti.glb', height: 3.3 },
  { file: 'dragon-evolved.glb', height: 4.6, hover: 0.9 }
];
const MONSTER_SLOTS = 6;
import { ENEMY, ENEMY_BAR } from './enemy-shader.js';
import { TelegraphRenderer } from './telegraph.js';
import { HDR_FORMAT } from './hdr-format.js';
export class NativeEnemies {
  constructor(d, world, quality) {
    this.d = d;
    let storage = null;
    try {
      storage = globalThis.localStorage ?? null;
    } catch {}
    this.combat = new EnemyCombat(world, { limit: quality === 'low' ? 12 : ENEMY_LIMIT, storage });
    this.telegraph = new TelegraphRenderer(d, world);
    this.frameCues = [];
    this.monsters = [];
    this.monsterDraws = [];
    this.clock = 0;
    this.instances = new Float32Array(ENEMY_LIMIT * 16);
    this.count = 0;
  }
  async init() {
    const d = this.d,
      r = await fetchEarly(import.meta.env.BASE_URL + 'models/enemies/pinkcannon-slime.json');
    if (!r.ok) throw Error('Missing CC0 slime model');
    const mesh = unpackSlime(await r.json());
    this.meshCount = mesh.length / 10;
    this.mesh = buffer(d, 'CC0 slime mesh', mesh, GPUBufferUsage.VERTEX);
    this.instance = buffer(d, 'Slime instances', this.instances, GPUBufferUsage.VERTEX);
    this.uniform = uniformBuffer(d, 'Slime frame', 128);
    this.data = new Float32Array(32);
    const l = d.createBindGroupLayout({
      entries: [uniformEntry(0, GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT)]
    });
    this.bind = bg(d, l, [[0, buf(this.uniform)]]);
    const layout = d.createPipelineLayout({ bindGroupLayouts: [l] });
    const [m, b] = await Promise.all([
      moduleChecked(d, ENEMY, 'Slime mesh'),
      moduleChecked(d, ENEMY_BAR, 'Slime health bar')
    ]);
    const inst = {
        arrayStride: 64,
        stepMode: 'instance',
        attributes: [
          { shaderLocation: 3, offset: 0, format: 'float32x4' },
          { shaderLocation: 4, offset: 16, format: 'float32x4' },
          { shaderLocation: 5, offset: 32, format: 'float32x4' },
          { shaderLocation: 6, offset: 48, format: 'float32x4' }
        ]
      },
      meshLayout = {
        arrayStride: 40,
        attributes: [
          { shaderLocation: 0, offset: 0, format: 'float32x3' },
          { shaderLocation: 1, offset: 12, format: 'float32x3' },
          { shaderLocation: 2, offset: 24, format: 'float32x4' }
        ]
      };
    const make = (mod, buffers, write) =>
      d.createRenderPipelineAsync({
        label: write ? 'Slime instanced mesh' : 'Slime health bars',
        layout,
        vertex: { module: mod, entryPoint: 'vert', buffers },
        fragment: { module: mod, entryPoint: 'frag', targets: [{ format: HDR_FORMAT }] },
        primitive: { topology: 'triangle-list', cullMode: write ? 'back' : 'none' },
        depthStencil: { format: 'depth32float', depthWriteEnabled: write, depthCompare: 'greater' }
      });
    [this.pipe, this.bar] = await Promise.all([
      make(m, [meshLayout, inst], true),
      make(b, [inst], false),
      this.telegraph.init(),
      this.initMonsters(l)
    ]);
  }
  async initMonsters(frameLayout) {
    const d = this.d;
    const models = await Promise.all(
      MONSTER_MODELS.map(async m => {
        if (!m) return null;
        const r = await fetchEarly(import.meta.env.BASE_URL + 'models/enemies/' + m.file);
        if (!r.ok) throw Error('Missing CC0 monster model ' + m.file);
        const model = new MonsterModel(await r.arrayBuffer(), m);
        model.gpu = buffer(d, 'Monster ' + m.file, new Uint8Array(model.vertices), GPUBufferUsage.VERTEX);
        return model;
      })
    );
    this.models = models;
    const maxJoints = Math.max(...models.filter(Boolean).map(m => m.joints.length));
    const slotLayout = d.createBindGroupLayout({
      entries: [
        uniformEntry(0, GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT),
        storageEntry(1, GPUShaderStage.VERTEX, true)
      ]
    });
    this.slots = Array.from({ length: MONSTER_SLOTS }, (_, i) => {
      const u = uniformBuffer(d, 'Monster instance ' + i, 96),
        j = d.createBuffer({
          label: 'Monster joints ' + i,
          size: maxJoints * 64,
          usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST
        });
      return {
        u,
        j,
        bind: bg(d, slotLayout, [
          [0, buf(u)],
          [1, buf(j)]
        ]),
        palette: new Float32Array(maxJoints * 16),
        data: new Float32Array(24)
      };
    });
    const mod = await moduleChecked(d, LIGHT_WGSL + MONSTER_WGSL, 'Skinned monsters');
    this.monsterPipe = await d.createRenderPipelineAsync({
      label: 'Skinned monsters',
      layout: d.createPipelineLayout({ bindGroupLayouts: [frameLayout, slotLayout] }),
      vertex: {
        module: mod,
        entryPoint: 'vert',
        buffers: [
          {
            arrayStride: 72,
            attributes: [
              { shaderLocation: 0, offset: 0, format: 'float32x3' },
              { shaderLocation: 1, offset: 12, format: 'float32x3' },
              { shaderLocation: 2, offset: 24, format: 'uint32x4' },
              { shaderLocation: 3, offset: 40, format: 'float32x4' },
              { shaderLocation: 4, offset: 56, format: 'float32x4' }
            ]
          }
        ]
      },
      fragment: { module: mod, entryPoint: 'frag', targets: [{ format: HDR_FORMAT }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'greater' }
    });
  }
  // Pose and upload the visible strong enemies, nearest first.
  prepareMonsters(frame, dt) {
    this.monsterDraws = [];
    if (!this.models) return;
    this.clock += dt;
    const cam = frame.camera;
    const list = this.combat.active
      .filter(e => e.tier > 0)
      .map(e => ({ e, d: Math.hypot(e.x - cam.x, e.z - cam.z) }))
      .filter(o => o.d < 95)
      .sort((a, b) => a.d - b.d)
      .slice(0, MONSTER_SLOTS);
    list.forEach(({ e }, i) => {
      const model = this.models[e.tier],
        slot = this.slots[i];
      const want = monsterPose(model, e, this.clock);
      const a = e.anim ?? (e.anim = { clip: want.clip, time: want.time, prev: null, since: this.clock });
      if (a.clip !== want.clip) {
        a.prev = { clip: a.clip, time: a.time };
        a.clip = want.clip;
        a.since = this.clock;
      }
      a.time = want.time;
      const blend = a.prev ? Math.min(1, (this.clock - a.since) / 0.18) : 1;
      const pose =
        a.prev && blend < 1
          ? [
              { clip: a.prev.clip, time: a.prev.time, weight: 1 },
              { clip: a.clip, time: a.time, weight: blend }
            ]
          : [{ clip: a.clip, time: a.time, weight: 1 }];
      model.palette(pose, slot.palette);
      const s = e.strike,
        leap = e.mode === 'telegraph' && s?.move === 'leap',
        hop = leap ? e.hop : 0,
        bob = model.hover ? Math.sin(this.clock * 2.1 + e.seed * 9) * 0.18 : 0;
      const c = Math.cos(e.yaw),
        sn = Math.sin(e.yaw),
        k = model.unit,
        y = e.y + model.hover + model.footOffset + hop + bob;
      slot.data.set([c * k, 0, -sn * k, 0, 0, k, 0, 0, sn * k, 0, c * k, 0, e.x, y, e.z, 1], 0);
      const glow = e.mode === 'telegraph' && s ? Math.min(1, s.t / s.time) : e.mode === 'strike' ? 1 : 0,
        fade = e.hp > 0 ? 1 : Math.max(0, 1 - Math.max(0, (e.dead - 1.3) / 0.8));
      const bodyR = 1.55 * e.scale,
        near =
          1 -
          Math.min(
            1,
            Math.max(
              0,
              (Math.hypot(cam.x - e.x, cam.y - (e.y + model.height * 0.5), cam.z - e.z) - bodyR - 0.4) / 2
            )
          );
      slot.data.set([Math.min(1, e.hit / 0.3) ** 2, glow, fade, e.tier, Math.max(0, near), 0, 0, 0], 16);
      this.d.queue.writeBuffer(slot.u, 0, slot.data);
      this.d.queue.writeBuffer(slot.j, 0, slot.palette, 0, model.joints.length * 16);
      this.monsterDraws.push({ model, slot });
    });
  }
  prepare(frame, controls, camera, dt, sword) {
    this.combat.update(dt, controls, sword.blade);
    this.frameEvents = this.combat.drainEvents();
    this.frameCues = this.combat.drainCues();
    this.telegraph.prepare(frame, controls.combat ? this.combat.telegraphs() : []);
    for (const event of this.frameEvents) {
      sword.effects.impact(event);
      if (event.kind === 'enemy') controls.impact?.(event.killed ? 0.82 : event.heavy ? 0.67 : 0.4);
    }
    this.count = 0;
    this.slimeCount = 0;
    this.monsterDraws = [];
    if (!controls.combat) return;
    this.prepareMonsters(frame, dt);
    const ordered = [
      ...this.combat.active.filter(e => !e.tier),
      ...this.combat.active.filter(e => e.tier > 0)
    ];
    for (const e of ordered) {
      const d = Math.hypot(e.x - frame.camera.x, e.z - frame.camera.z);
      if (d > 70) continue;
      const recoil = Math.hypot(e.leanX ?? 0, e.leanZ ?? 0);
      const fade = e.hp > 0 ? 1 : Math.max(0.01, 1 - Math.max(0, (e.dead - 0.18) / 0.54) ** 1.55);
      const model = e.tier ? this.models?.[e.tier] : null;
      if (!e.tier) this.slimeCount++;
      this.instances.set(
        [
          e.x,
          e.y + 0.025 + (model ? model.hover : 0),
          e.z,
          e.yaw,
          model ? model.height / 2.59 : e.scale,
          model ? 1 : e.squash,
          model ? 0 : e.hop,
          Math.min(1, e.hit / 0.3) ** 2,
          e.hp / (e.maxHp ?? ENEMY_HP),
          Math.max(e.windupGlow, e.mode === 'telegraph' ? 0.5 + 0.5 * Math.sin(performance.now() * 0.02) : 0),
          fade,
          d < (e.tier ? 34 : 18) && (e.aggro || e.hp < (e.maxHp ?? ENEMY_HP) || e.tier > 0) ? 1 : 0,
          e.leanX ?? 0,
          e.leanZ ?? 0,
          recoil,
          e.tier ?? 0
        ],
        this.count++ * 16
      );
    }
    if (!this.count) return;
    this.data.set(frame.viewProj);
    this.data.set([frame.sun.x, frame.sun.y, frame.sun.z, frame.fog], 16);
    this.data.set([...frame.camera.toArray(), 0], 20);
    this.data.set([...camera.right.toArray(), 0], 24);
    this.data.set([...camera.up.toArray(), 0], 28);
    this.d.queue.writeBuffer(this.uniform, 0, this.data);
    this.d.queue.writeBuffer(this.instance, 0, this.instances.subarray(0, this.count * 16));
  }
  draw(p) {
    this.telegraph.draw(p);
    if (this.monsterDraws.length) {
      p.setPipeline(this.monsterPipe);
      p.setBindGroup(0, this.bind);
      for (const { model, slot } of this.monsterDraws) {
        p.setBindGroup(1, slot.bind);
        p.setVertexBuffer(0, model.gpu);
        p.draw(model.vertexCount);
      }
    }
    if (!this.count) return;
    p.setPipeline(this.pipe);
    p.setBindGroup(0, this.bind);
    p.setVertexBuffer(0, this.mesh);
    p.setVertexBuffer(1, this.instance);
    if (this.slimeCount) p.draw(this.meshCount, this.slimeCount);
  }
  // Health bars do not write depth, so they are drawn after the sky.
  drawOverlay(p) {
    if (!this.count) return;
    p.setPipeline(this.bar);
    p.setBindGroup(0, this.bind);
    p.setVertexBuffer(0, this.instance);
    p.draw(6, this.count);
  }
}
