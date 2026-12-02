import { LIGHT_WGSL } from './day-night.js';
const FRAME = `struct SwordFrame {
  vp:mat4x4f, model:mat4x4f, sun:vec4f, camera:vec4f,
};
@group(0) @binding(0) var<uniform> f:SwordFrame;
`;
export const SWORD =
  FRAME +
  LIGHT_WGSL +
  `struct Out {
  @builtin(position) pos:vec4f, @location(0) wp:vec3f, @location(1) n:vec3f, @location(2) color:vec3f, @location(3) metal:f32,
};
@vertex fn vert(@location(0) p:vec3f,@location(1) n:vec3f,@location(2) c:vec4f)->Out{
  var o:Out;
  let wp=f.model*vec4f(p,1.0);
  o.pos=f.vp*wp;
  o.wp=wp.xyz;
  o.n=normalize((f.model*vec4f(n,0.0)).xyz);
  o.color=c.rgb;
  o.metal=c.a;
  return o;
}
@fragment fn frag(v:Out,@builtin(front_facing) front:bool)->@location(0) vec4f{
  let n=normalize(v.n)*select(-1.0,1.0,front);
  let l=normalize(f.sun.xyz);
  let view=normalize(f.camera.xyz-v.wp);
  let h=normalize(l+view+vec3f(0.0,.001,0.0));
  let d=max(daylight(l.y),goldenHour(l.y)*.8);
  let fr=pow(1.0-max(dot(n,view),0.0),3.0);
  let sky=mix(vec3f(.12,.19,.32),vec3f(.53,.73,1.0),clamp(reflect(-view,n).y*.5+.5,0.0,1.0));
  let diffuse=v.color*(.46+.68*max(dot(n,l),0.0))*lightTint(l.y);
  let reflected=sky*mix(vec3f(.72),v.color*1.5,.45)*(0.25+0.68*fr)*v.metal*(.2+.8*d);
  let spec=sunTint(l.y)*pow(max(dot(n,h),0.0),mix(18.0,68.0,v.metal))*d*(.18+1.5*v.metal);
  return vec4f(diffuse+reflected+spec,1.0);
}
`;
export const SWORD_FX =
  FRAME +
  `struct Out{
  @builtin(position) pos:vec4f, @location(0) wp:vec3f, @location(1) uv:vec2f, @location(2) energy:f32, @location(3) color:vec3f, @location(4) @interpolate(flat) kind:f32,
};
@vertex fn vert(@location(0) p:vec3f,@location(1) uv:vec2f,@location(2) e:f32,@location(3) c:vec4f)->Out{
  var o:Out;
  o.wp=p;
  o.pos=f.vp*vec4f(p,1.0);
  o.uv=uv;
  o.energy=e;
  o.color=c.rgb;
  o.kind=c.a;
  return o;
}
fn emission(v:Out)->vec4f{
  var intensity=0.0;
  var c=v.color;
  if(v.kind<.5){
    // The outer blade edge is white-hot; the inner ribbon is transparent amber.
    let x=clamp(v.uv.x,0.0,1.0);
    let tip=exp(-pow((x-.90)*16.0,2.0));
    let glow=smoothstep(0.02,.57,x)*(1.0-smoothstep(.91,1.0,x));
    intensity=(glow*.62+tip*2.0)*pow(max(v.energy,0.0),1.45);
    c=mix(c,vec3f(1.0,.88,.58),clamp(tip,0.0,1.0));
  }
  else if(v.kind<1.5){
    let q=v.uv*2.0-1.0;
    let r2=dot(q,q);
    intensity=(exp(-r2*9.0)+.28*exp(-r2*2.8))*(1.0-smoothstep(.58,1.0,r2))*v.energy;
  }
  else{
    let q=v.uv*2.0-1.0;
    let r=length(q);
    let ring=exp(-pow((r-.72)*16.0,2.0));
    let rays=pow(abs(sin(atan2(q.y,q.x)*5.0)),12.0)*exp(-pow((r-.55)*4.5,2.0));
    intensity=(ring*1.25+rays*.9+exp(-r*r*15.0)*1.2)*(1.0-smoothstep(.84,1.0,r))*v.energy;
    c=mix(c,vec3f(1.0,.90,.68),ring*.40);
  }
  return vec4f(c*intensity,0.0);
}
@fragment fn fragBelow(v:Out)->@location(0) vec4f{
  if(v.wp.y>f.sun.w){
    discard;
  }
  return emission(v);
}
@fragment fn fragAbove(v:Out)->@location(0) vec4f{
  if(v.wp.y<=f.sun.w){
    discard;
  }
  return emission(v);
}
`;
