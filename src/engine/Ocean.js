import {
  uniformBuffer,
  storageBuffer,
  moduleChecked,
  buf,
  bg,
  textureEntry,
  samplerEntry
} from '../native/gpu.js';
import {
  OCEAN_N as N,
  OCEAN_CASCADES as C,
  OCEAN_LOGN as LOGN,
  OCEAN_INIT,
  OCEAN_EVOLVE,
  OCEAN_ROWS,
  OCEAN_COLS,
  OCEAN_MIPS,
  OCEAN_FOAM,
  FOAM_N,
  OceanClock,
  oceanUniform
} from './ocean-sim.js';
export class Ocean {
  constructor(d) {
    this.d = d;
    this.clock = new OceanClock();
    this.initialized = false;
  }
  async init() {
    const d = this.d;
    this.uniform = uniformBuffer(d, 'Ocean spectrum parameters', 112);
    const size = N * N * C * 16;
    const storage = name => storageBuffer(d, 'Ocean ' + name, size);
    this.h0 = storage('initial spectrum');
    this.a = storage('spectrum A');
    this.b = storage('spectrum B');
    this.ra = storage('rows A');
    this.rb = storage('rows B');
    const make = label =>
      d.createTexture({
        label,
        size: [N, N, C],
        format: 'rgba16float',
        mipLevelCount: LOGN + 1,
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING
      });
    this.disp = make('Ocean displacement');
    this.deriv = make('Ocean derivatives');
    this.mom = make('Ocean LEAN moments');
    this.textures = [this.disp, this.deriv, this.mom];
    this.sampler = d.createSampler({
      addressModeU: 'repeat',
      addressModeV: 'repeat',
      magFilter: 'linear',
      minFilter: 'linear',
      mipmapFilter: 'linear'
    });
    const compile = async (code, label) =>
      d.createComputePipelineAsync({
        label,
        layout: 'auto',
        compute: { module: await moduleChecked(d, code, label), entryPoint: 'main' }
      });
    [this.pInit, this.pEvolve, this.pRows, this.pCols, this.pMips] = await Promise.all([
      compile(OCEAN_INIT, 'Ocean spectrum init'),
      compile(OCEAN_EVOLVE, 'Ocean spectrum evolve'),
      compile(OCEAN_ROWS, 'Ocean inverse FFT rows'),
      compile(OCEAN_COLS, 'Ocean inverse FFT columns'),
      compile(OCEAN_MIPS, 'Ocean slope moment mips')
    ]);
    const bind = (p, rs) =>
      bg(
        d,
        p.getBindGroupLayout(0),
        rs.map((r, i) => [i, r])
      );
    const views = m =>
      this.textures.map(t => t.createView({ dimension: '2d-array', baseMipLevel: m, mipLevelCount: 1 }));
    this.gInit = bind(this.pInit, [buf(this.uniform), buf(this.h0)]);
    this.gEvolve = bind(this.pEvolve, [buf(this.uniform), buf(this.h0), buf(this.a), buf(this.b)]);
    this.gRows = bind(this.pRows, [buf(this.a), buf(this.b), buf(this.ra), buf(this.rb)]);
    this.gCols = bind(this.pCols, [buf(this.ra), buf(this.rb), ...views(0)]);
    this.gMips = Array.from({ length: LOGN }, (_, i) => bind(this.pMips, [...views(i), ...views(i + 1)]));
    this.foamUniform = uniformBuffer(d, 'Foam dt', 16);
    this.foamIndex = 0;
    this.foamTime = null;
    this.foamTextures = Array.from({ length: 2 }, (_, i) =>
      d.createTexture({
        label: 'Whitecap history ' + i,
        size: [FOAM_N, FOAM_N],
        format: 'rgba8unorm',
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING
      })
    );
    this.pFoam = await compile(OCEAN_FOAM, 'Ocean whitecap advection');
    this.gFoam = this.foamTextures.map((t, i) =>
      bind(this.pFoam, [
        buf(this.foamUniform),
        t.createView(),
        this.foamTextures[1 - i].createView(),
        this.disp.createView({ dimension: '2d-array' }),
        this.deriv.createView({ dimension: '2d-array' }),
        this.sampler
      ])
    );
  }
  get renderEntries() {
    const vis = GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT;
    return [3, 4, 5].map(i => textureEntry(i, vis, 'float', '2d-array')).concat(samplerEntry(6, vis));
  }
  get renderResources() {
    return this.textures
      .map((t, i) => [3 + i, t.createView({ dimension: '2d-array' })])
      .concat([[6, this.sampler]]);
  }
  encode(e, time) {
    if (!this.clock.due(time)) return false;
    this.d.queue.writeBuffer(this.uniform, 0, oceanUniform(time));
    const dispatch = (p, g, x, y, z) => {
      const pass = e.beginComputePass({ label: p.label });
      pass.setPipeline(p);
      pass.setBindGroup(0, g);
      pass.dispatchWorkgroups(x, y, z);
      pass.end();
    };
    if (!this.initialized) {
      dispatch(this.pInit, this.gInit, N / 8, N / 8, C);
      this.initialized = true;
    }
    dispatch(this.pEvolve, this.gEvolve, N / 8, N / 8, C);
    dispatch(this.pRows, this.gRows, N, 1, C);
    dispatch(this.pCols, this.gCols, N, 1, C);
    for (let m = 1; m <= LOGN; m++)
      dispatch(this.pMips, this.gMips[m - 1], Math.ceil((N >> m) / 8), Math.ceil((N >> m) / 8), C);
    const dt = this.foamTime === null ? 1 / 30 : Math.max(0, Math.min(0.1, time - this.foamTime));
    this.foamTime = time;
    this.d.queue.writeBuffer(this.foamUniform, 0, new Float32Array([dt, 0, 0, 0]));
    dispatch(this.pFoam, this.gFoam[this.foamIndex], FOAM_N / 8, FOAM_N / 8, 1);
    this.foamIndex = 1 - this.foamIndex;
    return true;
  }
}
// A camera-centered regular central patch plus progressively wider spacing.
// A single indexed grid has no inter-patch seams. Lake uses the same grid with
// a camera-centered nonlinear mapping. 2*64²*2 triangles total, independent of map size.
export function oceanMesh(n = 64) {
  const vertices = new Float32Array((n + 1) ** 2 * 2),
    indices = new Uint16Array(n * n * 6);
  let v = 0,
    k = 0;
  for (let y = 0; y <= n; y++)
    for (let x = 0; x <= n; x++) {
      vertices[v++] = (x / n) * 2 - 1;
      vertices[v++] = (y / n) * 2 - 1;
    }
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      const a = y * (n + 1) + x,
        b = a + 1,
        c = a + n + 1,
        d = c + 1;
      indices.set([a, c, b, b, c, d], k);
      k += 6;
    }
  return { vertices, indices };
}
