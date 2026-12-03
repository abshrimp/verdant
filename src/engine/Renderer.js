import { NativeEnemies } from './NativeEnemies.js';
import { NativeSword } from './NativeSword.js';
import { AdaptiveResolution } from './adaptive-resolution.js';
import { worldTextures } from '../native/gpu.js';
import { NativeTrees } from '../native/NativeTrees.js';
import { NativeGrass } from '../native/NativeGrass.js';
import { Landmarks } from './Landmarks.js';
import { Environment } from './Environment.js';
import { NativeAvatar } from './NativeAvatar.js';
import { HDR_FEATURE, chooseHdrFormat, setHdrFormat } from './hdr-format.js';
// Resolves after the browser has painted (loading text updates are visible).
const nextPaint = () => new Promise(r => requestAnimationFrame(() => setTimeout(r, 0)));
export class Renderer {
  static async create(canvas, quality) {
    if (!isSecureContext) throw Error('WebGPU requires HTTPS (or localhost).');
    if (!navigator.gpu) throw Error('WebGPU is unavailable. Use iOS 26+ Safari or a recent Chrome/Edge.');
    const adapter =
      (await navigator.gpu.requestAdapter({
        powerPreference: quality === 'low' ? 'low-power' : 'high-performance'
      })) || (await navigator.gpu.requestAdapter());
    if (!adapter) throw Error('No WebGPU adapter available.');
    const params = new URLSearchParams(location.search),
      requiredFeatures = [];
    if (params.has('gpuTime') && adapter.features.has('timestamp-query'))
      requiredFeatures.push('timestamp-query');
    if (chooseHdrFormat(adapter.features, params) !== 'rgba16float') requiredFeatures.push(HDR_FEATURE);
    const device = await adapter.requestDevice({ requiredFeatures });
    return new Renderer(canvas, device, quality);
  }
  constructor(canvas, d, quality) {
    Object.assign(this, { canvas, d, quality });
    this.context = canvas.getContext('webgpu');
    if (!this.context) throw Error('Cannot create WebGPU context');
    this.format = navigator.gpu.getPreferredCanvasFormat();
    this.context.configure({ device: d, format: this.format, alphaMode: 'opaque' });
    this.adaptiveResolution = new AdaptiveResolution();
    this.hdrFormat = chooseHdrFormat(d.features, new URLSearchParams(location.search));
    setHdrFormat(this.hdrFormat);
    this.ready = false;
    this.gpuTiming = d.features.has('timestamp-query') ? new FrameGpuTiming(d) : null;
  }
  async init(world, progress) {
    // The grass step is several slow pieces (terrain upload, atlas decode and
    // mipmaps, four shader compiles); count them so the screen keeps moving, and
    // let the browser paint before each blocking piece.
    const GRASS_STEPS = 7,
      grassStep = n => progress(`Preparing grass… ${n}/${GRASS_STEPS}`);
    grassStep(0);
    await nextPaint();
    const tex = worldTextures(this.d, world);
    this.environment = new Environment(this.d, world, tex, this.quality);
    this.avatar = new NativeAvatar(this.d, this.quality);
    this.trees = new NativeTrees(this.d, world, tex, this.quality);
    this.grass = new NativeGrass(this.d, world, tex, this.quality);
    if (this.quality === 'low') {
      this.grass.grid = 768;
      this.grass.tiles = Math.ceil(this.grass.grid / 32);
      this.grass.count = this.grass.grid ** 2;
      this.grass.radius = 48;
      this.grass.density = 0.7;
      this.trees.farDistance = 2600;
    }
    grassStep(1);
    await this.grass.init(this.hdrFormat, 'depth32float', true, n => grassStep(1 + n));
    progress('Preparing the landscape…');
    await this.environment.init(this.format, this.grass.atlas, this.grass.sampler, (n, total) =>
      progress(`Preparing the landscape… ${n}/${total}`)
    );
    progress('Preparing stonework…');
    this.landmarks = new Landmarks(this.d, world, this.environment);
    await this.landmarks.init();
    progress('Preparing the character…');
    await this.avatar.init(msg => progress(`Preparing the character… ${msg}`));
    progress('Preparing the sword…');
    this.sword = new NativeSword(this.d);
    await this.sword.init();
    progress('Preparing the enemies…');
    this.enemies = new NativeEnemies(this.d, world, this.quality);
    await this.enemies.init();
    progress('Preparing the forest… 0/6');
    await this.trees.init(this.hdrFormat, 'depth32float', true, (n, total, name) =>
      progress(`Preparing the forest… ${n}/${total}`)
    );
    this.ready = true;
    this.resize();
  }
  get resolution() {
    return this.adaptiveResolution.scale;
  }
  observeFrame(ms) {
    return this.adaptiveResolution.observe(ms);
  }
  resize() {
    if (!this.ready) return;
    const d = this.d;
    this.adaptiveResolution.configure(
      this.canvas.clientWidth || innerWidth,
      this.canvas.clientHeight || innerHeight,
      devicePixelRatio,
      d.limits.maxTextureDimension2D
    );
    const { width: w, height: h } = this.adaptiveResolution.dimensions;
    // With FSR the canvas stays at screen size and the scene is upscaled to it;
    // otherwise the canvas matches the render size (the browser scales it).
    const out = this.adaptiveResolution.upscale > 1 ? this.adaptiveResolution.outputDimensions : null,
      upscaled = !!out && (out.width > w || out.height > h),
      cw = upscaled ? out.width : w,
      ch = upscaled ? out.height : h;
    if (
      this.color &&
      w === this.color.width &&
      h === this.color.height &&
      cw === this.canvas.width &&
      ch === this.canvas.height
    )
      return;
    this.canvas.width = cw;
    this.canvas.height = ch;
    this.canvas.style.width = '100%';
    this.canvas.style.height = '100%';
    const old = [this.color, this.depth];
    this.color = d.createTexture({
      label: 'Native scene HDR',
      size: [w, h],
      format: this.hdrFormat,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING
    });
    this.depth = d.createTexture({
      label: 'Native reverse Z depth',
      size: [w, h],
      format: 'depth32float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING
    });
    this.environment.resize(this.color, this.depth, upscaled ? { width: cw, height: ch } : null);
    d.queue
      .onSubmittedWorkDone()
      .then(() => old.forEach(t => t?.destroy()))
      .catch(() => {});
  }
  render(camera, controls, sun, fog, dt) {
    this.resize();
    camera.aspect = this.color.width / this.color.height;
    const frame = {
      camera: camera.position,
      player: controls.position,
      walk: controls.mode === 'walk',
      sun,
      fog,
      viewProj: camera.matrix(),
      width: this.color.width,
      height: this.color.height,
      starPixelScale: this.color.height / Math.max(1, this.canvas.clientHeight || innerHeight),
      ripples: controls.ripples.pack()
    };
    this.environment.update({ ...frame, camera }, dt);
    this.trees.update(frame, dt);
    this.landmarks.update(frame);
    this.avatar.prepare(frame, controls);
    this.sword.prepare(frame, controls, this.avatar.rig, camera, dt);
    this.enemies.prepare(frame, controls, camera, dt, this.sword);
    this.sword.flush(frame, controls, camera);
    this.grass.update({ ...frame, enemies: controls.combat ? this.enemies.combat.active : [] }, dt);
    this.lastViewProj = frame.viewProj;
    const e = this.d.createCommandEncoder({ label: 'VERDANT native frame' });
    const timing = this.gpuTiming?.begin();
    if (timing) {
      const mark = e.beginComputePass({
        label: 'GPU time start',
        timestampWrites: { querySet: timing.q, beginningOfPassWriteIndex: 0 }
      });
      mark.end();
    }
    this.environment.encodeCompute(e);
    this.trees.encodeCompute(e);
    this.grass.encodeCompute(e);
    const p = e.beginRenderPass({
      label: 'Native world pass',
      colorAttachments: [
        { view: this.color.createView(), clearValue: [0, 0, 0, 1], loadOp: 'clear', storeOp: 'store' }
      ],
      depthStencilAttachment: {
        view: this.depth.createView(),
        depthClearValue: 0,
        depthLoadOp: 'clear',
        depthStoreOp: 'store'
      }
    });
    this.environment.drawOpaque(p);
    this.landmarks.draw(p);
    this.trees.draw(p);
    this.grass.draw(p);
    this.enemies.draw(p);
    this.avatar.draw(p);
    this.sword.draw(p);
    // Everything above wrote depth; the sky fills only what is left.
    this.environment.drawSky(p);
    this.enemies.drawOverlay(p);
    this.avatar.draw(p, true, 'below');
    this.sword.drawFx(p, false);
    p.end();
    const water = e.beginRenderPass({
      label: 'Depth-aware transparent water',
      colorAttachments: [{ view: this.color.createView(), loadOp: 'load', storeOp: 'store' }],
      depthStencilAttachment: { view: this.depth.createView(), depthReadOnly: true }
    });
    this.environment.drawWater(water);
    this.avatar.draw(water, true, 'above');
    this.sword.drawFx(water, true);
    water.end();
    this.environment.encodeBloom(e);
    this.environment.encodeOutput(
      e,
      this.context.getCurrentTexture().createView(),
      timing ? { querySet: timing.q, endOfPassWriteIndex: 1 } : null
    );
    if (timing) this.gpuTiming.resolve(e, timing);
    this.d.queue.submit([e.finish()]);
    if (timing) this.gpuTiming.read(timing);
  }
}

// Sample at most once per 30 frames, including compute and rendering.
// No map stalls or CPU/GPU sync in the frame loop.
class FrameGpuTiming {
  constructor(d) {
    this.d = d;
    this.frames = 0;
    this.ms = null;
    this.pending = false;
    this.q = d.createQuerySet({ type: 'timestamp', count: 2 });
    this.buf = d.createBuffer({ size: 256, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC });
    this.readback = d.createBuffer({ size: 16, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
  }
  begin() {
    return !this.pending && ++this.frames % 30 === 1 ? this : null;
  }
  resolve(e) {
    e.resolveQuerySet(this.q, 0, 2, this.buf, 0);
    e.copyBufferToBuffer(this.buf, 0, this.readback, 0, 16);
    this.pending = true;
  }
  read() {
    this.readback
      .mapAsync(GPUMapMode.READ)
      .then(() => {
        const a = new BigUint64Array(this.readback.getMappedRange());
        this.ms = a[1] >= a[0] ? Number(a[1] - a[0]) / 1e6 : null;
        this.readback.unmap();
      })
      .catch(() => {})
      .finally(() => {
        this.pending = false;
      });
  }
}
