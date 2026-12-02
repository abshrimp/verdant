// Island heightmap + tree density on the GPU.
// The same simplex / fbm / ridged noise as terrain-source.js and the same
// density rule as World.buildDensity, in f32. Generating 4096² texels takes
// ~25 s of CPU time but a fraction of a second on a GPU. If anything fails,
// World.generate falls back to the CPU workers.
import { WORLD_SIZE, SEED, LAKE } from './config.js';
import { lakeLevel } from './terrain-source.js';

// Same permutation table as noise.js createNoise(seed).
export function permutation(seed = SEED) {
  const p = new Uint32Array(256),
    perm = new Uint32Array(512);
  for (let i = 0; i < 256; i++) p[i] = i;
  let s = seed >>> 0;
  for (let i = 255; i > 0; i--) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    const j = s % (i + 1);
    const t = p[i];
    p[i] = p[j];
    p[j] = t;
  }
  for (let i = 0; i < 512; i++) perm[i] = p[i & 255];
  return perm;
}

export const GENERATOR_WGSL = /* wgsl */ `
struct Params { n: u32, rowStart: u32, size: f32, texel: f32, lake: vec4f }
@group(0) @binding(0) var<uniform> P: Params;
@group(0) @binding(1) var<storage, read> perm: array<u32, 512>;
@group(0) @binding(2) var<storage, read_write> heights: array<f32>;
@group(0) @binding(3) var<storage, read_write> density: array<u32>;

const F2 = 0.36602540378443865;
const G2 = 0.21132486540518713;
const GRAD = array<vec2f, 8>(vec2f(1, 1), vec2f(-1, 1), vec2f(1, -1), vec2f(-1, -1),
                             vec2f(1, 0), vec2f(-1, 0), vec2f(0, 1), vec2f(0, -1));

fn corner(h: u32, x: f32, y: f32) -> f32 {
  var t = 0.5 - x * x - y * y;
  if (t <= 0.0) { return 0.0; }
  t *= t;
  return t * t * dot(GRAD[perm[h] & 7u], vec2f(x, y));
}
fn simplex(x: f32, y: f32) -> f32 {
  let s = (x + y) * F2;
  let i = floor(x + s);
  let j = floor(y + s);
  let t = (i + j) * G2;
  let x0 = x - (i - t);
  let y0 = y - (j - t);
  let i1 = select(0u, 1u, x0 > y0);
  let j1 = 1u - i1;
  let x1 = x0 - f32(i1) + G2;
  let y1 = y0 - f32(j1) + G2;
  let x2 = x0 - 1.0 + 2.0 * G2;
  let y2 = y0 - 1.0 + 2.0 * G2;
  let ii = u32(i32(i) & 255);
  let jj = u32(i32(j) & 255);
  return 70.0 * (corner(ii + perm[jj], x0, y0) + corner(ii + i1 + perm[jj + j1], x1, y1) +
                 corner(ii + 1u + perm[jj + 1u], x2, y2));
}
fn fbm(px: f32, py: f32, octaves: i32) -> f32 {
  var x = px; var y = py; var sum = 0.0; var amp = 1.0; var norm = 0.0;
  for (var o = 0; o < octaves; o++) {
    sum += simplex(x, y) * amp;
    norm += amp;
    amp *= 0.5;
    x = x * 2.0 + 17.13;
    y = y * 2.0 - 9.71;
  }
  return sum / norm;
}
fn ridged(px: f32, py: f32, octaves: i32) -> f32 {
  var x = px; var y = py; var sum = 0.0; var amp = 0.5; var weight = 1.0; var norm = 0.0;
  for (var o = 0; o < octaves; o++) {
    var n = 1.0 - abs(simplex(x, y));
    n *= n;
    n *= weight;
    weight = clamp(n * 2.0, 0.0, 1.0);
    sum += n * amp;
    norm += amp;
    amp *= 0.5;
    x = x * 2.03 + 31.7;
    y = y * 2.03 - 11.3;
  }
  return sum / norm;
}
fn sstep(a: f32, b: f32, x: f32) -> f32 {
  let t = clamp((x - a) / (b - a), 0.0, 1.0);
  return t * t * (3.0 - 2.0 * t);
}
fn rawHeight(x: f32, z: f32) -> f32 {
  let wx = x + 450.0 * fbm(x * 0.00025 + 3.1, z * 0.00025 + 7.7, 3);
  let wz = z + 450.0 * fbm(x * 0.00025 - 5.3, z * 0.00025 + 1.9, 3);
  let r = length(vec2f(wx, wz * 1.12)) / 7000.0;
  let coast = 1.0 - sstep(0.5, 1.05, r + 0.2 * fbm(x * 0.0003, z * 0.0003, 5));
  let hills = fbm(wx * 0.0007, wz * 0.0007, 6) * 0.5 + 0.5;
  let ridge = ridged(wx * 0.00042, wz * 0.00042, 8);
  let mMask = sstep(0.45, 0.9, 0.6 * (1.0 - r) + 0.5 * (fbm(x * 0.0002 + 11.0, z * 0.0002 - 4.0, 3) * 0.5 + 0.5));
  let land = 6.0 + hills * 85.0 + pow(ridge, 1.7) * 1250.0 * mMask;
  return land * coast - 120.0 * (1.0 - coast);
}
fn terrainHeight(x: f32, z: f32) -> f32 {
  let hRaw = rawHeight(x, z);
  let level = P.lake.w;
  var d = length(vec2f(x - P.lake.x, z - P.lake.y)) / P.lake.z;
  if (d > 2.6) { return hRaw; }
  d += 0.12 * fbm(x * 0.004, z * 0.004, 3);
  var bowl = level + 3.0 + 25.0 * (d - 1.0);
  if (d < 1.0) { bowl = level + 3.0 - 30.0 * (1.0 - sstep(0.0, 1.0, d)); }
  let outer = hRaw + (max(hRaw, level + 3.0) - hRaw) * (1.0 - sstep(1.9, 2.6, d));
  return bowl + (outer - bowl) * sstep(1.0, 1.9, d);
}
fn forestAt(x: f32, z: f32) -> f32 {
  return fbm(x * 0.0011 + 50.0, z * 0.0011 - 20.0, 4) + 0.25 * fbm(x * 0.006, z * 0.006, 2);
}
fn coord(i: u32) -> f32 { return ((f32(i) + 0.5) / f32(P.n) - 0.5) * P.size; }

@compute @workgroup_size(8, 8)
fn genHeight(@builtin(global_invocation_id) id: vec3u) {
  let j = id.y + P.rowStart;
  if (id.x >= P.n || j >= P.n) { return; }
  heights[j * P.n + id.x] = terrainHeight(coord(id.x), coord(j));
}

fn h(i: i32, j: i32) -> f32 {
  let n = i32(P.n);
  return heights[u32(clamp(j, 0, n - 1) * n + clamp(i, 0, n - 1))];
}
fn densityAt(i: i32, j: i32) -> u32 {
  let slope = length(vec2f(h(i + 1, j) - h(i - 1, j), h(i, j + 1) - h(i, j - 1))) / (2.0 * P.texel);
  let y = h(i, j);
  let env = (1.0 - sstep(0.45, 0.85, slope)) * sstep(1.5, 7.0, y) * (1.0 - sstep(520.0, 780.0, y));
  let x = coord(u32(i));
  let z = coord(u32(j));
  var d = max(sstep(-0.3, 0.12, forestAt(x, z)) * 0.95 * env, 0.08 * env);
  if (length(vec2f(x - P.lake.x, z - P.lake.y)) < P.lake.z * 1.6 && y < P.lake.w + 2.5) { d = 0.0; }
  return u32(floor(d * 255.0 + 0.5));
}
// Four texels per u32, little-endian, so the buffer reads back as a Uint8Array.
@compute @workgroup_size(8, 8)
fn genDensity(@builtin(global_invocation_id) id: vec3u) {
  let j = id.y + P.rowStart;
  let i = id.x * 4u;
  if (i >= P.n || j >= P.n) { return; }
  var packed = 0u;
  for (var k = 0u; k < 4u; k++) { packed |= densityAt(i32(i + k), i32(j)) << (8u * k); }
  density[(j * P.n + i) / 4u] = packed;
}
`;

// Rows per dispatch: keeps each submission short (no GPU watchdog resets) and
// gives the loading screen progress steps.
export const GPU_BAND = 512;

export async function generateOnGPU(device, N, onProgress = () => {}) {
  if (N % 8 || N * N * 4 > device.limits.maxStorageBufferBindingSize) throw new Error('size');
  const module = device.createShaderModule({ code: GENERATOR_WGSL });
  // One explicit layout: 'auto' would drop the bindings an entry point does not use.
  const entry = (binding, type) => ({ binding, visibility: GPUShaderStage.COMPUTE, buffer: { type } });
  const groupLayout = device.createBindGroupLayout({
    entries: [entry(0, 'uniform'), entry(1, 'read-only-storage'), entry(2, 'storage'), entry(3, 'storage')]
  });
  const layout = device.createPipelineLayout({ bindGroupLayouts: [groupLayout] });
  const [heightPipe, densityPipe] = await Promise.all(
    ['genHeight', 'genDensity'].map(entryPoint =>
      device.createComputePipelineAsync({ layout, compute: { module, entryPoint } })
    )
  );
  const STORAGE = GPUBufferUsage.STORAGE,
    COPY_SRC = GPUBufferUsage.COPY_SRC,
    COPY_DST = GPUBufferUsage.COPY_DST;
  const permBuf = device.createBuffer({ size: 512 * 4, usage: STORAGE | COPY_DST });
  device.queue.writeBuffer(permBuf, 0, permutation());
  const heightBuf = device.createBuffer({ size: N * N * 4, usage: STORAGE | COPY_SRC });
  const densityBuf = device.createBuffer({ size: N * N, usage: STORAGE | COPY_SRC });
  const bands = Math.ceil(N / GPU_BAND);
  const params = [];
  for (let b = 0; b < bands; b++) {
    const buf = device.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | COPY_DST });
    const data = new ArrayBuffer(32),
      u = new Uint32Array(data),
      f = new Float32Array(data);
    u[0] = N;
    u[1] = b * GPU_BAND;
    f[2] = WORLD_SIZE;
    f[3] = WORLD_SIZE / N;
    f.set([LAKE.x, LAKE.z, LAKE.radius, lakeLevel], 4);
    device.queue.writeBuffer(buf, 0, data);
    params.push(buf);
  }
  const bind = b =>
    device.createBindGroup({
      layout: groupLayout,
      entries: [
        { binding: 0, resource: { buffer: params[b] } },
        { binding: 1, resource: { buffer: permBuf } },
        { binding: 2, resource: { buffer: heightBuf } },
        { binding: 3, resource: { buffer: densityBuf } }
      ]
    });
  const run = async (pipe, b, groupsX, weight, base) => {
    const e = device.createCommandEncoder(),
      pass = e.beginComputePass();
    pass.setPipeline(pipe);
    pass.setBindGroup(0, bind(b));
    pass.dispatchWorkgroups(groupsX, Math.ceil(Math.min(GPU_BAND, N - b * GPU_BAND) / 8));
    pass.end();
    device.queue.submit([e.finish()]);
    await device.queue.onSubmittedWorkDone();
    onProgress(base + (weight * (b + 1)) / bands);
  };
  // Heights first (density reads neighbouring rows), then density.
  for (let b = 0; b < bands; b++) await run(heightPipe, b, N / 8, 0.8, 0);
  for (let b = 0; b < bands; b++) await run(densityPipe, b, Math.ceil(N / 32), 0.15, 0.8);
  const readH = device.createBuffer({ size: N * N * 4, usage: GPUBufferUsage.MAP_READ | COPY_DST });
  const readD = device.createBuffer({ size: N * N, usage: GPUBufferUsage.MAP_READ | COPY_DST });
  const e = device.createCommandEncoder();
  e.copyBufferToBuffer(heightBuf, 0, readH, 0, N * N * 4);
  e.copyBufferToBuffer(densityBuf, 0, readD, 0, N * N);
  device.queue.submit([e.finish()]);
  await Promise.all([readH.mapAsync(GPUMapMode.READ), readD.mapAsync(GPUMapMode.READ)]);
  const heights = new Float32Array(readH.getMappedRange().slice(0));
  const density = new Uint8Array(readD.getMappedRange().slice(0));
  for (const b of [readH, readD, heightBuf, densityBuf, permBuf, ...params]) b.destroy();
  onProgress(1);
  return { heights, density, lakeLevel };
}

// Plausibility check before trusting GPU output (a broken driver must not
// produce a flat or NaN island): finite, sea around the edge, land and peaks.
export function plausibleIsland(heights, N) {
  let land = 0,
    peak = -Infinity;
  for (let k = 0; k < heights.length; k += 97) {
    const v = heights[k];
    if (!Number.isFinite(v)) return false;
    if (v > 0) land++;
    peak = Math.max(peak, v);
  }
  const samples = Math.ceil(heights.length / 97);
  return (
    heights[0] < 0 && heights[N * N - 1] < 0 && land > samples * 0.2 && land < samples * 0.8 && peak > 300
  );
}
