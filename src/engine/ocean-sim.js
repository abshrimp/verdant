// Adapted from Noniv/web-ocean, js/wgsl/sim.js (MIT, Maksymilian Dendura).
// Two 64² bands, packed complex IFFT, slope moment mipmaps. See credits/web-ocean-LICENSE.
export const OCEAN_N = 64,
  OCEAN_CASCADES = 2,
  OCEAN_LOGN = 6;
export const OCEAN_PATCHES = Object.freeze([96, 12]);
export const OCEAN_UPDATE_HZ = 30;
const SIM = `const N:u32=${OCEAN_N}u;
const PI:f32=3.14159265358979;
const GRAV:f32=9.81;
const SURF:f32=7.4e-5;
struct Sim {
  L:vec4f, kMin:vec4f, kMax:vec4f, wind:vec4f, swell:vec4f, misc:vec4f, timeP:vec4f,
};
@group(0) @binding(0) var<uniform> S:Sim;
fn waveVec(x:u32,y:u32,L:f32)->vec2f {
  let nx=select(i32(x),i32(x)-i32(N),x>=N/2u);
  let ny=select(i32(y),i32(y)-i32(N),y>=N/2u);
  return vec2f(f32(nx),f32(ny))*(2.0*PI/L);
}
fn omegaOf(k:f32)->f32 {
  return sqrt(GRAV*k+SURF*k*k*k);
}
fn dOmegaOf(k:f32)->f32{
  return (GRAV+3.0*SURF*k*k)/(2.0*omegaOf(k));
}
fn cmul(a:vec2f,b:vec2f)->vec2f{
  return vec2f(a.x*b.x-a.y*b.y,a.x*b.y+a.y*b.x);
}
fn mulI(a:vec2f)->vec2f{
  return vec2f(-a.y,a.x);
}
`;
export const OCEAN_INIT =
  SIM +
  `@group(0) @binding(1) var<storage,read_write> h0:array<vec4f>;
fn pcgHash(s:u32)->u32 {
  let state=s*747796405u+2891336453u;
  let word=((state>>((state>>28u)+4u))^state)*277803737u;
  return (word>>22u)^word;
}
fn rand01(s:u32)->f32{
  return (f32(pcgHash(s)>>8u)+0.5)/16777216.0;
}
fn gauss2(seed:u32)->vec2f{
  let u1=rand01(seed*2u+17u);
  let u2=rand01(seed*2u+18u+pcgHash(seed));
  let r=sqrt(-2.0*log(u1));
  let a=2.0*PI*u2;
  return r*vec2f(cos(a),sin(a));
}
fn wrapAngle(a:f32)->f32{
  return a-2.0*PI*floor((a+PI)/(2.0*PI));
}
fn jonswap(w:f32,wp:f32,alpha:f32,gamma:f32)->f32{
  let sigma=select(0.09,0.07,w<=wp);
  let d=(w-wp)/(sigma*wp);
  let r=exp(-0.5*d*d);
  let q=wp/w;
  let q2=q*q;
  return alpha*GRAV*GRAV/(w*w*w*w*w)*exp(-1.25*q2*q2)*pow(gamma,r);
}
fn donelanBanner(theta:f32,w:f32,wp:f32)->f32{
  let ratio=w/wp;
  var beta:f32;
  if(ratio<0.95){
    beta=2.61*pow(ratio,1.3);
  }
  else if(ratio<1.6){
    beta=2.28*pow(ratio,-1.3);
  }
  else{
    let eps=-0.4+0.8393*exp(-0.567*log(ratio*ratio));
    beta=pow(10.0,eps);
  }
  let sh=1.0/cosh(clamp(beta*theta,-20.0,20.0));
  return beta/(2.0*tanh(beta*PI))*sh*sh;
}
fn cosSpread(theta:f32,s:f32)->f32{
  let q=sqrt(s+0.25)/(2.0*sqrt(PI));
  return q*pow(abs(cos(theta*0.5)),2.0*s);
}
fn spectrum(k:vec2f)->f32{
  let kl=length(k);
  let w=omegaOf(kl);
  let theta=atan2(k.y,k.x);
  let U=S.wind.x;
  let fetchLen=S.wind.z;
  var Sw=0.0;
  if(U>0.1){
    let alpha=0.076*pow(U*U/(fetchLen*GRAV),0.22);
    let wp=22.0*pow(GRAV*GRAV/(U*fetchLen),1.0/3.0);
    Sw=jonswap(w,wp,alpha,S.wind.w)*donelanBanner(wrapAngle(theta-S.wind.y),w,wp);
  }
  if(S.swell.x>0.001){
    let ws=S.swell.z;
    let gs=6.0;
    let hs4=S.swell.x*0.25;
    let alphaS=hs4*hs4*5.0*ws*ws*ws*ws/(GRAV*GRAV)*(1.0-0.287*log(gs));
    Sw+=jonswap(w,ws,alphaS,gs)*cosSpread(wrapAngle(theta-S.swell.y),S.swell.w);
  }
  let sc=S.misc.y;
  Sw*=exp(-kl*kl*sc*sc);
  return Sw*dOmegaOf(kl)/kl*S.timeP.w;
}
fn amplitude(k:vec2f,c:u32)->f32{
  let kl=length(k);
  if(kl<1e-5||kl<S.kMin[c]||kl>=S.kMax[c]){
    return 0.0;
  }
  let dk=2.0*PI/S.L[c];
  return sqrt(max(spectrum(k),0.0))*dk*0.5;
}
@compute @workgroup_size(8,8,1) fn main(@builtin(global_invocation_id) id:vec3u){
  let c=id.z;
  let k=waveVec(id.x,id.y,S.L[c]);
  let mx=(N-id.x)%N;
  let my=(N-id.y)%N;
  let seed=u32(S.misc.w)*7919u+c*1000003u;
  let a=gauss2(seed+(id.y*N+id.x))*amplitude(k,c);
  let b=gauss2(seed+(my*N+mx))*amplitude(-k,c);
  h0[(c*N+id.y)*N+id.x]=vec4f(a,b.x,-b.y);
}
`;
export const OCEAN_EVOLVE =
  SIM +
  `@group(0) @binding(1) var<storage,read> h0:array<vec4f>;
@group(0) @binding(2) var<storage,read_write> specA:array<vec4f>;
@group(0) @binding(3) var<storage,read_write> specB:array<vec4f>;
@compute @workgroup_size(8,8,1) fn main(@builtin(global_invocation_id) id:vec3u){
  let c=id.z;
  let idx=(c*N+id.y)*N+id.x;
  let k=waveVec(id.x,id.y,S.L[c]);
  let kl=length(k);
  if(kl<1e-5){
    specA[idx]=vec4f(0.0);
    specB[idx]=vec4f(0.0);
    return;
  }
  let w0=2.0*PI/S.misc.z;
  let w=floor(omegaOf(kl)/w0)*w0;
  let ph=w*S.timeP.x;
  let e=vec2f(cos(ph),sin(ph));
  let H0=h0[idx];
  let h=cmul(H0.xy,vec2f(e.x,-e.y))+cmul(H0.zw,e);
  let ih=mulI(h);
  let lam=S.misc.x;
  let ik=1.0/kl;
  let Dx=ih*(lam*k.x*ik);
  let Dz=ih*(lam*k.y*ik);
  let jxz=h*(-lam*k.x*k.y*ik);
  let sx=ih*k.x;
  let sz=ih*k.y;
  let jxx=h*(-lam*k.x*k.x*ik);
  let jzz=h*(-lam*k.y*k.y*ik);
  specA[idx]=vec4f(Dx+mulI(Dz),h+mulI(jxz));
  specB[idx]=vec4f(sx+mulI(sz),jxx+mulI(jzz));
}
`;
// Original packed radix-2 inverse FFT: four complex transforms together.
const FFT = `const N:u32=${OCEAN_N}u;
const LOGN:u32=${OCEAN_LOGN}u;
const PI:f32=3.14159265358979;
var<workgroup> wa:array<vec4f,${OCEAN_N}>;
var<workgroup> wb:array<vec4f,${OCEAN_N}>;
fn cmul(a:vec2f,b:vec2f)->vec2f{
  return vec2f(a.x*b.x-a.y*b.y,a.x*b.y+a.y*b.x);
}
fn bitrev(i:u32)->u32{
  return reverseBits(i)>>(32u-LOGN);
}
fn butterflies(t:u32){
  for(var s=0u;s<LOGN;s++){
    let half=1u<<s;
    let pos=t&(half-1u);
    let i0=((t>>s)<<(s+1u))+pos;
    let i1=i0+half;
    let ang=PI*f32(pos)/f32(half);
    let w=vec2f(cos(ang),sin(ang));
    let a0=wa[i0];
    let a1=wa[i1];
    let b0=wb[i0];
    let b1=wb[i1];
    let ta=vec4f(cmul(a1.xy,w),cmul(a1.zw,w));
    let tb=vec4f(cmul(b1.xy,w),cmul(b1.zw,w));
    wa[i0]=a0+ta;
    wa[i1]=a0-ta;
    wb[i0]=b0+tb;
    wb[i1]=b0-tb;
    workgroupBarrier();
  }
}
`;
const INPUT = `@group(0) @binding(0) var<storage,read> inA:array<vec4f>;
@group(0) @binding(1) var<storage,read> inB:array<vec4f>;
`;
export const OCEAN_ROWS =
  FFT +
  INPUT +
  `@group(0) @binding(2) var<storage,read_write> outA:array<vec4f>;
@group(0) @binding(3) var<storage,read_write> outB:array<vec4f>;
@compute @workgroup_size(${OCEAN_N / 2}) fn main(@builtin(workgroup_id) wg:vec3u,@builtin(local_invocation_index) t:u32){
  let base=(wg.z*N+wg.x)*N;
  let e0=t;
  let e1=t+N/2u;
  wa[bitrev(e0)]=inA[base+e0];
  wa[bitrev(e1)]=inA[base+e1];
  wb[bitrev(e0)]=inB[base+e0];
  wb[bitrev(e1)]=inB[base+e1];
  workgroupBarrier();
  butterflies(t);
  outA[base+e0]=wa[e0];
  outA[base+e1]=wa[e1];
  outB[base+e0]=wb[e0];
  outB[base+e1]=wb[e1];
}
`;
export const OCEAN_COLS =
  FFT +
  INPUT +
  `@group(0) @binding(2) var dispOut:texture_storage_2d_array<rgba16float,write>;
@group(0) @binding(3) var derivOut:texture_storage_2d_array<rgba16float,write>;
@group(0) @binding(4) var momOut:texture_storage_2d_array<rgba16float,write>;
fn emit(x:u32,y:u32,c:u32,a:vec4f,b:vec4f){
  let p=vec2u(x,y);
  textureStore(dispOut,p,c,vec4f(a.x,a.z,a.y,a.w));
  textureStore(derivOut,p,c,b);
  textureStore(momOut,p,c,vec4f(b.x*b.x,b.y*b.y,b.x*b.y,0.0));
}
@compute @workgroup_size(${OCEAN_N / 2}) fn main(@builtin(workgroup_id) wg:vec3u,@builtin(local_invocation_index) t:u32){
  let x=wg.x;
  let c=wg.z;
  let e0=t;
  let e1=t+N/2u;
  let i0=(c*N+e0)*N+x;
  let i1=(c*N+e1)*N+x;
  wa[bitrev(e0)]=inA[i0];
  wa[bitrev(e1)]=inA[i1];
  wb[bitrev(e0)]=inB[i0];
  wb[bitrev(e1)]=inB[i1];
  workgroupBarrier();
  butterflies(t);
  emit(x,e0,c,wa[e0],wb[e0]);
  emit(x,e1,c,wa[e1],wb[e1]);
}
`;
export const OCEAN_MIPS = `@group(0) @binding(0) var srcA:texture_2d_array<f32>;
@group(0) @binding(1) var srcB:texture_2d_array<f32>;
@group(0) @binding(2) var srcC:texture_2d_array<f32>;
@group(0) @binding(3) var dstA:texture_storage_2d_array<rgba16float,write>;
@group(0) @binding(4) var dstB:texture_storage_2d_array<rgba16float,write>;
@group(0) @binding(5) var dstC:texture_storage_2d_array<rgba16float,write>;
fn box(t:texture_2d_array<f32>,p:vec2i,l:u32)->vec4f{
  return 0.25*(textureLoad(t,p,l,0)+textureLoad(t,p+vec2i(1,0),l,0)+textureLoad(t,p+vec2i(0,1),l,0)+textureLoad(t,p+vec2i(1,1),l,0));
}
@compute @workgroup_size(8,8,1) fn main(@builtin(global_invocation_id) id:vec3u){
  let size=textureDimensions(dstA);
  if(id.x>=size.x||id.y>=size.y){
    return;
  }
  let p=vec2i(id.xy)*2;
  textureStore(dstA,id.xy,id.z,box(srcA,p,id.z));
  textureStore(dstB,id.xy,id.z,box(srcB,p,id.z));
  textureStore(dstC,id.xy,id.z,box(srcC,p,id.z));
}
`;
export function oceanUniform(time) {
  return new Float32Array([
    ...OCEAN_PATCHES,
    0,
    0,
    0,
    1.9,
    0,
    0,
    1.9,
    15,
    0,
    0,
    8,
    0.8,
    28000,
    3.3,
    0.48,
    1.15,
    1.8,
    18,
    1.12,
    0.035,
    240,
    19,
    ((time % 240) + 240) % 240,
    0,
    0,
    1.0
  ]);
}
// Absolute time prevents the FFT from running faster on higher refresh rates.
export class OceanClock {
  constructor(hz = OCEAN_UPDATE_HZ) {
    this.step = 1 / hz;
    this.last = null;
  }
  due(time) {
    if (!Number.isFinite(time)) return false;
    if (this.last === null || time < this.last || time - this.last >= this.step - 1e-6) {
      this.last = time;
      return true;
    }
    return false;
  }
}
// Low-cost periodic whitecap history, aligned to the 96 m / 12 m FFT patches.
// Two channels: aged coverage and fresh crest. One 128² dispatch per FFT update.
export const FOAM_N = 128;
export const OCEAN_FOAM = `@group(0) @binding(0) var<uniform> p:vec4f;
@group(0) @binding(1) var previous:texture_2d<f32>;
@group(0) @binding(2) var nextTex:texture_storage_2d<rgba8unorm,write>;
@group(0) @binding(3) var dispTex:texture_2d_array<f32>;
@group(0) @binding(4) var derivTex:texture_2d_array<f32>;
@group(0) @binding(5) var samp:sampler;
@compute @workgroup_size(8,8) fn main(@builtin(global_invocation_id) id:vec3u){
  let uv=(vec2f(id.xy)+.5)/${FOAM_N}.0;
  let dt=p.x;
  let a=textureSampleLevel(derivTex,samp,uv,0,0.0);
  let b=textureSampleLevel(derivTex,samp,uv*8.0,1,1.0);
  let crossTerm=textureSampleLevel(dispTex,samp,uv,0,0.0).w+textureSampleLevel(dispTex,samp,uv*8.0,1,1.0).w;
  let J=(1.0+a.z+b.z)*(1.0+a.w+b.w)-crossTerm*crossTerm;
  let prev=textureSampleLevel(previous,samp,uv-vec2f(.58,.60)*dt/96.0,0.0).rg;
  let injection=clamp((.80-J)*2.15,0.0,1.0);
  let age=max(prev.x*exp(-dt*.72)-dt*.018,injection*.78);
  let fresh=max(prev.y*exp(-dt*2.5)-dt*.015,injection);
  textureStore(nextTex,id.xy,vec4f(age,fresh,0.0,1.0));
}
`;
