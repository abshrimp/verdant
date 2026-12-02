import { grow } from './grow-tree.js';
import { readTreePack, downloadTreePack } from './tree-pack.js';
import { frustumPlanes, boxVisible, boxDistance } from './frustum.js';
import { VARIANTS } from './nanite/trees.ts';
import { maskOf, coverageScales } from './nanite/alpha.ts';
import {
  TREE_CULL,
  TREE_FINALIZE,
  TREE_MESH,
  TREE_CARD,
  ATLAS_BAKE,
  BASES,
  SLOT_COUNT,
  DRAW_COUNT,
  VISIBLE_COUNT
} from './tree-shaders.js';
import {
  buffer,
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
const TILE = 32,
  MAX_TILES = 4096,
  VIEWS = 8,
  ATLAS = 256;
const VERTEX_LAYOUT = [
  {
    arrayStride: 32,
    attributes: [
      { shaderLocation: 0, offset: 0, format: 'float32x3' },
      { shaderLocation: 1, offset: 12, format: 'float32x3' },
      { shaderLocation: 2, offset: 24, format: 'float32x2' }
    ]
  }
];
function meshGPU(d, part) {
  const remap = new Map(),
    indices = new Uint32Array(part.idx.length),
    vertices = [];
  for (let i = 0; i < part.idx.length; i++) {
    const src = part.idx[i];
    let dst = remap.get(src);
    if (dst === undefined) {
      dst = vertices.length / 8;
      remap.set(src, dst);
      vertices.push(
        part.pos[src * 3],
        part.pos[src * 3 + 1],
        part.pos[src * 3 + 2],
        part.nrm[src * 3],
        part.nrm[src * 3 + 1],
        part.nrm[src * 3 + 2],
        part.uv[src * 2],
        part.uv[src * 2 + 1]
      );
    }
    indices[i] = dst;
  }
  return {
    vertex: buffer(d, 'Tree mesh vertices', new Float32Array(vertices), GPUBufferUsage.VERTEX),
    index: buffer(d, 'Tree mesh indices', indices, GPUBufferUsage.INDEX),
    count: indices.length
  };
}
export class NativeTrees {
  constructor(d, world, tex, quality) {
    this.d = d;
    this.world = world;
    this.tex = tex;
    this.quality = quality;
    this.enabled = true;
    this.nearDistance = quality === 'low' ? 18 : 25;
    this.midDistance = quality === 'low' ? 65 : 95;
    this.farDistance = quality === 'low' ? 3500 : 6000;
    this.tierRange = quality === 'low' ? 450 : 650;
    this.stats = { tiles: 0, cells: 0, variants: [] };
    this.planes = [];
    this.range = { min: 0, max: 0 };
    this.time = 0;
    this.draws = [];
  }
  async init(format, depthFormat, reversed, progress = () => {}) {
    const d = this.d,
      C = GPUShaderStage.COMPUTE,
      V = GPUShaderStage.VERTEX,
      F = GPUShaderStage.FRAGMENT;
    this.u = uniformBuffer(d, 'Tree frame', 240);
    this.tileData = new Float32Array(MAX_TILES * 4);
    this.tiles = buffer(d, 'Tree tiles', this.tileData, GPUBufferUsage.STORAGE);
    this.visible = storageBuffer(d, 'Tree compact visible records', VISIBLE_COUNT * 16);
    this.counts = storageBuffer(
      d,
      'Tree visibility counts',
      SLOT_COUNT * 4,
      GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC
    );
    this.args = storageBuffer(
      d,
      'Tree indirect indexed arguments',
      DRAW_COUNT * 20,
      GPUBufferUsage.INDIRECT | GPUBufferUsage.COPY_SRC
    );
    this.indexCounts = buffer(
      d,
      'Tree geometry index counts',
      new Uint32Array(DRAW_COUNT),
      GPUBufferUsage.STORAGE
    );
    const layout = entries => d.createBindGroupLayout({ entries });
    const cullL = layout([
      uniformEntry(0, C),
      storageEntry(1, C, true),
      storageEntry(2, C),
      storageEntry(3, C),
      textureEntry(4, C),
      textureEntry(5, C),
      textureEntry(6, C),
      uniformEntry(7, C)
    ]);
    const finalL = layout([storageEntry(0, C), storageEntry(1, C), storageEntry(2, C, true)]);
    const frameL = layout([uniformEntry(0, V | F), storageEntry(1, V, true)]);
    const modelL = layout([uniformEntry(0, V | F), samplerEntry(1, F), textureEntry(2, F, 'float')]);
    const cardL = layout([
      uniformEntry(0, V | F),
      samplerEntry(1, F),
      textureEntry(2, F, 'float', '2d-array')
    ]);
    const bakeL = layout([uniformEntry(0, V | F), samplerEntry(1, F), textureEntry(2, F, 'float')]);
    const compute = async (code, name, entry, l) =>
      d.createComputePipelineAsync({
        label: name,
        layout: d.createPipelineLayout({ bindGroupLayouts: [l] }),
        compute: { module: await moduleChecked(d, code, name), entryPoint: entry }
      });
    [this.cullPipeline, this.finalPipeline] = await Promise.all([
      compute(TREE_CULL, 'Tree GPU culling', 'cull', cullL),
      compute(TREE_FINALIZE, 'Tree indirect finalize', 'finalize', finalL)
    ]);
    const render = async (code, name, vert, frag, ls, fmt, depth, rev, vertexBuffers, mode = 'opaque') => {
      const m = await moduleChecked(d, code, name);
      return d.createRenderPipelineAsync({
        label: name,
        layout: d.createPipelineLayout({ bindGroupLayouts: ls }),
        vertex: { module: m, entryPoint: vert, buffers: vertexBuffers },
        fragment: {
          module: m,
          entryPoint: frag,
          targets: [{ format: fmt, ...(mode === 'depth' ? { writeMask: 0 } : {}) }]
        },
        primitive: { topology: 'triangle-list', cullMode: 'none' },
        depthStencil: {
          format: depth,
          depthWriteEnabled: mode !== 'shade',
          depthCompare: mode === 'shade' ? 'equal' : rev ? 'greater-equal' : 'less-equal'
        }
      });
    };
    // Leaves are alpha-tested. A discard in the shading pass turns off early
    // depth rejection, so overlapping leaves would each be lit. The prepass
    // writes leaf depth with the alpha test only, then the shading pass lights
    // each visible leaf pixel once. ?prepass=0 turns it off for comparison.
    this.leafPrepass = new URLSearchParams(globalThis.location?.search ?? '').get('prepass') !== '0';
    [
      this.meshPipeline,
      this.cardPipeline,
      this.bakePipeline,
      this.leafDepthPipeline,
      this.leafShadePipeline
    ] = await Promise.all([
      render(
        TREE_MESH,
        'Native Nanite-source tree meshes',
        'meshVertex',
        'meshFragment',
        [frameL, modelL],
        format,
        depthFormat,
        reversed,
        VERTEX_LAYOUT
      ),
      render(
        TREE_CARD,
        'Native tree impostors',
        'cardVertex',
        'cardFragment',
        [frameL, cardL],
        format,
        depthFormat,
        reversed,
        []
      ),
      render(
        ATLAS_BAKE,
        'Tree source atlas bake',
        'vert',
        'frag',
        [bakeL],
        'rgba8unorm',
        'depth32float',
        false,
        VERTEX_LAYOUT
      ),
      ...(this.leafPrepass
        ? [
            render(
              TREE_MESH,
              'Tree leaf depth prepass',
              'meshVertex',
              'meshDepth',
              [frameL, modelL],
              format,
              depthFormat,
              reversed,
              VERTEX_LAYOUT,
              'depth'
            ),
            render(
              TREE_MESH,
              'Tree leaf shading (depth equal)',
              'meshVertex',
              'meshShade',
              [frameL, modelL],
              format,
              depthFormat,
              reversed,
              VERTEX_LAYOUT,
              'shade'
            )
          ]
        : [])
    ]);
    this.cullBG = bg(d, cullL, [
      [0, buf(this.u)],
      [1, buf(this.tiles)],
      [2, buf(this.visible)],
      [3, buf(this.counts)],
      [4, this.tex.height.createView()],
      [5, this.tex.density.createView()],
      [6, this.tex.features.createView()],
      [7, buf(this.tex.featureBounds)]
    ]);
    this.finalBG = bg(d, finalL, [
      [0, buf(this.counts)],
      [1, buf(this.args)],
      [2, buf(this.indexCounts)]
    ]);
    this.frameBG = bg(d, frameL, [
      [0, buf(this.u)],
      [1, buf(this.visible)]
    ]);
    this.sampler = d.createSampler({
      magFilter: 'linear',
      minFilter: 'linear',
      mipmapFilter: 'linear',
      addressModeU: 'repeat',
      addressModeV: 'repeat',
      maxAnisotropy: 4
    });
    this.cardSampler = d.createSampler({
      magFilter: 'linear',
      minFilter: 'linear',
      addressModeU: 'clamp-to-edge',
      addressModeV: 'clamp-to-edge'
    });
    this.cardIndex = buffer(d, 'Impostor quad', new Uint32Array([0, 1, 2, 2, 1, 3]), GPUBufferUsage.INDEX);
    const assets = new Map();
    const asset = async (name, leaf) => {
      const key = name + (leaf ? '_color.png' : '_color_1k.jpg');
      if (!assets.has(key))
        assets.set(
          key,
          (async () => {
            const img = await imageAsset(import.meta.env.BASE_URL + 'textures/nanite/' + key);
            let mask = null,
              scales = null;
            if (leaf) {
              const c = new OffscreenCanvas(1024, 1024),
                ctx = c.getContext('2d', { willReadFrequently: true });
              ctx.drawImage(img, 0, 0, 1024, 1024);
              const pixels = ctx.getImageData(0, 0, 1024, 1024).data;
              mask = maskOf(pixels, 1024);
              scales = coverageScales(pixels, 1024, 11);
            }
            const tex = imageTexture(d, img, true, scales);
            img.close();
            return { tex, mask };
          })()
        );
      return assets.get(key);
    };
    const prebuilt = await readTreePack(import.meta.env.BASE_URL + 'tree-assets/trees.vtr');
    const baking = new URLSearchParams(location.search).get('bakeTrees') === '1';
    const generated = baking ? new Array(VARIANTS.length) : null;
    const indexData = new Uint32Array(DRAW_COUNT);
    let next = 0,
      done = 0;
    const job = async () => {
      for (;;) {
        const id = next++;
        if (id >= VARIANTS.length) return;
        const v = VARIANTS[id];
        const [bark, leaf] = await Promise.all([asset(v.bark, false), asset(v.leaf, true)]);
        const grown = prebuilt?.[id] ?? (await grow(v, id, leaf.mask));
        if (generated) generated[id] = grown;
        let halfW = 0,
          lo = 0,
          hi = 1;
        for (const part of [grown.full.bark, grown.full.leaves])
          for (let i = 0; i < part.pos.length; i += 3) {
            halfW = Math.max(halfW, Math.hypot(part.pos[i], part.pos[i + 2]) / v.height);
            lo = Math.min(lo, part.pos[i + 1] / v.height);
            hi = Math.max(hi, part.pos[i + 1] / v.height);
          }
        const bounds = [Math.max(0.1, halfW * 1.055), (hi - lo) * 0.53, (hi + lo) * 0.5, VIEWS];
        const textures = [bark.tex, leaf.tex];
        for (const [lod, cut] of [grown.full, grown.mid].entries())
          for (const [kind, part] of [cut.bark, cut.leaves].entries()) {
            const mesh = meshGPU(d, part);
            const draw = id * 5 + lod * 2 + kind;
            const u = uniformBuffer(d, 'Tree model parameters', 32);
            d.queue.writeBuffer(u, 0, new Float32Array([BASES[id * 3 + lod], v.height, kind, 0, ...bounds]));
            this.draws[draw] = {
              ...mesh,
              leaf: kind === 1,
              pipeline: kind === 1 && this.leafPrepass ? this.leafShadePipeline : this.meshPipeline,
              bg: bg(d, modelL, [
                [0, buf(u)],
                [1, this.sampler],
                [2, textures[kind].createView()]
              ])
            };
            indexData[draw] = mesh.count;
          }
        const atlas = await this.bake(grown.bake, textures, bounds, v.height, bakeL);
        const u = uniformBuffer(d, 'Tree impostor parameters', 32);
        d.queue.writeBuffer(u, 0, new Float32Array([BASES[id * 3 + 2], v.height, 1, 1, ...bounds]));
        const draw = id * 5 + 4;
        this.draws[draw] = {
          index: this.cardIndex,
          count: 6,
          pipeline: this.cardPipeline,
          bg: bg(d, cardL, [
            [0, buf(u)],
            [1, this.cardSampler],
            [2, atlas.createView({ dimension: '2d-array' })]
          ])
        };
        indexData[draw] = 6;
        this.stats.variants[id] = {
          preset: v.preset,
          seed: v.seed,
          full: (grown.full.bark.idx.length + grown.full.leaves.idx.length) / 3,
          mid: (grown.mid.bark.idx.length + grown.mid.leaves.idx.length) / 3
        };
        progress(++done, VARIANTS.length, v.preset);
      }
    };
    if (this.quality === 'low') await job();
    else await Promise.all([job(), job()]);
    d.queue.writeBuffer(this.indexCounts, 0, indexData);
    if (generated) {
      const btn = document.getElementById('export-trees');
      btn.hidden = false;
      btn.onclick = () => downloadTreePack(generated);
    }
  }
  async bake(cut, textures, bounds, height, layout) {
    const d = this.d,
      atlas = d.createTexture({
        label: 'Original model impostors',
        size: [ATLAS, ATLAS, VIEWS],
        format: 'rgba8unorm',
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING
      });
    const depth = d.createTexture({
      size: [ATLAS, ATLAS],
      format: 'depth32float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT
    });
    const meshes = [meshGPU(d, cut.bark), meshGPU(d, cut.leaves)];
    const uniforms = [];
    const e = d.createCommandEncoder({ label: 'Bake tree views' });
    for (let v = 0; v < VIEWS; v++) {
      const angle = (v / VIEWS) * Math.PI * 2;
      const p = e.beginRenderPass({
        colorAttachments: [
          {
            view: atlas.createView({ dimension: '2d', baseArrayLayer: v, arrayLayerCount: 1 }),
            clearValue: { r: 0, g: 0, b: 0, a: 0 },
            loadOp: 'clear',
            storeOp: 'store'
          }
        ],
        depthStencilAttachment: {
          view: depth.createView(),
          depthClearValue: 1,
          depthLoadOp: 'clear',
          depthStoreOp: 'discard'
        }
      });
      p.setPipeline(this.bakePipeline);
      for (let k = 0; k < 2; k++) {
        const m = meshes[k];
        if (!m.count) continue;
        const u = uniformBuffer(d, 'Atlas view', 32);
        uniforms.push(u);
        d.queue.writeBuffer(
          u,
          0,
          new Float32Array([Math.cos(angle), Math.sin(angle), k, 0, bounds[0], bounds[1], bounds[2], height])
        );
        p.setBindGroup(
          0,
          bg(d, layout, [
            [0, buf(u)],
            [1, this.sampler],
            [2, textures[k].createView()]
          ])
        );
        p.setVertexBuffer(0, m.vertex);
        p.setIndexBuffer(m.index, 'uint32');
        p.drawIndexed(m.count);
      }
      p.end();
    }
    d.queue.submit([e.finish()]);
    await d.queue.onSubmittedWorkDone();
    depth.destroy();
    uniforms.forEach(u => u.destroy());
    meshes.forEach(m => {
      m.vertex.destroy();
      m.index.destroy();
    });
    return atlas;
  }
  update(frame, dt) {
    this.time += dt;
    this.active = this.enabled;
    this.stats.tiles = 0;
    this.stats.cells = 0;
    if (!this.active) return;
    const c = frame.camera;
    this.planes = frustumPlanes(frame.viewProj);
    const tiles = [];
    const select = (cx, cz, tier) => {
      const cells = TILE << tier,
        size = cells * 4,
        x = cx * 4,
        z = cz * 4;
      this.world.rangeOf(x, z, size, this.range);
      if (this.range.max < 0.3) return;
      const bounds = [x, this.range.min, z, x + size, this.range.max + 28, z + size];
      if (!boxVisible(this.planes, ...bounds)) return;
      const dist = boxDistance(c, ...bounds);
      if (dist > this.farDistance) return;
      if (!tier || dist >= this.tierRange * Math.pow(2, tier - 1)) {
        tiles.push({ cx, cz, tier, dist });
        return;
      }
      const h = cells >> 1;
      select(cx, cz, tier - 1);
      select(cx + h, cz, tier - 1);
      select(cx, cz + h, tier - 1);
      select(cx + h, cz + h, tier - 1);
    };
    const tier = 4,
      root = TILE << tier,
      half = this.world.size / 8;
    for (let z = -half; z < half; z += root) for (let x = -half; x < half; x += root) select(x, z, tier);
    tiles.sort((a, b) => a.dist - b.dist);
    const n = Math.min(tiles.length, MAX_TILES);
    for (let i = 0; i < n; i++) {
      const t = tiles[i];
      this.tileData.set([t.cx, t.cz, 1 << t.tier, t.tier], i * 4);
    }
    if (n) this.d.queue.writeBuffer(this.tiles, 0, this.tileData.subarray(0, n * 4));
    this.stats.tiles = n;
    this.stats.cells = n * 1024;
    const w = this.world,
      a = new Float32Array(60);
    a.set(frame.viewProj, 0);
    a.set([c.x, c.y, c.z, this.time], 16);
    a.set([w.size, w.size / w.res, n, 0], 20);
    a.set([w.lake.x, w.lake.z, w.lake.level, w.lake.radius * 1.6], 24);
    a.set([frame.sun.x, frame.sun.y, frame.sun.z, frame.fog], 28);
    this.planes.forEach((p, i) => a.set(p, 32 + i * 4));
    a.set([this.nearDistance, this.midDistance, this.farDistance, this.tierRange], 56);
    this.d.queue.writeBuffer(this.u, 0, a);
  }
  encodeCompute(e) {
    if (!this.active) return;
    e.clearBuffer(this.counts);
    const p = e.beginComputePass({ label: 'Native forest culling + indirect args' });
    if (this.stats.tiles) {
      p.setPipeline(this.cullPipeline);
      p.setBindGroup(0, this.cullBG);
      p.dispatchWorkgroups(this.stats.tiles * 8);
    }
    p.setPipeline(this.finalPipeline);
    p.setBindGroup(0, this.finalBG);
    p.dispatchWorkgroups(1);
    p.end();
  }
  draw(p) {
    if (!this.active) return;
    if (this.leafPrepass) {
      p.setPipeline(this.leafDepthPipeline);
      p.setBindGroup(0, this.frameBG);
      for (let i = 0; i < this.draws.length; i++) {
        const draw = this.draws[i];
        if (!draw?.count || !draw.leaf) continue;
        p.setBindGroup(1, draw.bg);
        p.setVertexBuffer(0, draw.vertex);
        p.setIndexBuffer(draw.index, 'uint32');
        p.drawIndexedIndirect(this.args, i * 20);
      }
    }
    for (let i = 0; i < this.draws.length; i++) {
      const draw = this.draws[i];
      if (!draw?.count) continue;
      p.setPipeline(draw.pipeline);
      p.setBindGroup(0, this.frameBG);
      p.setBindGroup(1, draw.bg);
      if (draw.vertex) p.setVertexBuffer(0, draw.vertex);
      p.setIndexBuffer(draw.index, 'uint32');
      p.drawIndexedIndirect(this.args, i * 20);
    }
  }
}
