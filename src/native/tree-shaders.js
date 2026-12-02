import { LIGHT_WGSL } from '../engine/day-night.js';
import { featureWGSL } from './features-shader.js';
import { worldWGSL } from './world-shader.js';
export const NEAR_CAP = 2048,
  MID_CAP = 8192,
  FAR_CAP = 65536;
export const TYPE_COUNT = 6,
  SLOT_COUNT = TYPE_COUNT * 3,
  DRAW_COUNT = TYPE_COUNT * 5;
export const BASES = Array.from(
  { length: SLOT_COUNT },
  (_, i) => Math.floor(i / 3) * (NEAR_CAP + MID_CAP + FAR_CAP) + [0, NEAR_CAP, NEAR_CAP + MID_CAP][i % 3]
);
export const CAPS = Array.from({ length: SLOT_COUNT }, (_, i) => [NEAR_CAP, MID_CAP, FAR_CAP][i % 3]);
export const VISIBLE_COUNT = TYPE_COUNT * (NEAR_CAP + MID_CAP + FAR_CAP);
export const DRAW_SLOTS = Array.from(
  { length: DRAW_COUNT },
  (_, i) => Math.floor(i / 5) * 3 + Math.floor((i % 5) / 2)
);
export const FRAME = `struct Frame {
  vp:mat4x4f, cameraTime:vec4f, worldInfo:vec4f, lake:vec4f, sun:vec4f, planes:array<vec4f,6>, distances:vec4f,
};
`;
const placements = `@group(0) @binding(0) var<uniform> frame:Frame;
@group(0) @binding(4) var terrainHeight:texture_2d<f32>;
@group(0) @binding(5) var terrainDensity:texture_2d<f32>;
${worldWGSL('frame.worldInfo', 'frame.lake')}${featureWGSL(6, 7)}fn hash22(p:vec2f)->vec2f {
  var p3=fract(vec3f(p.x,p.y,p.x)*vec3f(0.1031,0.1030,0.0973));
  p3+=dot(p3,p3.yzx+33.33);
  return fract((p3.xx+p3.yz)*p3.zy);
}
fn inFrustum(c:vec3f,r:f32)->bool {
  for(var i=0u;i<6u;i++){
    if(dot(frame.planes[i].xyz,c)+frame.planes[i].w < -r){
      return false;
    }
  }
  return true;
}
fn ease(a:f32,b:f32,x:f32)->f32{
  let t=clamp((x-a)/(b-a),0.,1.);
  return t*t*(3.-2.*t);
}
`;
export const TREE_CULL =
  FRAME +
  placements +
  `@group(0) @binding(1) var<storage,read> tiles:array<vec4f>;
@group(0) @binding(2) var<storage,read_write> visible:array<vec4f>;
@group(0) @binding(3) var<storage,read_write> counts:array<atomic<u32>>;
const bases=array<u32,${SLOT_COUNT}>(${BASES.map(x => x + 'u').join(',')});
const caps=array<u32,${SLOT_COUNT}>(${CAPS.map(x => x + 'u').join(',')});
@compute @workgroup_size(128) fn cull(@builtin(global_invocation_id) id:vec3u){
  let tile=id.x/1024u;
  if(tile>=u32(frame.worldInfo.z)){
    return;
  }
  let t=tiles[tile];
  let k=id.x%1024u;
  let cell=t.xy+vec2f(f32(k%32u),f32(k/32u))*t.z;
  let r1=hash22(cell);
  let r2=hash22(cell+vec2f(37.17,113.91));
  let xz=(cell+r1*0.8+0.1)*4.;
  let dens=forestAt(xz)*(1.0-featureAt(xz).g);
  if(r2.x>=dens*0.999){
    return;
  }
  let y=heightAt(xz);
  if(!land(xz,y)){
    return;
  }
  // Do not root trees in the mineral strip, even where the forest density is nonzero.
  let bankDepth=bankDepthAt(xz,y);
  if(bankDepth>-48.0){
    let sand=bankSandWeight(xz,bankDepth,bankSlope(xz),bankIsLake(xz));
    if(r2.x>=dens*bankTreeKeep(sand)*0.999){
      return;
    }
  }
  let h=mix(9.,21.,r2.y*r2.y)*mix(.75,1.,dens);
  let rnd=fract(r1.x*13.17+r2.y*7.31);
  let base=vec3f(xz.x,y,xz.y);
  let dist=distance(frame.cameraTime.xyz,base);
  if(dist>frame.distances.z||!inFrustum(base+vec3f(0,h*.5,0),h*1.0)){
    return;
  }
  // Use the Landscape renderer's density hierarchy, but choose one of six original models.
  let threshold=frame.distances.w*exp2(t.w);
  let stride2=t.z*2.;
  let lattice=all(vec2f(cell)-floor(cell/stride2)*stride2==vec2f(0));
  let fade=max(select(0.,1.,lattice),ease(threshold,threshold*.7,dist));
  let H=h*fade*ease(frame.distances.z,frame.distances.z*.85,dist);
  if(H<.5){
    return;
  }
  let v=hash22(cell+vec2f(83.13,17.91)).x;
  let species=select(4u+min(1u,u32(v*2.)),min(3u,u32(v*4.)),rnd<=.22);
  let lod=select(select(2u,1u,dist<frame.distances.y),0u,dist<frame.distances.x);
  let slot=species*3u+lod;
  let index=atomicAdd(&counts[slot],1u);
  if(index<caps[slot]){
    visible[bases[slot]+index]=vec4f(base,floor(H*100.)+rnd*.999);
  }
}
`;
export const TREE_FINALIZE = `struct DrawArgs {
  indexCount:u32, instanceCount:u32, firstIndex:u32, baseVertex:i32, firstInstance:u32,
};
@group(0) @binding(0) var<storage,read_write> counts:array<atomic<u32>>;
@group(0) @binding(1) var<storage,read_write> args:array<DrawArgs>;
@group(0) @binding(2) var<storage,read> indexCounts:array<u32>;
const caps=array<u32,${SLOT_COUNT}>(${CAPS.map(x => x + 'u').join(',')});
const slots=array<u32,${DRAW_COUNT}>(${DRAW_SLOTS.map(x => x + 'u').join(',')});
@compute @workgroup_size(32) fn finalize(@builtin(global_invocation_id) id:vec3u){
  if(id.x>=${DRAW_COUNT}u){
    return;
  }
  let s=slots[id.x];
  args[id.x]=DrawArgs(indexCounts[id.x],min(atomicLoad(&counts[s]),caps[s]),0u,0,0u);
}
`;
const commonDraw =
  FRAME +
  LIGHT_WGSL +
  `struct Model {
  info:vec4f, frameSize:vec4f,
};
// offset, height, leaf flag, kind; halfW, halfH, centerY, views
@group(0) @binding(0) var<uniform> frame:Frame;
@group(0) @binding(1) var<storage,read> visible:array<vec4f>;
@group(1) @binding(0) var<uniform> model:Model;
@group(1) @binding(1) var samp:sampler;
fn rot(p:vec3f,a:f32)->vec3f{
  let c=cos(a);
  let s=sin(a);
  return vec3f(c*p.x-s*p.z,p.y,s*p.x+c*p.z);
}
struct Out {
  @invariant @builtin(position) position:vec4f, @location(0) uv:vec2f, @location(1) n:vec3f, @location(2) world:vec3f, @location(3) tint:f32, @location(4) @interpolate(flat) layer:u32,
};
fn light(col:vec3f,n:vec3f,world:vec3f,tint:f32,leaf:f32)->vec3f{
  let normal=normalize(n+vec3f(0.,leaf*.23,0.));
  let sun=normalize(frame.sun.xyz);
  // A below-horizon sun must never illuminate downward-facing leaves.
  let day=daylight(sun.y);
  let sunVisible=smoothstep(0.0,.16,sun.y);
  let moonVisible=smoothstep(0.0,.20,-sun.y);
  let upper=max(normal.y,0.0);
  let moon=normalize(-sun);
  let g=goldenHour(sun.y);
  let dayAmbient=mix(vec3f(.34,.44,.58),vec3f(.40,.34,.56),g)*(.6+.4*normal.y);
  let nightAmbient=vec3f(.38,.50,.74)*(.75+.25*upper);
  let ndl=dot(sun,normal);
  let sunDiffuse=mix(max(0.,ndl),clamp((ndl+.35)/1.35,0.,1.)*.86,leaf);
  let l=mix(nightAmbient,dayAmbient,day)+vec3f(1.,.92,.8)*sunDiffuse*2.2*sunVisible+vec3f(.62,.75,1.)*max(0.,dot(moon,normal))*.60*moonVisible;
  let viewDir=normalize(frame.cameraTime.xyz-world+vec3f(0.0,.0001,0.0));
  let back=pow(max(dot(-viewDir,sun),0.0),3.0)*(.4+.6*max(-dot(normal,sun),0.0))*leaf*(g+.32*day*(1.0-g));
  let color=(col*l*tint+col*leaf*.09)*lightTint(sun.y)+col*sunTint(sun.y)*back*1.35;
  let fog=1.-exp(-distance(world,frame.cameraTime.xyz)*frame.sun.w*3.);
  return mix(color,fogTint(sun.y),clamp(fog,0.,.95));
}
`;
export const TREE_MESH =
  commonDraw +
  `@group(1) @binding(2) var image:texture_2d<f32>;
struct Vert {
  @location(0) pos:vec3f, @location(1) n:vec3f, @location(2) uv:vec2f,
};
@vertex fn meshVertex(v:Vert,@builtin(instance_index) instance:u32)->Out{
  let r=visible[u32(model.info.x)+instance];
  let h=floor(r.w)*.01;
  let rnd=fract(r.w);
  let a=rnd*43.98;
  let local=v.pos/model.info.y;
  let sway=local.y*local.y*(sin(frame.cameraTime.w*1.1+rnd*6.28+r.x*.013)*.6+sin(frame.cameraTime.w*2.7+r.z*.021)*.25+.35)*.018*h;
  let p=r.xyz+rot(local,a)*h+vec3f(sway,-sway*.15,sway*.6);
  var o:Out;
  o.position=frame.vp*vec4f(p,1.);
  o.uv=v.uv;
  o.n=rot(v.n,a);
  o.world=p;
  o.tint=.8+rnd*.35;
  o.layer=0u;
  return o;
}
@fragment fn meshFragment(o:Out)->@location(0) vec4f{
  let albedo=textureSample(image,samp,o.uv);
  if(model.info.z>.5&&albedo.a<.5){
    discard;
  }
  return vec4f(light(albedo.rgb,o.n,o.world,o.tint,model.info.z),1.);
}
// Leaf depth prepass: only the alpha test, no lighting. The colour output is
// masked off; the pass just lays down the depth of the visible leaf texels.
@fragment fn meshDepth(o:Out)->@location(0) vec4f{
  if(textureSample(image,samp,o.uv).a<.5){
    discard;
  }
  return vec4f(0.);
}
// Leaf shading after the prepass: depth test 'equal' already keeps exactly the
// texels the prepass accepted, so there is no discard and early depth rejection
// stays on (each leaf pixel is lit once).
@fragment fn meshShade(o:Out)->@location(0) vec4f{
  let albedo=textureSample(image,samp,o.uv);
  return vec4f(light(albedo.rgb,o.n,o.world,o.tint,model.info.z),1.);
}
`;
export const TREE_CARD =
  commonDraw +
  `@group(1) @binding(2) var image:texture_2d_array<f32>;
@vertex fn cardVertex(@builtin(vertex_index) vertex:u32,@builtin(instance_index) instance:u32)->Out{
  let r=visible[u32(model.info.x)+instance];
  let h=floor(r.w)*.01;
  let rnd=fract(r.w);
  let a=rnd*43.98;
  let d=normalize(vec3f(frame.cameraTime.x-r.x,0.,frame.cameraTime.z-r.z)+vec3f(.00001,0.,0.));
  let right=vec3f(d.z,0.,-d.x);
  let local=rot(d,-a);
  let angle=atan2(local.x,local.z);
  let views=model.frameSize.w;
  let layer=u32(floor(fract(angle/6.28318530718+1.)*views+.5))%u32(views);
  let xy=array<vec2f,4>(vec2f(-1,-1),vec2f(1,-1),vec2f(-1,1),vec2f(1,1))[vertex];
  let p=r.xyz+(right*xy.x*model.frameSize.x+vec3f(0.,model.frameSize.z+xy.y*model.frameSize.y,0.))*h;
  var o:Out;
  o.position=frame.vp*vec4f(p,1.);
  o.uv=vec2f(xy.x*.5+.5,.5-xy.y*.5);
  o.n=normalize(d+vec3f(xy.x*.35,.35+xy.y*.3,0));
  o.world=p;
  o.tint=.8+rnd*.35;
  o.layer=layer;
  return o;
}
@fragment fn cardFragment(o:Out)->@location(0) vec4f{
  let c=textureSample(image,samp,o.uv,i32(o.layer));
  if(c.a<.43){
    discard;
  }
  return vec4f(light(c.rgb,o.n,o.world,o.tint,.65),1.);
}
`;
export const ATLAS_BAKE = `struct Bake {
  view:vec4f, bounds:vec4f,
};
@group(0) @binding(0) var<uniform> b:Bake;
@group(0) @binding(1) var samp:sampler;
@group(0) @binding(2) var image:texture_2d<f32>;
struct V {
  @location(0) pos:vec3f, @location(1) n:vec3f, @location(2) uv:vec2f,
};
struct O {
  @builtin(position) pos:vec4f,@location(0) uv:vec2f,@location(1) n:vec3f,
};
@vertex fn vert(v:V)->O{
  let p=v.pos/b.bounds.w;
  let d=vec3f(b.view.y,0,b.view.x);
  let right=vec3f(b.view.x,0,-b.view.y);
  var o:O;
  o.pos=vec4f(dot(p,right)/b.bounds.x,(p.y-b.bounds.z)/b.bounds.y,.5-dot(p,d)*.25,1.);
  o.uv=v.uv;
  o.n=v.n;
  return o;
}
@fragment fn frag(o:O)->@location(0) vec4f{
  let c=textureSample(image,samp,o.uv);
  if(b.view.z>.5&&c.a<.5){
    discard;
  }
  return vec4f(c.rgb*mix(.77,1.,clamp(o.n.y*.5+.5,0.,1.)),1.);
}
`;
