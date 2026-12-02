import { fetchEarly } from '../engine/asset-prefetch.js';
export function buffer(device, label, data, usage) {
  const b = device.createBuffer({
    label,
    size: Math.max(4, Math.ceil(data.byteLength / 4) * 4),
    usage: usage | GPUBufferUsage.COPY_DST
  });
  if (data.byteLength) device.queue.writeBuffer(b, 0, data);
  return b;
}
export const uniformBuffer = (d, label, size) =>
  d.createBuffer({ label, size, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
export const storageBuffer = (d, label, size, extra = 0) =>
  d.createBuffer({ label, size, usage: GPUBufferUsage.STORAGE | extra });
export function worldTextures(d, w) {
  const n = w.res;
  const make = (format, data, bytes) => {
    const t = d.createTexture({
      label: 'Native ' + format,
      size: [n, n],
      format,
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST
    });
    d.queue.writeTexture({ texture: t }, data, { bytesPerRow: n * bytes, rowsPerImage: n }, [n, n]);
    return t;
  };
  const mask = w.features?.mask ?? { resolution: 2, minX: 0, minZ: 0, size: 1, pixels: new Uint8Array(16) };
  const features = d.createTexture({
    label: 'Road, ruins and vegetation mask',
    size: [mask.resolution, mask.resolution],
    format: 'rgba8unorm',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST
  });
  d.queue.writeTexture(
    { texture: features },
    mask.pixels,
    { bytesPerRow: mask.resolution * 4, rowsPerImage: mask.resolution },
    [mask.resolution, mask.resolution]
  );
  const featureBounds = uniformBuffer(d, 'Landmark mask world bounds', 16);
  d.queue.writeBuffer(featureBounds, 0, new Float32Array([mask.minX, mask.minZ, mask.size, 1 / mask.size]));
  return {
    height: make('r32float', w.heights, 4),
    density: make('r8unorm', w.density, 1),
    features,
    featureBounds
  };
}
export async function imageAsset(url) {
  const r = await fetchEarly(url);
  if (!r.ok) throw Error('Missing texture: ' + url);
  return createImageBitmap(await r.blob(), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
}
// Mipmap uploads use original source pixels; atlas (Inkwell) uses explicit gamma in WGSL.
export function imageTexture(d, img, srgb = false, alphaScales = null) {
  const w = img.width,
    h = img.height,
    levels = 1 + Math.floor(Math.log2(Math.max(w, h)));
  const tex = d.createTexture({
    size: [w, h],
    format: srgb ? 'rgba8unorm-srgb' : 'rgba8unorm',
    mipLevelCount: levels,
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT
  });
  d.queue.copyExternalImageToTexture({ source: img }, { texture: tex }, [w, h]);
  const c = new OffscreenCanvas(1, 1),
    ctx = c.getContext('2d', { willReadFrequently: !!alphaScales });
  for (let i = 1; i < levels; i++) {
    c.width = Math.max(1, w >> i);
    c.height = Math.max(1, h >> i);
    ctx.clearRect(0, 0, c.width, c.height);
    ctx.drawImage(img, 0, 0, c.width, c.height);
    if (alphaScales && alphaScales[i] !== undefined) {
      const px = ctx.getImageData(0, 0, c.width, c.height);
      for (let j = 3; j < px.data.length; j += 4) px.data[j] = Math.min(255, px.data[j] * alphaScales[i]);
      ctx.putImageData(px, 0, 0);
    }
    d.queue.copyExternalImageToTexture({ source: c }, { texture: tex, mipLevel: i }, [c.width, c.height]);
  }
  return tex;
}
export const uniformEntry = (binding, visibility) => ({ binding, visibility, buffer: { type: 'uniform' } });
export const storageEntry = (binding, visibility, readOnly = false) => ({
  binding,
  visibility,
  buffer: { type: readOnly ? 'read-only-storage' : 'storage' }
});
export const textureEntry = (
  binding,
  visibility,
  sampleType = 'unfilterable-float',
  viewDimension = '2d'
) => ({ binding, visibility, texture: { sampleType, viewDimension } });
export const samplerEntry = (binding, visibility) => ({
  binding,
  visibility,
  sampler: { type: 'filtering' }
});
export const bg = (d, layout, entries) =>
  d.createBindGroup({ layout, entries: entries.map(([binding, resource]) => ({ binding, resource })) });
export const buf = b => ({ buffer: b });
export async function moduleChecked(d, code, label) {
  const m = d.createShaderModule({ code, label });
  const info = await m.getCompilationInfo();
  const errors = info.messages.filter(m => m.type === 'error');
  if (errors.length)
    throw Error(label + '\n' + errors.map(m => `${m.lineNum}:${m.linePos} ${m.message}`).join('\n'));
  return m;
}
