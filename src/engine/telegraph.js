// Ground warnings for telegraphed enemy attacks. Each warning is a small grid
// draped on the terrain (CPU heights, rebuilt only while warnings exist). The
// fragment shader cuts the exact shape used by the damage test in
// enemy-combat.js: circle, cone or ring, filled from the inside as the attack
// charges. Vertices are pulled 1.1 m toward the camera so meadow grass does not
// hide the marker; it draws with depth test but no depth write.
import { uniformBuffer, uniformEntry, bg, buf, moduleChecked } from '../native/gpu.js';
import { HDR_FORMAT } from './hdr-format.js';

export const TELEGRAPH_WGSL = `struct TFrame{
  vp:mat4x4f,camera:vec4f,
};
@group(0) @binding(0) var<uniform> f:TFrame;
struct Out{
  @builtin(position) pos:vec4f,@location(0) local:vec2f,@location(1) @interpolate(flat) a:vec4f,@location(2) @interpolate(flat) b:vec4f,
};
@vertex fn vert(@location(0) p:vec3f,@location(1) local:vec2f,@location(2) a:vec4f,@location(3) b:vec4f)->Out{
  let toCam=f.camera.xyz-p;
  let lift=min(1.1,length(toCam)*.25);
  var o:Out;
  o.pos=f.vp*vec4f(p+normalize(toCam)*lift,1.0);
  o.local=local;
  o.a=a;
  o.b=b;
  return o;
}
// a: type (0 circle, 1 cone, 2 ring, 3 rectangle lane), inner, radius (lane length), progress. For a lane, b.y is the half width. b: yaw, half angle, flash, tier.
@fragment fn frag(v:Out)->@location(0) vec4f{
  let r=length(v.local);
  let px=max(fwidth(r),.02);
  let kind=v.a.x;
  let inner=v.a.y;
  let radius=v.a.z;
  let progress=v.a.w;
  var edge=radius-r;
  if(kind>1.5&&kind<2.5){
    edge=min(edge,r-inner);
  }
  // Rectangle lane: distance along the charge direction drives the fill.
  let along=v.local.x*sin(v.b.x)+v.local.y*cos(v.b.x);
  let side=v.local.x*cos(v.b.x)-v.local.y*sin(v.b.x);
  var dist=r;
  var start=inner;
  if(kind>2.5){
    edge=min(min(along,radius-along),v.b.y-abs(side));
    dist=along;
    start=0.0;
  }
  if(kind>.5&&kind<1.5){
    let ang=atan2(v.local.x,v.local.y);
    let d=abs(atan2(sin(ang-v.b.x),cos(ang-v.b.x)));
    edge=min(edge,(v.b.y-d)*max(r,.5));
  }
  if(edge<0.0){
    discard;
  }
  let outline=1.0-smoothstep(.05,.05+px*2.0+.10,edge);
  let front=mix(start,radius,progress);
  let filled=1.0-smoothstep(front-px,front+px,dist);
  let sweep=smoothstep(front-.55,front,dist)*filled;
  let flash=v.b.z;
  let alpha=clamp(.09+filled*.15+sweep*.30+outline*.78+flash*2.2,0.0,.9);
  let tierWarm=mix(vec3f(.95,.16,.04),vec3f(.85,.03,.10),clamp(v.b.w/3.0,0.0,1.0));
  let col=mix(tierWarm,vec3f(1.7,.62,.22),outline*.7+sweep*.35+flash);
  return vec4f(col*alpha,alpha);
}
`;

const STRIDE = 13; // pos3 local2 a4 b4
const TYPES = { slam: 0, leap: 0, cone: 1, ring: 2, line: 3 };

export class TelegraphRenderer {
  constructor(d, world) {
    this.d = d;
    this.world = world;
    this.count = 0;
    this.capacity = 0;
    this.data = new Float32Array(32);
  }
  async init() {
    const d = this.d;
    this.uniform = uniformBuffer(d, 'Telegraph frame', 80);
    const l = d.createBindGroupLayout({
      entries: [uniformEntry(0, GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT)]
    });
    this.bind = bg(d, l, [[0, buf(this.uniform)]]);
    const m = await moduleChecked(d, TELEGRAPH_WGSL, 'Attack telegraph');
    this.pipe = await d.createRenderPipelineAsync({
      label: 'Attack telegraph',
      layout: d.createPipelineLayout({ bindGroupLayouts: [l] }),
      vertex: {
        module: m,
        entryPoint: 'vert',
        buffers: [
          {
            arrayStride: STRIDE * 4,
            attributes: [
              { shaderLocation: 0, offset: 0, format: 'float32x3' },
              { shaderLocation: 1, offset: 12, format: 'float32x2' },
              { shaderLocation: 2, offset: 20, format: 'float32x4' },
              { shaderLocation: 3, offset: 36, format: 'float32x4' }
            ]
          }
        ]
      },
      fragment: {
        module: m,
        entryPoint: 'frag',
        targets: [
          {
            format: HDR_FORMAT,
            blend: {
              color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' },
              alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' }
            }
          }
        ]
      },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth32float', depthWriteEnabled: false, depthCompare: 'greater' }
    });
  }
  // Build draped grids. Grid density follows size: about 0.45 m cells, capped.
  build(marks) {
    const verts = [];
    for (const m of marks) {
      const R = m.radius + 0.2,
        n = Math.min(48, Math.max(12, Math.ceil((R * 2) / 0.45))),
        cell = (R * 2) / n;
      const a = [TYPES[m.type] ?? 0, m.inner ?? 0, m.radius, m.progress ?? 0],
        b = [m.yaw ?? 0, m.half ?? Math.PI, Math.max(0, m.flash ?? 0) / 0.22, m.tier ?? 1];
      const h = [];
      for (let j = 0; j <= n; j++)
        for (let i = 0; i <= n; i++) {
          const x = m.x - R + i * cell,
            z = m.z - R + j * cell;
          h.push(this.world.heightAt(x, z));
        }
      const v = (i, j) => {
        const lx = -R + i * cell,
          lz = -R + j * cell;
        verts.push(m.x + lx, h[j * (n + 1) + i] + 0.07, m.z + lz, lx, lz, ...a, ...b);
      };
      for (let j = 0; j < n; j++)
        for (let i = 0; i < n; i++) {
          const cx = -R + (i + 0.5) * cell,
            cz = -R + (j + 0.5) * cell;
          if (Math.hypot(cx, cz) > R + cell) continue;
          v(i, j);
          v(i + 1, j);
          v(i, j + 1);
          v(i, j + 1);
          v(i + 1, j);
          v(i + 1, j + 1);
        }
    }
    return new Float32Array(verts);
  }
  prepare(frame, marks) {
    this.count = 0;
    if (!marks.length) return;
    const data = this.build(marks);
    this.count = data.length / STRIDE;
    if (!this.count) return;
    if (data.byteLength > this.capacity) {
      this.vertex?.destroy();
      this.capacity = Math.max(data.byteLength, 256 * 1024);
      this.vertex = this.d.createBuffer({
        label: 'Telegraph grid',
        size: this.capacity,
        usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST
      });
    }
    this.d.queue.writeBuffer(this.vertex, 0, data);
    this.data.set(frame.viewProj);
    this.data.set([frame.camera.x, frame.camera.y, frame.camera.z, 0], 16);
    this.d.queue.writeBuffer(this.uniform, 0, this.data, 0, 20);
  }
  draw(p) {
    if (!this.count) return;
    p.setPipeline(this.pipe);
    p.setBindGroup(0, this.bind);
    p.setVertexBuffer(0, this.vertex);
    p.draw(this.count);
  }
}
