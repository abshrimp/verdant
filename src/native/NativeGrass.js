import { slimeGrassRadius } from '../engine/enemy-combat.js';
import {
  COMPACT_GRASS_SHADER,
  RESET_SHADER,
  TILE_CULL_SHADER,
  HIERARCHICAL_CULL_SHADER
} from './grass-shaders.js';
import {
  uniformBuffer,
  storageBuffer,
  imageAsset,
  imageTexture,
  uniformEntry,
  storageEntry,
  textureEntry,
  samplerEntry,
  bg,
  buf,
  moduleChecked
} from './gpu.js';
export class NativeGrass {
  constructor(device, world, tex, quality) {
    this.d = device;
    this.world = world;
    this.tex = tex;
    this.enabled = true;
    this.grid = quality === 'low' ? 1024 : 2048;
    this.spacing = 0.145;
    this.radius = quality === 'low' ? 65 : 105;
    this.density = 0.84;
    this.size = 0.55;
    this.heightScale = 0.78;
    this.time = 0;
    this.tiles = Math.ceil(this.grid / 32);
    this.count = this.grid * this.grid;
  }
  // step(n): 1 atlas decoded, 2 mipmaps built, 3–5 compute shaders, 6 draw shader.
  async init(format, depthFormat, reversed, step = () => {}) {
    const d = this.d,
      C = GPUShaderStage.COMPUTE,
      V = GPUShaderStage.VERTEX,
      F = GPUShaderStage.FRAGMENT;
    this.u = uniformBuffer(d, 'Inkwell scene uniforms', 288);
    this.visible = storageBuffer(d, 'Inkwell visible IDs', this.count * 4);
    this.tileList = storageBuffer(d, 'Inkwell visible tiles', this.tiles * this.tiles * 4);
    this.args = storageBuffer(
      d,
      'Inkwell indirect draw',
      16,
      GPUBufferUsage.INDIRECT | GPUBufferUsage.COPY_SRC
    );
    this.dispatch = storageBuffer(
      d,
      'Inkwell indirect dispatch',
      12,
      GPUBufferUsage.INDIRECT | GPUBufferUsage.COPY_SRC
    );
    const image = await imageAsset(
      import.meta.env.BASE_URL + 'textures/inkwell/hearth-grass-atlas-v6-palette.png'
    );
    step(1);
    await new Promise(r => requestAnimationFrame(() => setTimeout(r, 0)));
    this.atlas = imageTexture(d, image);
    image.close();
    step(2);
    this.sampler = d.createSampler({
      magFilter: 'linear',
      minFilter: 'linear',
      mipmapFilter: 'linear',
      addressModeU: 'repeat',
      addressModeV: 'repeat'
    });
    const layout = e => d.createBindGroupLayout({ entries: e });
    const resetL = layout([storageEntry(0, C), storageEntry(1, C)]);
    const tileL = layout([uniformEntry(0, C), storageEntry(1, C), storageEntry(2, C)]);
    const cullL = layout([
      uniformEntry(0, C),
      storageEntry(1, C, true),
      storageEntry(2, C),
      storageEntry(5, C),
      textureEntry(6, C),
      textureEntry(7, C),
      textureEntry(8, C),
      uniformEntry(9, C)
    ]);
    const drawL = layout([
      uniformEntry(0, V | F),
      storageEntry(1, V, true),
      samplerEntry(3, V),
      textureEntry(4, V, 'float'),
      textureEntry(6, V)
    ]);
    const pipe = async (code, label, entry, l) =>
      d.createComputePipelineAsync({
        label,
        layout: d.createPipelineLayout({ bindGroupLayouts: [l] }),
        compute: { module: await moduleChecked(d, code, label), entryPoint: entry }
      });
    let compiled = 2;
    const counted = p => p.then(v => (step(++compiled), v));
    [this.reset, this.tile, this.cull] = await Promise.all([
      counted(pipe(RESET_SHADER, 'Grass reset', 'reset', resetL)),
      counted(pipe(TILE_CULL_SHADER, 'Grass tile cull', 'compactTiles', tileL)),
      counted(pipe(HIERARCHICAL_CULL_SHADER, 'Grass candidate cull', 'compactTileCandidates', cullL))
    ]);
    const m = await moduleChecked(d, COMPACT_GRASS_SHADER, 'Inkwell draw');
    this.renderPipeline = await d.createRenderPipelineAsync({
      label: 'Inkwell raw WebGPU grass',
      layout: d.createPipelineLayout({ bindGroupLayouts: [drawL] }),
      vertex: { module: m, entryPoint: 'grassVertex' },
      fragment: { module: m, entryPoint: 'grassFragment', targets: [{ format }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: {
        format: depthFormat,
        depthWriteEnabled: true,
        depthCompare: reversed ? 'greater-equal' : 'less-equal'
      }
    });
    step(6);
    this.resetBG = bg(d, resetL, [
      [0, buf(this.args)],
      [1, buf(this.dispatch)]
    ]);
    this.tileBG = bg(d, tileL, [
      [0, buf(this.u)],
      [1, buf(this.tileList)],
      [2, buf(this.dispatch)]
    ]);
    this.cullBG = bg(d, cullL, [
      [0, buf(this.u)],
      [1, buf(this.tileList)],
      [2, buf(this.visible)],
      [5, buf(this.args)],
      [6, this.tex.height.createView()],
      [7, this.tex.density.createView()],
      [8, this.tex.features.createView()],
      [9, buf(this.tex.featureBounds)]
    ]);
    this.drawBG = bg(d, drawL, [
      [0, buf(this.u)],
      [1, buf(this.visible)],
      [3, this.sampler],
      [4, this.atlas.createView()],
      [6, this.tex.height.createView()]
    ]);
  }
  update(frame, dt) {
    this.time += dt;
    const { camera, player, sun, width, height, viewProj } = frame,
      w = this.world;
    const a = new Float32Array(72);
    a.set(viewProj, 0);
    a.set([camera.x, camera.y, camera.z, this.time], 16);
    a.set([this.grid, this.spacing, this.radius, this.density], 20);
    a.set(
      [
        0.9 * this.size,
        Math.min(0.082, this.spacing * 0.56) * this.size,
        1.15 * this.size * this.heightScale,
        4177
      ],
      24
    );
    a.set([width, height, 1, this.size], 28);
    a.set(
      [
        w.size,
        w.size / w.res,
        Math.floor(camera.x / this.spacing) - this.grid / 2,
        Math.floor(camera.z / this.spacing) - this.grid / 2
      ],
      32
    );
    a.set([w.lake.x, w.lake.z, w.lake.level, w.lake.radius * 1.6], 36);
    a.set([player.x, player.y, player.z, frame.walk ? 1 : 0], 40);
    a.set([sun.x, sun.y, sun.z, Math.max(0.5, Math.min(1.5, 0.8 + sun.y))], 44);
    const nearby = (frame.enemies ?? [])
      .filter(e => Math.hypot(e.x - player.x, e.z - player.z) < 22)
      .sort((a, b) => Math.hypot(a.x - player.x, a.z - player.z) - Math.hypot(b.x - player.x, b.z - player.z))
      .slice(0, 6);
    nearby.forEach((e, i) =>
      a.set([e.x, e.z, slimeGrassRadius(e), e.hp > 0 ? 1 : Math.max(0, 1 - e.dead / 0.72)], 48 + i * 4)
    );
    this.d.queue.writeBuffer(this.u, 0, a);
    this.active = this.enabled && camera.y - w.heightAt(camera.x, camera.z) < this.radius * 0.65;
  }
  encodeCompute(e) {
    if (!this.active) return;
    const p = e.beginComputePass({ label: 'Inkwell hierarchical grass' });
    p.setPipeline(this.reset);
    p.setBindGroup(0, this.resetBG);
    p.dispatchWorkgroups(1);
    p.setPipeline(this.tile);
    p.setBindGroup(0, this.tileBG);
    p.dispatchWorkgroups(Math.ceil((this.tiles * this.tiles) / 256));
    p.setPipeline(this.cull);
    p.setBindGroup(0, this.cullBG);
    p.dispatchWorkgroupsIndirect(this.dispatch, 0);
    p.end();
  }
  draw(p) {
    if (!this.active) return;
    p.setPipeline(this.renderPipeline);
    p.setBindGroup(0, this.drawBG);
    p.drawIndirect(this.args, 0);
  }
}
