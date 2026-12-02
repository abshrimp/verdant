import { LIGHT_WGSL } from './day-night.js';
export const AVATAR =
  LIGHT_WGSL +
  `struct Frame {
  vp:mat4x4f, model:mat4x4f, sun:vec4f, camera:vec4f,
};
struct Material{
  color:vec4f,params:vec4f,
};
@group(0) @binding(0) var<uniform> frame:Frame;
@group(0) @binding(1) var<storage,read> joints:array<mat4x4f>;
@group(1) @binding(0) var<uniform> mat:Material;
@group(1) @binding(1) var tex:texture_2d<f32>;
@group(1) @binding(2) var samp:sampler;
struct Out{
  @builtin(position) pos:vec4f,@location(0) uv:vec2f,@location(1) normal:vec3f,@location(2) world:vec3f,
};
@vertex fn vert(@location(0) p:vec3f,@location(1) n:vec3f,@location(2) uv:vec2f,@location(3) j:vec4u,@location(4) weights:vec4f)->Out {
  let w=weights/max(dot(weights,vec4f(1.)),.00001);
  let skin=joints[j.x]*w.x+joints[j.y]*w.y+joints[j.z]*w.z+joints[j.w]*w.w;
  let m=frame.model*skin;
  let wp=m*vec4f(p,1.);
  var o:Out;
  o.pos=frame.vp*wp;
  o.world=wp.xyz;
  o.normal=normalize((m*vec4f(n,0.)).xyz);
  o.uv=uv;
  return o;
}
fn shaded(v:Out,front:bool)->vec4f {
  let base=textureSample(tex,samp,v.uv)*mat.color;
  if(mat.params.x==1.&&base.a<mat.params.y){
    discard;
  }
  if(mat.params.x==2.&&base.a<.01){
    discard;
  }
  let n=select(-normalize(v.normal),normalize(v.normal),front);
  let ndl=dot(n,frame.sun.xyz);
  let lit=smoothstep(-.10,.22,ndl);
  let shade=mix(shadowTint(frame.sun.y)*.72,vec3f(1.13),lit);
  let viewDir=normalize(frame.camera.xyz-v.world);
  let rim=pow(1.0-clamp(dot(n,viewDir),0.0,1.0),4.0)*smoothstep(-.2,.6,dot(n,frame.sun.xyz)+.35);
  let col=base.rgb*shade+base.rgb*vec3f(.11,.13,.16)*max(n.y,0.)+mix(vec3f(.30,.36,.48),sunTint(frame.sun.y)*.55,daylight(frame.sun.y))*rim*.75*(.35+.65*base.rgb);
  return vec4f(col*lightTint(frame.sun.y),select(1.,base.a,mat.params.x==2.));
}
@fragment fn frag(v:Out,@builtin(front_facing) front:bool)->@location(0) vec4f{
  return shaded(v,front);
}
@fragment fn fragBelow(v:Out,@builtin(front_facing) front:bool)->@location(0) vec4f{
  let c=shaded(v,front);
  if(v.world.y>frame.sun.w){
    discard;
  }
  return c;
}
@fragment fn fragAbove(v:Out,@builtin(front_facing) front:bool)->@location(0) vec4f{
  let c=shaded(v,front);
  if(v.world.y<=frame.sun.w){
    discard;
  }
  return c;
}
`;
