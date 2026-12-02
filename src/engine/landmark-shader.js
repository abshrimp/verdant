import { LIGHT_WGSL } from './day-night.js';
import { FRAME } from './environment-shaders.js';
export const LANDMARK =
  FRAME +
  LIGHT_WGSL +
  `@group(0) @binding(1) var rockTex:texture_2d<f32>;
@group(0) @binding(2) var stoneSampler:sampler;
@group(0) @binding(3) var stoneAlbedo:texture_2d<f32>;
@group(0) @binding(4) var stoneNormalAO:texture_2d<f32>;
struct Out {
  @builtin(position) pos:vec4f, @location(0) wp:vec3f, @location(1) n:vec3f, @location(2) uv:vec2f, @location(3) style:vec2f,
};
@vertex fn vert(@location(0) p:vec3f,@location(1) n:vec3f,@location(2) uv:vec2f,@location(3) style:vec2f)->Out {
  var o:Out;
  o.pos=f.vp*vec4f(p,1.0);
  o.wp=p;
  o.n=n;
  o.uv=uv;
  o.style=style;
  return o;
}
fn hash3(p:vec3f)->f32 {
  return fract(sin(dot(p,vec3f(127.1,311.7,74.7)))*43758.5453);
}
fn noise3(p:vec3f)->f32 {
  let i=floor(p);
  let u=fract(p);
  let q=u*u*(3.0-2.0*u);
  let a=mix(mix(hash3(i),hash3(i+vec3f(1,0,0)),q.x),mix(hash3(i+vec3f(0,1,0)),hash3(i+vec3f(1,1,0)),q.x),q.y);
  let b=mix(mix(hash3(i+vec3f(0,0,1)),hash3(i+vec3f(1,0,1)),q.x),mix(hash3(i+vec3f(0,1,1)),hash3(i+vec3f(1,1,1)),q.x),q.y);
  return mix(a,b,q.z);
}
@fragment fn frag(v:Out)->@location(0) vec4f {
  let n=normalize(v.n);
  let wp=v.wp;
  let dist=distance(wp,f.camera.xyz);
  // Compute derivatives in uniform control flow, then use explicit-gradient
  // sampling so the rock and carved stone materials can take separate paths.
  let du=dpdx(v.uv);
  let dv=dpdy(v.uv);
  let px=dpdx(wp);
  let py=dpdy(wp);
  var base:vec3f;
  var normal=n;
  var cavity=1.0;
  var roughness=.91;
  if(v.style.y>.5){
    // The scanned boulder albedo is very dark; lift it toward a painted mid-grey.
    base=textureSampleGrad(rockTex,stoneSampler,v.uv,du,dv).rgb*2.1+vec3f(.010,.012,.014);
  }
  else{
    base=textureSampleGrad(stoneAlbedo,stoneSampler,v.uv,du,dv).rgb;
    let packed=textureSampleGrad(stoneNormalAO,stoneSampler,v.uv,du,dv).rgb;
    // UV gradients give the tangent frame for each bevel, column and voussoir.
    let det=du.x*dv.y-du.y*dv.x;
    let tangentRaw=(px*dv.y-py*du.y)*select(-1.0,1.0,det>=0.0);
    let t0=tangentRaw-n*dot(n,tangentRaw);
    if(length(t0)>1e-6){
      let t=normalize(t0);
      let b=cross(n,t)*select(-1.0,1.0,det>=0.0);
      let xy=(packed.rg*2.0-1.0)*.88*(1.0-smoothstep(50.0,130.0,dist));
      let nz=sqrt(max(1.0-dot(xy,xy),.001));
      normal=normalize(t*xy.x+b*xy.y+n*nz);
    }
    cavity=packed.b;
    roughness=.84+.11*(1.0-cavity);
    // Coherent weathering, independent of UV repeat. Moss preferentially
    // collects on upward-facing stone and in damp lower areas.
    let damp=noise3(wp*.86);
    let moss=smoothstep(.58,.88,damp+max(n.y,0.0)*.13)*(.45+.55*(1.0-cavity));
    let mossColor=vec3f(.105,.15,.065)*(.75+.45*packed.b);
    base=mix(base,mossColor,moss*.70);
  }
  base*=v.style.x;
  let sun=normalize(f.sun.xyz);
  let view=normalize(f.camera.xyz-wp);
  let halfVector=normalize(sun+view);
  let sky=mix(vec3f(.50,.58,.72),vec3f(.54,.46,.66),goldenHour(f.sun.y))*(.58+.42*max(normal.y,0.0));
  let diffuse=max(dot(normal,sun),0.0);
  let spec=pow(max(dot(normal,halfVector),0.0),mix(38.0,10.0,roughness))*.045*(1.0-roughness*.65)*diffuse;
  let light=sky*cavity+vec3f(1.0,.91,.79)*diffuse*1.42*mix(.80,1.0,cavity);
  let fog=clamp(1.0-exp(-dist*f.sun.w),0.0,.97);
  return vec4f(mix((base*light+vec3f(spec))*lightTint(f.sun.y),fogTint(f.sun.y),fog),1.0);
}
`;
