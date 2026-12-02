import { LIGHT_WGSL } from './day-night.js';
const FRAME = `struct EnemyFrame {
  vp:mat4x4f,sun:vec4f,camera:vec4f,right:vec4f,up:vec4f,
};
@group(0) @binding(0) var<uniform> f:EnemyFrame;
`;
export const ENEMY =
  FRAME +
  LIGHT_WGSL +
  `struct Out{
  @builtin(position) pos:vec4f,@location(0) wp:vec3f,@location(1) n:vec3f,@location(2) color:vec4f,@location(3) @interpolate(flat) fx:vec4f,@location(4) @interpolate(flat) near:f32,
};
fn yawRotate(p:vec3f,a:f32)->vec3f{
  let c=cos(a);
  let s=sin(a);
  return vec3f(c*p.x+s*p.z,p.y,c*p.z-s*p.x);
}
@vertex fn vert(@location(0) p:vec3f,@location(1) n:vec3f,@location(2) color:vec4f,@location(3) loc:vec4f,@location(4) anim:vec4f,@location(5) status:vec4f,@location(6) reaction:vec4f)->Out{
  let sy=max(anim.y,.08);
  let sx=inverseSqrt(max(sy,.35));
  let deathScale=max(status.z,.01);
  let scale=vec3f(sx,sy,sx)*anim.x*deathScale;
  var wp=yawRotate(p*scale,loc.w);
  let lean=reaction.xy*.35;
  wp.x+=lean.x*wp.y;
  wp.z+=lean.y*wp.y;
  var nn=yawRotate(n/scale,loc.w);
  nn.y-=dot(lean,nn.xz);
  var o:Out;
  o.wp=loc.xyz+vec3f(0.0,anim.z,0.0)+wp;
  o.pos=f.vp*vec4f(o.wp,1.0);
  o.n=normalize(nn);
  o.color=color;
  o.fx=vec4f(anim.w,status.y,status.w,reaction.w);
  // Whole-body fade when the camera is at or inside a body (large enemies next to the camera).
  let bodyR=1.55*anim.x;
  let centre=loc.xyz+vec3f(0.0,bodyR*.6,0.0);
  o.near=1.0-smoothstep(bodyR+.4,bodyR+2.4,distance(f.camera.xyz,centre));
  return o;
}
@fragment fn frag(v:Out,@builtin(front_facing) front:bool)->@location(0) vec4f{
  // Screen-door fade when the camera gets close to a body, so a large enemy never fills the view.
  let camDist=length(f.camera.xyz-v.wp);
  let cell=fract(dot(floor(v.pos.xy),vec2f(.5,.25)));
  let see=min(smoothstep(.9,2.6,camDist),1.0-v.near*.82);
  if(see<1.0&&cell+.125>see){
    discard;
  }
  let n=normalize(v.n)*select(-1.0,1.0,front);
  let sunDir=normalize(f.sun.xyz);
  let day=daylight(sunDir.y);
  let moon=1.0-day;
  let view=normalize(f.camera.xyz-v.wp);
  let light=.55+.52*max(dot(n,sunDir),0.0)*day+.18*max(dot(n,-sunDir),0.0)*moon+.16*max(n.y,0.0);
  let rim=pow(1.0-max(dot(n,view),0.0),2.5);
  let h=normalize(mix(-sunDir,sunDir,day)+view+vec3f(.001,0.0,0.0));
  let spec=pow(max(dot(n,h),0.0),26.0)*.30;
  let gel=v.color.a;
  let tier=u32(v.fx.w+.5);
  // Tier body colours: slime green, ember orange, violet, crimson king.
  let tierBody=array<vec3f,4>(v.color.rgb,vec3f(.92,.30,.045),vec3f(.34,.11,.80),vec3f(.62,.025,.075))[min(tier,3u)];
  let albedo=mix(v.color.rgb,tierBody,gel);
  var rgb=albedo*lightTint(sunDir.y)*light+vec3f(.075,.30,.18)*gel*(rim*.28+spec)*mix(.5,1.0,day);
  rgb=mix(rgb,vec3f(.92,.55,.12),v.fx.y*.25*gel);
  if(tier>0u){
    let ember=array<vec3f,3>(vec3f(1.6,.55,.08),vec3f(.75,.35,1.6),vec3f(1.8,.85,.18))[tier-1u];
    rgb+=ember*gel*(rim*.55+spec*.6)*(.6+.4*(1.0-day));
  }
  rgb=mix(rgb,vec3f(2.1,1.4,.58),v.fx.x*.64);
  let fog=clamp(1.0-exp(-length(f.camera.xyz-v.wp)*f.sun.w),0.0,.9);
  return vec4f(mix(rgb,fogTint(sunDir.y),fog),1.0);
}
`;
export const ENEMY_BAR =
  FRAME +
  `struct Out{
  @builtin(position) pos:vec4f,@location(0) uv:vec2f,@location(1) @interpolate(flat) hp:f32,
};
@vertex fn vert(@builtin(vertex_index) i:u32,@location(3) loc:vec4f,@location(4) anim:vec4f,@location(5) status:vec4f)->Out{
  let q=array<vec2f,6>(vec2f(0.0,0.0),vec2f(1.0,0.0),vec2f(0.0,1.0),vec2f(0.0,1.0),vec2f(1.0,0.0),vec2f(1.0,1.0))[i];
  var o:Out;
  o.uv=q;
  o.hp=status.x;
  o.pos=vec4f(2.0,2.0,0.0,1.0);
  if(status.x<=0.0||status.w<.5){
    return o;
  }
  let center=loc.xyz+vec3f(0.0,anim.z+2.59*anim.x*anim.y+.24,0.0);
  let size=pow(max(anim.x/.52,1.0),.6);
  let wp=center+f.right.xyz*(q.x-.5)*.86*size+f.up.xyz*(q.y-.5)*.105*min(size,1.6);
  o.pos=f.vp*vec4f(wp,1.0);
  return o;
}
@fragment fn frag(v:Out)->@location(0) vec4f{
  let border=v.uv.x<.025||v.uv.x>.975||v.uv.y<.18||v.uv.y>.82;
  let fill=v.uv.x<.025+.95*v.hp;
  let col=select(vec3f(.09,.045,.039),mix(vec3f(.68,.055,.035),vec3f(1.0,.32,.15),smoothstep(.2,.8,v.uv.y)),fill);
  return vec4f(select(col,vec3f(.025,.035,.038),border),1.0);
}
`;
