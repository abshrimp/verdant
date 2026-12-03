import {
  buffer,
  uniformBuffer,
  buf,
  bg,
  moduleChecked,
  uniformEntry,
  textureEntry,
  samplerEntry,
  imageAsset,
  imageTexture
} from '../native/gpu.js';
import { selectTerrain, terrainMesh } from './terrain-lod.js';
import {
  STARS,
  SKY,
  TERRAIN,
  SHADOW,
  WATER,
  WATER_LITE,
  PRESENT,
  BLOOM_EXTRACT,
  BLOOM_WIDE
} from './environment-shaders.js';
import { createStarCatalog } from './star-field.js';
import { Ocean, oceanMesh } from './Ocean.js';
import { HDR_FORMAT } from './hdr-format.js';
import { EASU_WGSL, RCAS_WGSL, easuConstants, rcasConstants } from './fsr.js';
export class Environment {
  constructor(d, w, tex, quality) {
    Object.assign(this, { d, w, tex, quality });
    this.range = 640;
    this.count = 0;
    this.shadowSize = quality === 'low' ? 512 : 1024;
    this.shadowKey = '';
    this.time = 0;
    this.fftWater = true;
  }
  async init(canvasFormat, grassAtlas, grassSampler, onStep = () => {}) {
    const d = this.d,
      V = GPUShaderStage.VERTEX,
      F = GPUShaderStage.FRAGMENT,
      C = GPUShaderStage.COMPUTE;
    const layout = entries => d.createBindGroupLayout({ entries });
    // Progress: four setup steps (ocean, sky, foam and sand textures), then the
    // nine render pipelines. Each texture builds its mipmaps on the main thread,
    // so the browser paints the new count first.
    const SETUP = 4,
      PIPELINES = 9,
      paint = () => new Promise(r => requestAnimationFrame(() => setTimeout(r, 0)));
    this.ocean = new Ocean(d);
    await this.ocean.init();
    onStep(1, SETUP + PIPELINES);
    const galaxy = await imageAsset(import.meta.env.BASE_URL + 'textures/sky/milky-way.png');
    await paint();
    this.galaxy = imageTexture(d, galaxy, true);
    galaxy.close();
    onStep(2, SETUP + PIPELINES);
    this.galaxySampler = d.createSampler({
      magFilter: 'linear',
      minFilter: 'linear',
      mipmapFilter: 'linear',
      addressModeU: 'repeat',
      addressModeV: 'clamp-to-edge'
    });
    const foam = await imageAsset(import.meta.env.BASE_URL + 'textures/water/foam-lace.png');
    await paint();
    this.shoreFoam = imageTexture(d, foam, false);
    foam.close();
    onStep(3, SETUP + PIPELINES);
    const sand = await imageAsset(import.meta.env.BASE_URL + 'textures/sand/sand-packed.png');
    await paint();
    this.sand = imageTexture(d, sand, false);
    sand.close();
    onStep(4, SETUP + PIPELINES);
    const waterGrid = oceanMesh();
    this.waterVertex = buffer(d, 'Ocean grid', waterGrid.vertices, GPUBufferUsage.VERTEX);
    this.waterIndex = buffer(d, 'Ocean indices', waterGrid.indices, GPUBufferUsage.INDEX);
    this.waterIndexCount = waterGrid.indices.length;
    this.uniform = uniformBuffer(d, 'Native world frame', 288);
    const u = uniformEntry(0, V | F | C),
      ht = textureEntry(1, V | F | C),
      dt = textureEntry(2, V | F | C);
    const skyL = layout([u, textureEntry(1, F, 'float'), samplerEntry(2, F)]),
      starL = layout([u]),
      waterL = layout([
        u,
        ht,
        dt,
        ...this.ocean.renderEntries,
        textureEntry(7, F, 'float'),
        textureEntry(8, F, 'float'),
        textureEntry(9, F, 'depth')
      ]),
      liteL = layout([
        u,
        ht,
        dt,
        samplerEntry(6, F),
        textureEntry(7, F, 'float'),
        textureEntry(9, F, 'depth')
      ]),
      terrainL = layout([
        u,
        ht,
        dt,
        textureEntry(3, F),
        textureEntry(4, F, 'float'),
        samplerEntry(5, F),
        textureEntry(6, F),
        uniformEntry(7, F),
        textureEntry(8, F, 'float'),
        samplerEntry(9, F)
      ]),
      shadowL = layout([
        u,
        ht,
        dt,
        { binding: 3, visibility: C, storageTexture: { format: 'rgba8unorm', access: 'write-only' } }
      ]);
    this.bloomL = layout([textureEntry(0, F, 'float'), samplerEntry(1, F)]);
    this.presentL = layout([
      textureEntry(0, F, 'float'),
      samplerEntry(1, F),
      textureEntry(2, F, 'float'),
      textureEntry(3, F, 'float'),
      uniformEntry(4, F)
    ]);
    this.waterL = waterL;
    this.liteL = liteL;
    this.sampler = d.createSampler({ magFilter: 'linear', minFilter: 'linear' });
    this.shadows = d.createTexture({
      size: [this.shadowSize, this.shadowSize],
      format: 'rgba8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING
    });
    const common = [
      [0, buf(this.uniform)],
      [1, this.tex.height.createView()],
      [2, this.tex.density.createView()]
    ];
    this.skyBG = bg(d, skyL, [common[0], [1, this.galaxy.createView()], [2, this.galaxySampler]]);
    this.starBG = bg(d, starL, [common[0]]);
    const catalog = createStarCatalog();
    this.starCount = catalog.length / 8;
    this.starBuffer = buffer(d, 'Native stellar catalogue', catalog, GPUBufferUsage.VERTEX);
    this.waterCommon = common;
    this.terrainBG = bg(d, terrainL, [
      ...common,
      [3, this.shadows.createView()],
      [4, grassAtlas.createView()],
      [5, grassSampler],
      [6, this.tex.features.createView()],
      [7, buf(this.tex.featureBounds)],
      [8, this.sand.createView()],
      [9, this.ocean.sampler]
    ]);
    this.shadowBG = bg(d, shadowL, [...common, [3, this.shadows.createView()]]);
    const render = async (code, label, l, buffers = [], depth = null, fmt = HDR_FORMAT) => {
      const m = await moduleChecked(d, code, label);
      return d.createRenderPipelineAsync({
        label,
        layout: d.createPipelineLayout({ bindGroupLayouts: [l] }),
        vertex: { module: m, entryPoint: 'vert', buffers },
        fragment: {
          module: m,
          entryPoint: 'frag',
          targets: [
            {
              format: fmt,
              ...(depth === 'stars'
                ? {
                    blend: {
                      color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
                      alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' }
                    }
                  }
                : depth === 'water'
                  ? {
                      blend: {
                        color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
                        alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' }
                      }
                    }
                  : {})
            }
          ]
        },
        primitive: { topology: 'triangle-list', cullMode: 'none' },
        ...(depth
          ? {
              depthStencil: {
                format: 'depth32float',
                depthWriteEnabled: depth === 'write',
                // The sky and stars are drawn after the opaque world at the far plane
                // (reverse Z: depth 0), so pixels already covered skip the sky shader.
                depthCompare: 'greater-equal'
              }
            }
          : {})
      });
    };
    const grid = terrainMesh();
    this.vertex = buffer(d, 'Terrain grid', grid.vertices, GPUBufferUsage.VERTEX);
    this.index = buffer(d, 'Terrain indices', grid.indices, GPUBufferUsage.INDEX);
    this.indexCount = grid.indices.length;
    this.instances = buffer(d, 'Terrain LOD instances', new Float32Array(4096 * 4), GPUBufferUsage.VERTEX);
    [
      this.sky,
      this.stars,
      this.terrain,
      this.water,
      this.liteWater,
      this.present,
      this.bloomExtract,
      this.bloomWide,
      this.shadow
    ] = await (() => {
      let n = SETUP;
      const track = list =>
        Promise.all(
          list.map(p =>
            p.then(v => {
              onStep(++n, SETUP + list.length);
              return v;
            })
          )
        );
      return track;
    })()([
      render(
        SKY.replaceAll('HDR_DITHER', HDR_FORMAT === 'rg11b10ufloat' ? '.031' : '0.0'),
        'Native sky',
        skyL,
        [],
        'sky'
      ),
      render(
        STARS,
        'Native point stars',
        starL,
        [
          {
            arrayStride: 32,
            stepMode: 'instance',
            attributes: [
              { shaderLocation: 0, format: 'float32x4', offset: 0 },
              { shaderLocation: 1, format: 'float32x4', offset: 16 }
            ]
          }
        ],
        'stars'
      ),
      render(
        TERRAIN,
        'Native CDLOD terrain',
        terrainL,
        [
          { arrayStride: 8, attributes: [{ shaderLocation: 0, format: 'float32x2', offset: 0 }] },
          {
            arrayStride: 16,
            stepMode: 'instance',
            attributes: [{ shaderLocation: 1, format: 'float32x4', offset: 0 }]
          }
        ],
        'write'
      ),
      render(
        WATER,
        'web-ocean FFT water',
        waterL,
        [{ arrayStride: 8, attributes: [{ shaderLocation: 0, format: 'float32x2', offset: 0 }] }],
        'water'
      ),
      render(
        WATER_LITE,
        'Lightweight water',
        liteL,
        [{ arrayStride: 8, attributes: [{ shaderLocation: 0, format: 'float32x2', offset: 0 }] }],
        'water'
      ),
      render(PRESENT, 'Native ACES output', this.presentL, [], null, canvasFormat),
      render(BLOOM_EXTRACT, 'Quarter resolution HDR bloom', this.bloomL),
      render(BLOOM_WIDE, 'Eighth resolution bloom', this.bloomL),
      (async () =>
        d.createComputePipelineAsync({
          label: 'Terrain shadow bake',
          layout: d.createPipelineLayout({ bindGroupLayouts: [shadowL] }),
          compute: { module: await moduleChecked(d, SHADOW, 'Native terrain shadows'), entryPoint: 'bake' }
        }))()
    ]);
    // FSR 1 upscaling, used when the scene is rendered below screen size: tone map
    // at render size (no dither), EASU up to the screen, RCAS sharpen + dither.
    this.fsrL = layout([textureEntry(0, F, 'float'), uniformEntry(1, F)]);
    this.easuUniform = uniformBuffer(d, 'FSR EASU constants', 16);
    this.rcasUniform = uniformBuffer(d, 'FSR RCAS constants', 16);
    d.queue.writeBuffer(this.rcasUniform, 0, rcasConstants());
    const fullscreen = async (code, label, l, format) => {
      const m = await moduleChecked(d, code, label);
      return d.createRenderPipelineAsync({
        label,
        layout: d.createPipelineLayout({ bindGroupLayouts: [l] }),
        vertex: { module: m, entryPoint: 'vert' },
        fragment: { module: m, entryPoint: 'frag', targets: [{ format }] },
        primitive: { topology: 'triangle-list' }
      });
    };
    const presentNoDither = PRESENT.replace('+dither,1.)', ',1.)');
    if (presentNoDither === PRESENT) throw Error('Present shader dither not found');
    [this.presentLdr, this.easu, this.rcas] = await Promise.all([
      render(presentNoDither, 'Tone mapping before FSR', this.presentL, [], null, 'rgba8unorm'),
      fullscreen(EASU_WGSL, 'FSR 1 EASU upscale', this.fsrL, 'rgba8unorm'),
      fullscreen(RCAS_WGSL, 'FSR 1 RCAS sharpen', this.fsrL, canvasFormat)
    ]);
  }
  resize(color, depth, output = null) {
    const d = this.d,
      old = [...(this.bloomTextures ?? []), ...(this.fsrTextures ?? [])];
    this.fsrTextures = null;
    this.fsrOut = output;
    if (output) {
      const ldr = (w, h, label) =>
        d.createTexture({
          label,
          size: [w, h],
          format: 'rgba8unorm',
          usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING
        });
      this.fsrTextures = [
        ldr(color.width, color.height, 'FSR input (tone mapped)'),
        ldr(output.width, output.height, 'FSR EASU output')
      ];
      d.queue.writeBuffer(
        this.easuUniform,
        0,
        easuConstants(color.width, color.height, output.width, output.height)
      );
      this.easuBG = bg(d, this.fsrL, [
        [0, this.fsrTextures[0].createView()],
        [1, buf(this.easuUniform)]
      ]);
      this.rcasBG = bg(d, this.fsrL, [
        [0, this.fsrTextures[1].createView()],
        [1, buf(this.rcasUniform)]
      ]);
    }
    const make = (div, label) =>
      d.createTexture({
        label,
        size: [Math.max(1, Math.ceil(color.width / div)), Math.max(1, Math.ceil(color.height / div))],
        format: HDR_FORMAT,
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING
      });
    this.bloomTextures = [make(4, 'Bloom near'), make(8, 'Bloom wide')];
    const [near, wide] = this.bloomTextures;
    this.bloomExtractBG = bg(d, this.bloomL, [
      [0, color.createView()],
      [1, this.sampler]
    ]);
    this.bloomWideBG = bg(d, this.bloomL, [
      [0, near.createView()],
      [1, this.sampler]
    ]);
    this.presentBG = bg(d, this.presentL, [
      [0, color.createView()],
      [1, this.sampler],
      [2, near.createView()],
      [3, wide.createView()],
      [4, buf(this.uniform)]
    ]);
    const foam = this.shoreFoam.createView(),
      dv = depth.createView();
    this.waterBG = this.ocean.foamTextures.map(t =>
      bg(d, this.waterL, [
        ...this.waterCommon,
        ...this.ocean.renderResources,
        [7, foam],
        [8, t.createView()],
        [9, dv]
      ])
    );
    this.liteBG = bg(d, this.liteL, [...this.waterCommon, [6, this.ocean.sampler], [7, foam], [9, dv]]);
    d.queue
      .onSubmittedWorkDone()
      .then(() => old.forEach(t => t.destroy()))
      .catch(() => {});
  }
  encodeBloom(e) {
    for (const [i, pipeline, bind] of [
      [0, this.bloomExtract, this.bloomExtractBG],
      [1, this.bloomWide, this.bloomWideBG]
    ]) {
      const p = e.beginRenderPass({
        label: pipeline.label,
        colorAttachments: [
          {
            view: this.bloomTextures[i].createView(),
            loadOp: 'clear',
            storeOp: 'store',
            clearValue: [0, 0, 0, 1]
          }
        ]
      });
      p.setPipeline(pipeline);
      p.setBindGroup(0, bind);
      p.draw(3);
      p.end();
    }
  }
  update(frame, dt) {
    this.time += dt;
    const { camera, sun, viewProj, fog } = frame,
      w = this.w;
    const a = new Float32Array(72);
    a.set(viewProj);
    a.set([...camera.position.toArray(), this.time], 16);
    a.set([sun.x, sun.y, sun.z, fog], 20);
    a.set([w.size, w.size / w.res, frame.width, frame.height], 24);
    this.showStars = sun.y < -0.08;
    a.set([w.lake.x, w.lake.z, w.lake.level, w.lake.radius * 1.6], 28);
    const tan = Math.tan(camera.fov / 2);
    a.set([...camera.right.toArray(), tan * camera.aspect], 32);
    a.set([...camera.up.toArray(), tan], 36);
    a.set([...camera.forward.toArray(), frame.starPixelScale ?? 1], 40);
    a.set(
      [
        this.range,
        frame.ripples?.[2] < 2.5 ? 1 : 0,
        frame.walk === false ? 1e6 : (frame.player?.x ?? 0),
        frame.walk === false ? 1e6 : (frame.player?.z ?? 0)
      ],
      44
    );
    if (frame.ripples) a.set(frame.ripples, 48);
    else for (let i = 0; i < 6; i++) a[50 + i * 4] = 99;
    this.d.queue.writeBuffer(this.uniform, 0, a);
    const instances = selectTerrain(w, camera.position, viewProj, this.range);
    this.count = instances.length / 4;
    if (this.count) this.d.queue.writeBuffer(this.instances, 0, instances);
    this.nextShadowKey = sun.y < 0 ? 'night' : [sun.x, sun.y, sun.z].map(v => Math.round(v * 20)).join(',');
  }
  encodeCompute(e) {
    if (this.fftWater) this.ocean.encode(e, this.time);
    if (this.nextShadowKey === this.shadowKey) return;
    this.shadowKey = this.nextShadowKey;
    const p = e.beginComputePass({ label: 'Native shadow bake' });
    p.setPipeline(this.shadow);
    p.setBindGroup(0, this.shadowBG);
    p.dispatchWorkgroups(Math.ceil(this.shadowSize / 8), Math.ceil(this.shadowSize / 8));
    p.end();
  }
  // Sky and stars: draw after everything that writes depth. Only pixels still at
  // the cleared far depth run the (cloud-heavy) sky shader.
  drawSky(p) {
    p.setPipeline(this.sky);
    p.setBindGroup(0, this.skyBG);
    p.draw(3);
    if (this.showStars) {
      p.setPipeline(this.stars);
      p.setBindGroup(0, this.starBG);
      p.setVertexBuffer(0, this.starBuffer);
      p.draw(6, this.starCount);
    }
  }
  drawOpaque(p) {
    if (this.count) {
      p.setPipeline(this.terrain);
      p.setBindGroup(0, this.terrainBG);
      p.setVertexBuffer(0, this.vertex);
      p.setVertexBuffer(1, this.instances);
      p.setIndexBuffer(this.index, 'uint16');
      p.drawIndexed(this.indexCount, this.count);
    }
  }
  drawWater(p) {
    if (!this.fftWater) {
      p.setPipeline(this.liteWater);
      p.setBindGroup(0, this.liteBG);
    } else {
      p.setPipeline(this.water);
      p.setBindGroup(0, this.waterBG[this.ocean.foamIndex]);
    }
    p.setVertexBuffer(0, this.waterVertex);
    p.setIndexBuffer(this.waterIndex, 'uint16');
    p.drawIndexed(this.waterIndexCount, 2);
  }
  // Tone mapping to the screen; with FSR, three passes (see resize).
  encodeOutput(e, view, timestampWrites = null) {
    const pass = (target, pipeline, bind, last) => {
      const p = e.beginRenderPass({
        label: pipeline.label,
        ...(last && timestampWrites ? { timestampWrites } : {}),
        colorAttachments: [{ view: target, clearValue: [0, 0, 0, 1], loadOp: 'clear', storeOp: 'store' }]
      });
      p.setPipeline(pipeline);
      p.setBindGroup(0, bind);
      p.draw(3);
      p.end();
    };
    if (!this.fsrOut) return pass(view, this.present, this.presentBG, true);
    pass(this.fsrTextures[0].createView(), this.presentLdr, this.presentBG, false);
    pass(this.fsrTextures[1].createView(), this.easu, this.easuBG, false);
    pass(view, this.rcas, this.rcasBG, true);
  }
}
