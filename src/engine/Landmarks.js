import { fetchEarly } from './asset-prefetch.js';
import {
  buffer,
  bg,
  buf,
  moduleChecked,
  uniformEntry,
  textureEntry,
  samplerEntry,
  imageTexture,
  imageAsset
} from '../native/gpu.js';
import { frustumPlanes, boxDistance, boxVisible } from '../native/frustum.js';
import { buildLandmarkMeshes, decodeRock, LANDMARK_STRIDE } from './landmark-mesh.js';
import { LANDMARK } from './landmark-shader.js';
import { HDR_FORMAT } from './hdr-format.js';
export class Landmarks {
  constructor(d, w, environment) {
    Object.assign(this, { d, w, environment });
    this.chunks = [];
    this.visible = [];
  }
  async init() {
    if (!this.w.features?.objects.length) return;
    const d = this.d,
      F = GPUShaderStage.FRAGMENT,
      V = GPUShaderStage.VERTEX;
    const response = await fetchEarly(import.meta.env.BASE_URL + 'models/landmarks/rock.glb');
    if (!response.ok) throw Error('Missing landmark rock asset');
    const source = decodeRock(await response.arrayBuffer());
    const image = await createImageBitmap(new Blob([source.image], { type: source.mime }), {
      premultiplyAlpha: 'none',
      colorSpaceConversion: 'none'
    });
    this.texture = imageTexture(d, image, true);
    image.close();
    const loadStone = async (name, srgb) => {
      const img = await imageAsset(import.meta.env.BASE_URL + 'textures/stone/' + name);
      const texture = imageTexture(d, img, srgb);
      img.close();
      return texture;
    };
    [this.stoneAlbedo, this.stoneDetail] = await Promise.all([
      loadStone('weathered-stone.jpg', true),
      loadStone('weathered-stone-normal-ao.png', false)
    ]);
    const sampler = d.createSampler({
      magFilter: 'linear',
      minFilter: 'linear',
      mipmapFilter: 'linear',
      addressModeU: 'repeat',
      addressModeV: 'repeat',
      maxAnisotropy: 4
    });
    const l = d.createBindGroupLayout({
      entries: [
        uniformEntry(0, V | F),
        textureEntry(1, F, 'float'),
        samplerEntry(2, F),
        textureEntry(3, F, 'float'),
        textureEntry(4, F, 'float')
      ]
    });
    this.bind = bg(d, l, [
      [0, buf(this.environment.uniform)],
      [1, this.texture.createView()],
      [2, sampler],
      [3, this.stoneAlbedo.createView()],
      [4, this.stoneDetail.createView()]
    ]);
    const m = await moduleChecked(d, LANDMARK, 'Native stone and rock material');
    this.pipeline = await d.createRenderPipelineAsync({
      label: 'Native landmarks',
      layout: d.createPipelineLayout({ bindGroupLayouts: [l] }),
      vertex: {
        module: m,
        entryPoint: 'vert',
        buffers: [
          {
            arrayStride: LANDMARK_STRIDE * 4,
            attributes: [
              { shaderLocation: 0, offset: 0, format: 'float32x3' },
              { shaderLocation: 1, offset: 12, format: 'float32x3' },
              { shaderLocation: 2, offset: 24, format: 'float32x2' },
              { shaderLocation: 3, offset: 32, format: 'float32x2' }
            ]
          }
        ]
      },
      fragment: { module: m, entryPoint: 'frag', targets: [{ format: HDR_FORMAT }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'greater-equal' }
    });
    this.chunks = buildLandmarkMeshes(this.w.features.objects, source).map(c => ({
      v: buffer(d, 'Landmark chunk vertices', c.vertices, GPUBufferUsage.VERTEX),
      i: buffer(d, 'Landmark chunk indices', c.indices, GPUBufferUsage.INDEX),
      count: c.indices.length,
      bounds: c.bounds
    }));
  }
  update(frame) {
    const planes = frustumPlanes(frame.viewProj);
    this.visible = this.chunks.filter(
      c => boxDistance(frame.camera, ...c.bounds) < 1800 && boxVisible(planes, ...c.bounds)
    );
  }
  draw(p) {
    if (!this.visible.length) return;
    p.setPipeline(this.pipeline);
    p.setBindGroup(0, this.bind);
    for (const c of this.visible) {
      p.setVertexBuffer(0, c.v);
      p.setIndexBuffer(c.i, 'uint32');
      p.drawIndexed(c.count);
    }
  }
}
