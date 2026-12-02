import { AVATAR_FILE, fetchEarly, downloadProgress, gunzipIfNeeded } from './asset-prefetch.js';
import { DEFAULT_ARM_SWING } from './arm-swing.js';
import { parseGLB, readAccessor, AvatarRig } from './vrm.js';
import { waterLevelAt } from './wading.js';
import { AVATAR } from './avatar-shader.js';
import { tuckUnderwear } from './avatar-fit.js';
import {
  buffer,
  uniformBuffer,
  uniformEntry,
  storageEntry,
  textureEntry,
  samplerEntry,
  bg,
  buf,
  imageTexture,
  moduleChecked
} from '../native/gpu.js';
import { HDR_FORMAT } from './hdr-format.js';
export class NativeAvatar {
  constructor(d, quality) {
    this.d = d;
    this.quality = quality;
    this.draws = [];
  }
  async init(step = () => {}) {
    const d = this.d,
      base = import.meta.env.BASE_URL;
    const get = async p => {
      const r = await fetchEarly(base + p);
      if (!r.ok) throw Error('Missing fixed avatar ' + p);
      return r;
    };
    // The download started with the page (asset-prefetch.js); show how far it is.
    const url = base + AVATAR_FILE;
    const shown = setInterval(() => {
      const p = downloadProgress.get(url);
      if (p?.total) step(`downloading ${Math.min(100, Math.floor((p.got / p.total) * 100))}%`);
    }, 120);
    let raw;
    try {
      step('downloading');
      raw = await gunzipIfNeeded(await (await get(AVATAR_FILE)).arrayBuffer());
    } finally {
      clearInterval(shown);
    }
    step('reading the model');
    const g = parseGLB(raw),
      j = g.json;
    this.g = g;
    step('loading animations');
    const clips = await get('animations/human-basic.json').then(r => r.json());
    step('building the rig');
    this.rig = new AvatarRig(g, { ...clips, armSwing: DEFAULT_ARM_SWING, torsoStability: true });
    this.profile = 'human-basic';
    const V = GPUShaderStage.VERTEX,
      F = GPUShaderStage.FRAGMENT;
    const skinL = d.createBindGroupLayout({ entries: [uniformEntry(0, V | F), storageEntry(1, V, true)] });
    const matL = d.createBindGroupLayout({
      entries: [uniformEntry(0, F), textureEntry(1, F, 'float'), samplerEntry(2, F)]
    });
    this.frame = uniformBuffer(d, 'Avatar frame', 160);
    this.skins = this.rig.palettes.map(a => {
      const b = buffer(d, 'Avatar joint matrices', a, GPUBufferUsage.STORAGE);
      return {
        b,
        bg: bg(d, skinL, [
          [0, buf(this.frame)],
          [1, buf(b)]
        ])
      };
    });
    step('compiling shaders');
    const m = await moduleChecked(d, AVATAR, 'Native VRM skinning');
    const layout = d.createPipelineLayout({ bindGroupLayouts: [skinL, matL] });
    const vertex = {
      module: m,
      entryPoint: 'vert',
      buffers: [
        {
          arrayStride: 64,
          attributes: [
            { shaderLocation: 0, offset: 0, format: 'float32x3' },
            { shaderLocation: 1, offset: 12, format: 'float32x3' },
            { shaderLocation: 2, offset: 24, format: 'float32x2' },
            { shaderLocation: 3, offset: 32, format: 'uint32x4' },
            { shaderLocation: 4, offset: 48, format: 'float32x4' }
          ]
        }
      ]
    };
    const pipe = (blend, entryPoint = 'frag') =>
      d.createRenderPipelineAsync({
        label: 'VRM ' + (blend ? 'blend' : 'opaque'),
        layout,
        vertex,
        fragment: {
          module: m,
          entryPoint,
          targets: [
            {
              format: HDR_FORMAT,
              ...(blend
                ? {
                    blend: {
                      color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha' },
                      alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' }
                    }
                  }
                : {})
            }
          ]
        },
        primitive: { topology: 'triangle-list', cullMode: 'none' },
        depthStencil: { format: 'depth32float', depthWriteEnabled: !blend, depthCompare: 'greater-equal' }
      });
    [this.opaque, this.blend, this.blendBelow, this.blendAbove] = await Promise.all([
      pipe(false),
      pipe(true),
      pipe(true, 'fragBelow'),
      pipe(true, 'fragAbove')
    ]);
    const sampler = d.createSampler({
      magFilter: 'linear',
      minFilter: 'linear',
      mipmapFilter: 'linear',
      addressModeU: 'repeat',
      addressModeV: 'repeat'
    });
    const images = new Map();
    let texturesDone = 0;
    const textureTotal = new Set(
      j.materials.map(mt => mt.pbrMetallicRoughness?.baseColorTexture?.index).filter(i => i != null)
    ).size;
    step(`textures 0/${textureTotal}`);
    const load = async idx => {
      if (!images.has(idx))
        images.set(
          idx,
          (async () => {
            const img = j.images[j.textures[idx].source],
              v = j.bufferViews[img.bufferView];
            let bitmap = await createImageBitmap(
              new Blob([g.bin.subarray(v.byteOffset || 0, (v.byteOffset || 0) + v.byteLength)], {
                type: img.mimeType
              }),
              { premultiplyAlpha: 'none', colorSpaceConversion: 'none' }
            );
            if (this.quality === 'low' && Math.max(bitmap.width, bitmap.height) > 1024) {
              const k = 1024 / Math.max(bitmap.width, bitmap.height);
              const c = new OffscreenCanvas(Math.round(bitmap.width * k), Math.round(bitmap.height * k));
              c.getContext('2d').drawImage(bitmap, 0, 0, c.width, c.height);
              bitmap.close();
              bitmap = await createImageBitmap(c, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
            }
            const t = imageTexture(d, bitmap, true);
            bitmap.close();
            step(`textures ${++texturesDone}/${textureTotal}`);
            return t;
          })()
        );
      return images.get(idx);
    };
    const materials = await Promise.all(
      j.materials.map(async mat => {
        const p = mat.pbrMetallicRoughness,
          mode = mat.alphaMode === 'BLEND' ? 2 : mat.alphaMode === 'MASK' ? 1 : 0;
        const tex = await load(p.baseColorTexture.index),
          u = uniformBuffer(d, 'VRM material', 32);
        d.queue.writeBuffer(
          u,
          0,
          new Float32Array([...(p.baseColorFactor || [1, 1, 1, 1]), mode, mat.alphaCutoff ?? 0.5, 0, 0])
        );
        return {
          mode,
          bg: bg(d, matL, [
            [0, buf(u)],
            [1, tex.createView()],
            [2, sampler]
          ])
        };
      })
    );
    for (const node of j.nodes) {
      if (node.mesh === undefined) continue;
      const mesh = j.meshes[node.mesh],
        cache = new Map(),
        groups = new Map();
      for (const p of mesh.primitives) {
        const a = p.attributes,
          key = JSON.stringify(a);
        if (!cache.has(key)) {
          const pos = readAccessor(g, a.POSITION),
            normal = readAccessor(g, a.NORMAL),
            uv = readAccessor(g, a.TEXCOORD_0),
            joint = readAccessor(g, a.JOINTS_0),
            weight = readAccessor(g, a.WEIGHTS_0);
          if (mesh.name === 'Body.baked') tuckUnderwear(pos, normal);
          const packed = new ArrayBuffer((pos.length / 3) * 64),
            f = new Float32Array(packed),
            u = new Uint32Array(packed);
          for (let k = 0; k < pos.length / 3; k++) {
            const o = k * 16;
            f.set(pos.subarray(k * 3, k * 3 + 3), o);
            f.set(normal.subarray(k * 3, k * 3 + 3), o + 3);
            f.set(uv.subarray(k * 2, k * 2 + 2), o + 6);
            u.set(joint.subarray(k * 4, k * 4 + 4), o + 8);
            f.set(weight.subarray(k * 4, k * 4 + 4), o + 12);
          }
          cache.set(key, buffer(d, 'VRM vertices', new Uint8Array(packed), GPUBufferUsage.VERTEX));
        }
        const k = key + '|' + p.material;
        if (!groups.has(k))
          groups.set(k, {
            vertex: cache.get(key),
            material: materials[p.material],
            indices: [],
            skin: this.skins[node.skin]
          });
        groups.get(k).indices.push(readAccessor(g, p.indices));
      }
      for (const group of groups.values()) {
        const count = group.indices.reduce((n, a) => n + a.length, 0),
          ids = new Uint32Array(count);
        let off = 0;
        for (const a of group.indices) {
          ids.set(a, off);
          off += a.length;
        }
        this.draws.push({ ...group, index: buffer(d, 'VRM indices', ids, GPUBufferUsage.INDEX), count });
      }
    }
    this.draws.sort((a, b) => a.material.mode - b.material.mode);
  }
  reset() {
    this.rig?.reset();
  }
  update(dt, speed, ground, controls) {
    this.rig?.update(dt, speed, ground, controls);
  }
  prepare(frame, controls) {
    this.visible = controls.mode === 'walk';
    if (!this.visible) return;
    const a = new Float32Array(40);
    a.set(frame.viewProj);
    a.set(this.rig.model(controls.position, controls.heading), 16);
    a.set(
      [
        frame.sun.x,
        frame.sun.y,
        frame.sun.z,
        waterLevelAt(controls.world, controls.position.x, controls.position.z)
      ],
      32
    );
    a.set([...frame.camera.toArray(), 0], 36);
    this.d.queue.writeBuffer(this.frame, 0, a);
    this.skins.forEach((s, i) => this.d.queue.writeBuffer(s.b, 0, this.rig.palettes[i]));
  }
  draw(p, transparent = false, side = null) {
    if (!this.visible) return;
    p.setPipeline(
      transparent
        ? side === 'below'
          ? this.blendBelow
          : side === 'above'
            ? this.blendAbove
            : this.blend
        : this.opaque
    );
    for (const a of this.draws) {
      if ((a.material.mode === 2) !== transparent) continue;
      p.setBindGroup(0, a.skin.bg);
      p.setBindGroup(1, a.material.bg);
      p.setVertexBuffer(0, a.vertex);
      p.setIndexBuffer(a.index, 'uint32');
      p.drawIndexed(a.count);
    }
  }
}
