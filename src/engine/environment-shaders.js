import { LIGHT_WGSL } from './day-night.js';
import { GRADE_WGSL } from './grade.js';
import { NIGHT_SKY_WGSL } from './night-sky.js';
import { STAR_PSF_WGSL, STAR_SUPPORT } from './star-field.js';
import { featureWGSL } from '../native/features-shader.js';
import { worldWGSL } from '../native/world-shader.js';
import { SHORE_WGSL, SHORE_FOAM_WGSL } from './shoreline.js';
export const FRAME = `struct Frame {
  vp:mat4x4f, camera:vec4f, sun:vec4f, worldInfo:vec4f, lake:vec4f, right:vec4f, up:vec4f, forward:vec4f, params:vec4f, ripples:array<vec4f,6>,
};
@group(0) @binding(0) var<uniform> f:Frame;
`;
const world = `@group(0) @binding(1) var terrainHeight:texture_2d<f32>;
@group(0) @binding(2) var terrainDensity:texture_2d<f32>;
${worldWGSL('f.worldInfo', 'f.lake')}`;
// Cumulus field on a curved dome: far clouds compress toward the horizon
// instead of smearing into streaks. The first octave warps the finer ones and
// slightly, breaking up repetition at the same four noise taps.
const clouds = `fn cloudUV(dir:vec3f)->vec2f{
  return dir.xz/(max(dir.y,0.0)+.10)*1.85+vec2f(f.camera.w*.007,0.0);
}
fn cloudDensity(p:vec2f)->f32{
  let base=noise(p);
  let w=p+vec2f(base-.5,base-.5)*.22;
  return base*.52+noise(w*2.3)*.28+noise(w*5.1)*.14+noise(w*11.5)*.06;
}
fn cloudCoverage(dir:vec3f,n:f32,night:f32)->f32{
  return smoothstep(.52,.665,n)*smoothstep(.015,.12,dir.y)*mix(1.,.45,night);
}
`;
const noise = `fn hash(p:vec2f)->f32 {
  return fract(sin(dot(p,vec2f(127.1,311.7)))*43758.5453);
}
fn noise(p:vec2f)->f32 {
  let i=floor(p);
  let u=fract(p);
  let k=u*u*(3.-2.*u);
  return mix(mix(hash(i),hash(i+vec2f(1,0)),k.x),mix(hash(i+vec2f(0,1)),hash(i+vec2f(1,1)),k.x),k.y);
}
`;
// Atmospheric color is also used for fog and specular sky reflections.
const atmosphere =
  LIGHT_WGSL +
  `fn skyColor(dir:vec3f)->vec3f {
  let h=pow(clamp(dir.y,0.0,1.0),0.50);
  let y=f.sun.y;
  let g=goldenHour(y);
  let d=max(daylight(y),g*0.91);
  let facing=max(dot(dir,f.sun.xyz),0.0);
  let horizon=1.0-h;
  // Day: saturated cerulean zenith over a pale cyan horizon band.
  let daySky=mix(vec3f(.52,.78,1.02),vec3f(.05,.24,.80),pow(h,.62));
  // Sunset: gold toward the sun, peach and rose in the middle band, blue-violet above.
  let sunSide=pow(facing,1.6)*.88+.12;
  let duskHorizon=mix(vec3f(.96,.60,.54),vec3f(1.90,.96,.28),sunSide);
  let duskMid=mix(vec3f(.46,.42,.80),vec3f(1.12,.62,.40),sunSide*.8);
  let duskSky=mix(mix(duskHorizon,duskMid,smoothstep(.05,.62,h)),vec3f(.11,.20,.58),smoothstep(.42,1.0,h));
  // Night: luminous moonlit blue rather than black, brightest at the horizon and around the moon.
  let nightSky=mix(vec3f(.040,.086,.19),vec3f(.006,.017,.062),pow(h,.6));
  let moonFacing=max(dot(dir,-f.sun.xyz),0.0);
  let moonGlow=vec3f(.06,.10,.17)*(pow(moonFacing,8.0)*.9+pow(moonFacing,40.0)*.8);
  let aureole=(pow(facing,9.0)*.48+pow(facing,46.0)*.65)*(.3+.7*horizon);
  let warm=vec3f(1.0,.62,.26)*aureole*g*1.6;
  return mix(nightSky+moonGlow,mix(daySky,duskSky,g),d)+warm;
}
fn hazeColor(dir:vec3f)->vec3f {
  let g=goldenHour(f.sun.y);
  let toward=max(dot(dir,f.sun.xyz),0.0);
  let scatter=sunTint(f.sun.y)*(pow(toward,6.0)*.30+pow(toward,24.0)*.35)*max(daylight(f.sun.y),g);
  return mix(skyColor(dir)*mix(.90,.86,g),fogTint(f.sun.y),mix(.35,.50,g))+scatter;
}
fn hazeDensity(p:vec3f)->f32 {
  return f.sun.w*mix(1.10,1.55,daylight(f.sun.y))*(1.0+goldenHour(f.sun.y)*.25)*mix(.62,1.25,exp(-max(p.y,0.0)/220.0));
}
fn fogged(c:vec3f,p:vec3f)->vec3f {
  let v=p-f.camera.xyz;
  let t=1.-exp(-length(v)*hazeDensity(p));
  return mix(c,hazeColor(normalize(v)),clamp(t,0.,.97));
}
fn filteredSky(dir:vec3f,variance:f32)->vec3f {
  // Analytic low-cost roughness convolution, replacing the upstream six-face cubemap.
  let rough=clamp(sqrt(max(variance,0.0))*3.1,0.0,.85);
  let high=normalize(dir+vec3f(0.0,.55,0.0));
  return mix(skyColor(dir),skyColor(high)*.85+fogTint(f.sun.y)*.15,rough);
}
`;
export const SKY =
  FRAME +
  noise +
  clouds +
  atmosphere +
  NIGHT_SKY_WGSL +
  `struct Out {
  @builtin(position) pos:vec4f, @location(0) xy:vec2f,
};
@vertex fn vert(@builtin(vertex_index) i:u32)->Out{
  let xy=array<vec2f,3>(vec2f(-1,-1),vec2f(3,-1),vec2f(-1,3))[i];
  var o:Out;
  o.pos=vec4f(xy,0.,1.);
  o.xy=xy;
  return o;
}
// HDR solar disc and angular scatter. Screen-space bloom is applied after opaque and water drawing.
fn solarGlare(dir:vec3f,alignment:f32)->vec3f {
  let delta=dir-f.sun.xyz;
  let r2=dot(delta,delta);
  let pixel=max(length(dpdx(dir)),length(dpdy(dir)));
  if(alignment<0.94||f.sun.y< -0.025){
    return vec3f(0.0);
  }
  let g=goldenHour(f.sun.y);
  let width=max(0.0052,pixel*0.65);
  let radius=sqrt(r2);
  let disc=1.0-smoothstep(width-pixel*.35,width+pixel*.65,radius);
  let core=disc*29.0+exp2(-r2/(width*width))*8.0;
  let inner=exp2(-r2*3800.0)*4.0;
  let corona=exp2(-r2*330.0)*0.72+exp2(-r2*30.0)*0.20;
  // No screen-oriented starburst; the HDR bloom pass adds a soft optical halo.
  let rays=0.0;
  let visible=smoothstep(-0.025,0.035,f.sun.y);
  let hot=mix(vec3f(1.0,.97,.89),vec3f(1.0,.83,.48),g);
  return (hot*core+sunTint(f.sun.y)*(inner+corona+rays))*visible;
}
@fragment fn frag(v:Out)->@location(0) vec4f {
  let dir=normalize(f.forward.xyz+f.right.xyz*v.xy.x*f.right.w+f.up.xyz*v.xy.y*f.up.w);
  var col=skyColor(dir);
  let sun=max(dot(dir,f.sun.xyz),0.0);
  let g=goldenHour(f.sun.y);
  let d=max(daylight(f.sun.y),g*0.74);
  let glare=solarGlare(dir,sun);
  let night=1.0-smoothstep(-0.23,-0.08,f.sun.y);
  // Compute derivatives before the divergent night branch.
  let starPixel=max(length(dpdx(dir)),length(dpdy(dir)));
  if(night>.001 && dir.y>0.){
    col+=nightRadiance(dir,starPixel)*night;
    let moonDir=-f.sun.xyz;
    let moonRadius=length(dir-moonDir);
    let moonSoft=max(starPixel,.00035);
    let moon=1.-smoothstep(.0135-moonSoft*.60,.0135+moonSoft*1.10,moonRadius);
    let halo=exp(-moonRadius*moonRadius*210.)*.11;
    let outerHalo=exp(-moonRadius*moonRadius*38.)*.028;
    col+=vec3f(.76,.84,1.04)*(moon*5.4+halo+outerHalo)*night;
  }
  var cloudCover=0.0;
  if(dir.y>.01){
    let p=cloudUV(dir);
    let n=cloudDensity(p);
    cloudCover=cloudCoverage(dir,n,night);
    let sunward=normalize(f.sun.xz+vec2f(.001,0.0));
    let neighbor=cloudDensity(p+sunward*.18);
    let lightEdge=clamp((n-neighbor)*4.5+.24,0.0,1.0);
    let rim=(1.0-smoothstep(.53,.73,n))*smoothstep(.47,.54,n)*(.15+.85*pow(sun,5.0));
    let lit=smoothstep(.47,.82,n+lightEdge*.16);
    let cloudDay=mix(vec3f(.56,.66,.90),vec3f(1.26,1.23,1.17),lit);
    let cloudDusk=mix(vec3f(.46,.32,.60),vec3f(1.58,.88,.54),lit);
    let cloudNight=mix(vec3f(.028,.048,.10),vec3f(.085,.13,.24),lit)+vec3f(.10,.14,.22)*rim*(1.0-d);
    let cloudLight=mix(cloudNight,mix(cloudDay,cloudDusk,g),d)+sunTint(f.sun.y)*(rim*2.7+lightEdge*.36)*d;
    // Distant clouds sit behind more air: let them take on the horizon haze.
    let farCloud=(1.0-smoothstep(.02,.28,dir.y))*.34;
    col=mix(col,mix(cloudLight,col,farCloud),cloudCover*.91);
  }
  // Clouds partially veil the light; mountains and other opaque geometry
  // naturally occlude it in the regular world pass.
  col+=glare*(1.0-cloudCover*.90);
  // A compact HDR target (rg11b10ufloat) keeps only 5-6 mantissa bits; a per-pixel
  // dither below one storage step hides banding in the smooth sky gradients.
  // HDR_DITHER is 0 with rgba16float.
  let dither=fract(52.9829189*fract(dot(v.pos.xy,vec2f(.06711056,.00583715))))-.5;
  return vec4f(col*(1.0+dither*HDR_DITHER),1.0);
}
`;
// Instanced point stars in the existing opaque sky pass. Each star has a
// world direction, peak radiance and CSS-pixel width, independent of the galaxy map.
export const STARS =
  FRAME +
  noise +
  clouds +
  STAR_PSF_WGSL +
  `struct StarOut {
  @builtin(position) pos:vec4f,@location(0) offset:vec2f,@location(1) @interpolate(flat) color:vec3f,@location(2) @interpolate(flat) fwhm:f32,
};
@vertex fn vert(@builtin(vertex_index) i:u32,@location(0) positionPeak:vec4f,@location(1) tintWidth:vec4f)->StarOut {
  var o:StarOut;
  o.pos=vec4f(2.0,2.0,0.0,1.0);
  o.offset=vec2f(0.0);
  o.color=vec3f(0.0);
  o.fwhm=1.15;
  let clock=normalize(vec2f(-f.sun.y/.88,f.sun.x));
  let s=clock.y;
  let c=clock.x;
  let q=positionPeak.xyz;
  let dir=vec3f(q.x*c+q.z*s,q.y,q.z*c-q.x*s);
  let z=dot(dir,f.forward.xyz);
  let night=1.0-smoothstep(-.23,-.08,f.sun.y);
  if(z<=.001||dir.y<=.002||night<=.001){
    return o;
  }
  let center=vec2f(dot(dir,f.right.xyz)/(z*f.right.w),dot(dir,f.up.xyz)/(z*f.up.w));
  if(any(abs(center)>vec2f(1.02))){
    return o;
  }
  let corner=array<vec2f,6>(vec2f(-1,-1),vec2f(1,-1),vec2f(-1,1),vec2f(-1,1),vec2f(1,-1),vec2f(1,1))[i];
  let n=cloudDensity(cloudUV(dir));
  let cloudCover=cloudCoverage(dir,n,night);
  let moonMask=smoothstep(.0135,.016,length(dir+f.sun.xyz));
  o.fwhm=starRasterWidth(tintWidth.w,f.forward.w);
  o.offset=corner*o.fwhm*${STAR_SUPPORT};
  o.pos=vec4f(center+o.offset*2.0/max(f.worldInfo.zw,vec2f(1.0)),0.0,1.0);
  o.color=tintWidth.rgb*positionPeak.w*night*smoothstep(.006,.20,dir.y)*(1.0-cloudCover*.91)*moonMask;
  return o;
}
@fragment fn frag(v:StarOut)->@location(0) vec4f {
  return vec4f(v.color*starWeight(v.offset,v.fwhm),0.0);
}
`;
export const TERRAIN =
  FRAME +
  world +
  noise +
  atmosphere +
  SHORE_WGSL +
  featureWGSL(6, 7) +
  `@group(0) @binding(3) var shadows:texture_2d<f32>;
@group(0) @binding(4) var grassAtlas:texture_2d<f32>;
@group(0) @binding(5) var grassSampler:sampler;
@group(0) @binding(8) var sandTex:texture_2d<f32>;
@group(0) @binding(9) var sandSampler:sampler;
fn sandMaterial(xz:vec2f,pixel:f32,wet:f32,beach:f32,normal:vec3f,view:vec3f)->vec3f {
  let uv=vec2f(xz.x*.8+xz.y*.6,-xz.x*.6+xz.y*.8);
  let lod=clamp(log2(max(pixel*512.0/3.2,1.0)),0.0,9.0);
  let a=textureSampleLevel(sandTex,sandSampler,uv/3.2,lod);
  let b=textureSampleLevel(sandTex,sandSampler,xz/1.1+vec2f(.43,.17),min(lod+1.54,9.0));
  let detail=1.0-smoothstep(.055,.42,pixel);
  let m=noise(xz*.37);
  let pebbles=max(1.0-smoothstep(.18,.34,a.r),(1.0-smoothstep(.18,.34,b.r))*.66)*detail;
  let albedo=mix(vec3f(.34,.235,.13),vec3f(.66,.49,.29),m*.64+a.r*.36);
  var col=mix(albedo*(.76+.38*b.r+.20*a.r),vec3f(.245,.215,.18),pebbles*.76);
  let bump=(a.gb-.5)*.82+(b.gb-.5)*.32;
  let n=normalize(normal+vec3f(bump.x,0.0,bump.y)*detail*mix(.65,1.0,beach));
  let l=normalize(f.sun.xyz);
  let H=normalize(l+view+vec3f(0.0,.001,0.0));
  let rough=mix(.86,.28,wet);
  let exponent=mix(92.0,5.0,rough);
  let glint=pow(max(dot(n,H),0.0),exponent)*wet*daylight(l.y)*.55;
  col*=mix(vec3f(1.0),vec3f(.48,.56,.62),wet);
  col*=clamp((.42+max(dot(n,l),0.0))/(.42+max(dot(normal,l),0.0)),.60,1.40);
  return col+sunTint(l.y)*glint;
}
fn grassAtlasHash(value: vec2<f32>) -> f32 {
  var p = fract(value * vec2<f32>(0.1031, 0.1030));
  p += vec2<f32>(dot(p, p.yx + vec2<f32>(33.33)));
  return fract((p.x + p.y) * p.x);
}
fn sampleGrassTile(fieldUv: vec2<f32>, variant: f32, lod:f32) -> vec3<f32> {
  let tile = vec2<f32>(variant % 3.0, floor(variant / 3.0));
  let mirroredUv = vec2<f32>(1.0) - abs(fract(fieldUv * 0.5) * 2.0 - vec2<f32>(1.0));
  let localUv = mix(vec2<f32>(0.006), vec2<f32>(0.994), mirroredUv);
  // Match Hearth's terrain material: let screen-space derivatives select the
  // mip so the flat underlay keeps its painted strokes instead of becoming a
  // prematurely blurred green sheet.
  return textureSampleLevel(grassAtlas, grassSampler, (tile + localUv) / vec2<f32>(3.0, 2.0),lod).rgb;
}
fn samplePaintedGround(world: vec2<f32>) -> vec3<f32> {
  let meadowMass = sin(world.x * 0.063 + world.y * 0.031) * 0.58 + sin(world.x * -0.027 + world.y * 0.052 + 1.4) * 0.42;
  let textureField = vec2<f32>( world.x * 0.80 + world.y * 0.60, world.x * -0.60 + world.y * 0.80 ) * 0.045 + vec2<f32>(meadowMass * 0.42, meadowMass * -0.31);
  let textureCell = floor(textureField);
  let blendWeight = smoothstep(vec2<f32>(0.18), vec2<f32>(0.82), fract(textureField));
  let variants = floor(vec4<f32>( grassAtlasHash(textureCell + vec2<f32>(31.7, -17.9)), grassAtlasHash(textureCell + vec2<f32>(32.7, -17.9)), grassAtlasHash(textureCell + vec2<f32>(31.7, -16.9)), grassAtlasHash(textureCell + vec2<f32>(32.7, -16.9)) ) * 6.0);
  let fieldUv = world * 0.16;
  let atlasSize=vec2f(textureDimensions(grassAtlas,0))/vec2f(3.0,2.0);
  let lod=max(0.0,log2(max(max(length(dpdx(fieldUv)*atlasSize),length(dpdy(fieldUv)*atlasSize)),1.0)));
  let south = mix(sampleGrassTile(fieldUv, variants.x,lod), sampleGrassTile(fieldUv, variants.y,lod), blendWeight.x);
  let north = mix(sampleGrassTile(fieldUv, variants.z,lod), sampleGrassTile(fieldUv, variants.w,lod), blendWeight.x);
  let atlasColor = mix(south, north, blendWeight.y);
  let painted = pow(atlasColor, vec3<f32>(2.05));
  let luma = dot(painted, vec3<f32>(0.2126, 0.7152, 0.0722));
  var grass = mix(vec3<f32>(luma), painted, 0.93);
  let meadowBand = smoothstep(-0.58, 0.58, meadowMass);
  grass = mix(grass * vec3<f32>(0.76, 0.88, 0.92), grass * vec3<f32>(1.0, 0.96, 0.76), meadowBand) * 0.98;
  // The lab plane is level, so Hearth's three-band sun response resolves to
  // its lit meadow band. The remaining variation is the same underpaint mass,
  // root clumping, and fine turf fibre used by the world terrain.
  grass *= 0.74;
  let rootClumps = 0.5 + sin(world.x * 0.31 + world.y * 0.19) * 0.28 + sin(world.x * 0.13 - world.y * 0.37) * 0.22;
  grass *= 1.0 - smoothstep(0.30, 0.72, rootClumps) * 0.21;
  let turfFiber = (noise(world * 3.8 + vec2<f32>(5.7)) - 0.5) * 0.24 + (noise(world * 8.6 - vec2<f32>(11.2)) - 0.5) * 0.08;
  grass *= 1.0 + turfFiber * (1.0 - smoothstep(12.0, 80.0, distance(world, f.camera.xz)));
  grass *= mix(0.84, 1.08, smoothstep(-0.25, 0.44, meadowMass));
  let windShadow = sin(dot(world, normalize(vec2<f32>(0.72, 0.18))) * 0.055 - f.camera.w * 0.34) + sin(dot(world, normalize(vec2<f32>(0.37, -0.93))) * 0.031 + f.camera.w * 0.16) * 0.54;
  grass *= mix(0.92, 1.03, smoothstep(0.15, 0.58, windShadow));
  return grass;
}
struct Out {
  @builtin(position) pos:vec4f, @location(0) wp:vec3f,
};
@vertex fn vert(@location(0) g:vec2f,@location(1) inst:vec4f)->Out {
  let cell=inst.z/16.;
  let xz=inst.xy+g*cell;
  let h=heightAt(xz);
  let d=distance(f.camera.xyz,vec3f(xz.x,h,xz.y));
  let range=f.params.x*exp2(inst.w);
  let prev=select(0.,range*.5,inst.w>.5);
  let start=mix(prev,range,.6);
  let k=clamp((d-start)/max(1.,range-start),0.,1.);
  let m=xz-fract(g*.5)*2.*cell*k;
  var o:Out;
  o.wp=vec3f(m.x,heightAt(m),m.y);
  o.pos=f.vp*vec4f(o.wp,1.);
  return o;
}
@fragment fn frag(v:Out)->@location(0) vec4f {
  let p=v.wp;
  let xz=p.xz;
  let surface=shoreBed(xz);
  let normal=normalize(vec3f(-surface.y,1.,-surface.z));
  let slope=1.-normal.y;
  let dens=forestAt(xz);
  let pw=xz+vec2f(p.y,-p.y)*.7;
  let n1=noise(pw*.013)*.7+noise(pw*.041)*.3;
  let n2=noise(pw*.11)*.6+noise(pw*.37)*.4;
  let grain=noise(pw*2.7);
  var col=samplePaintedGround(xz);
  col=mix(col,col*vec3f(.62,.69,.52),smoothstep(.08,.85,dens));
  col=mix(col,mix(vec3f(.55,.5,.38),vec3f(.7,.64,.5),n2),1.-smoothstep(2.,4.5,p.y+n1*2.));
  col=mix(col,vec3f(.32,.29,.22),1.-smoothstep(-1.5,.6,p.y));
  let rock=max(smoothstep(.22,.42,slope+n2*.08),smoothstep(650.,900.,p.y+n1*120.));
  col=mix(col,mix(vec3f(.25,.23,.21),vec3f(.42,.40,.37),n1*.6+n2*.4),rock);
  col=mix(col,vec3f(.86,.89,.93),smoothstep(820.,960.,p.y+n1*160.)*(1.-smoothstep(.3,.55,slope)));
  let landmark=featureAt(xz);
  let pathBlend=mineralEdge(landmark.r,xz);
  let bankPixel=max(length(dpdx(xz)),length(dpdy(xz)));
  let sandView=normalize(f.camera.xyz-p+vec3f(0.0,.0001,0.0));
  if(pathBlend>.001){
    col=mix(col,sandMaterial(xz,bankPixel,0.0,0.0,normal,sandView),pathBlend);
  }
  // Same mineral strip used by the grass and tree compute shaders.
  // No slope cut-off: a steep bank may be gravel, but never grass at the waterline.
  let lakeBank=bankIsLake(xz);
  let bankDepth=bankDepthAt(xz,surface.x);
  let gradient=length(surface.yz);
  let beach=bankSandWeight(xz,bankDepth,gradient,lakeBank);
  // The deeper lake bed is silt, not the meadow material beneath transparent water.
  let lakeSiltRaw=select(0.0,smoothstep(0.0,0.35,bankDepth),lakeBank);
  let lakeSilt=mineralEdge(lakeSiltRaw,xz);
  col=mix(col,vec3f(0.15,0.16,0.12)*(0.82+0.36*n2),lakeSilt);
  if(beach>.0001){
    let phase=shorePhase(xz,lakeBank,f.camera.w);
    let wet=shoreWetness(bankDepth,phase,lakeBank);
    let drySand=sandMaterial(xz,bankPixel,wet.x,1.0,normal,sandView);
    let gravel=mix(vec3f(.34,.30,.24),vec3f(.50,.45,.36),n2);
    var sand=mix(drySand,gravel*mix(vec3f(1.0),vec3f(.49,.57,.63),wet.x),smoothstep(.75,1.4,gradient)*.85);
    // A faint refracted-light pattern on the submerged sandy bed. Reuse the
    // shared wave phase and terrain noise; no extra texture or caustic pass.
    let shallow=smoothstep(0.035,0.18,bankDepth)*(1.0-smoothstep(select(1.1,0.55,lakeBank),select(2.5,1.4,lakeBank),bankDepth));
    if(shallow>0.001){
      let ridge=1.0-abs(sin(phase+dot(xz,vec2f(2.3,-1.6))+n2*2.8));
      let focus=smoothstep(0.76,1.0,ridge)*(1.0-smoothstep(0.08,0.45,bankPixel));
      sand*=1.0+focus*shallow*max(f.sun.y,0.0)*0.18;
    }
    // Narrow damp sand glints at grazing light, not the whole dry beach.
    let vdir=normalize(f.camera.xyz-p+vec3f(0.0,0.0001,0.0));
    let glint=pow(max(dot(reflect(-f.sun.xyz,normal),vdir),0.0),36.0)*max(f.sun.y,0.0);
    sand+=vec3f(.15,.12,.085)*glint*wet.x*(1.0-wet.y)*.45;
    col=mix(col,sand,beach);
  }
  col*=1.0-landmark.a*.43;
  let uv=clamp(xz/f.worldInfo.x+.5,vec2f(0.),vec2f(.99999));
  let shadow=sampleWorld(shadows,xz);
  let wrapSun=clamp((dot(normal,f.sun.xyz)+.45)/1.45,0.0,1.0);
  let grassLight=clamp(.8+f.sun.y,mix(.78,.5,daylight(f.sun.y)),1.5)*mix(.68,1.,shadow)*mix(.82,1.,normal.y)*mix(1.0,mix(.80,1.10,wrapSun),smoothstep(-.05,.15,f.sun.y));
  let mineral=max(max(beach,lakeSilt),max(pathBlend,max(rock,1.-smoothstep(2.,4.5,p.y+n1*2.))));
  let mineralLight=mix(.64,.34,daylight(f.sun.y))+max(dot(normal,f.sun.xyz),0.)*1.45*shadow+max(dot(normal,-f.sun.xyz),0.0)*.16*(1.0-daylight(f.sun.y));
  let light=mix(grassLight,mineralLight,mineral);
  let sunlit=clamp((shadow-.24)/.76,0.0,1.0)*smoothstep(-.05,.35,dot(normal,f.sun.xyz));
  let shade=mix(shadowTint(f.sun.y),vec3f(1.0),sunlit);
  let contact=1.0-(1.0-smoothstep(.12,.62,distance(p.xz,f.params.zw)))*.42;
  return vec4f(fogged(col*light*shade*contact*lightTint(f.sun.y)*mix(1.,.89+grain*.22,mineral),p),1.);
}
`;
export const SHADOW =
  FRAME +
  world +
  `@group(0) @binding(3) var shadowOut:texture_storage_2d<rgba8unorm,write>;
@compute @workgroup_size(8,8) fn bake(@builtin(global_invocation_id) id:vec3u){
  let dim=textureDimensions(shadowOut);
  if(any(id.xy>=dim)){
    return;
  }
  if(f.sun.y<0.){
    textureStore(shadowOut,vec2i(id.xy),vec4f(1.));
    return;
  }
  let xz=((vec2f(id.xy)+.5)/vec2f(dim)-.5)*f.worldInfo.x;
  let h=heightAt(xz)+3.;
  let horizontal=length(f.sun.xz);
  let dir=f.sun.xz/max(.001,horizontal);
  let slope=f.sun.y/max(.001,horizontal);
  var open=1.;
  for(var i=1u;i<=32u;i++){
    let step=8.*pow(1.22,f32(i));
    let clearance=h+slope*step-heightAt(xz+dir*step);
    open=min(open,clamp(.5+clearance/(step*.07+2.),0.,1.));
    if(open<=0.){
      break;
    }
  }
  let vis=mix(.24,1.,open*open*(3.-2.*open));
  textureStore(shadowOut,vec2i(id.xy),vec4f(vis,vis,vis,1.));
}
`;
// web-ocean shading adapted to the existing island, sky and reverse-Z depth.
// Fresnel, LEAN covariance, Smith masking, anisotropic sun glitter and Jacobian foam
// follow Noniv/web-ocean js/wgsl/ocean.js (MIT). Analytic sky filter; no cubemap or SSR.
const WATER_OPTICS = `@group(0) @binding(9) var sceneDepth:texture_depth_2d;
fn eyeDepth(z:f32)->f32{
  return .1000000333/(z+.0000003333334);
}
fn opticalTransmission(depth:f32,viewY:f32,fr:f32,lake:bool,screen:vec4f,view:vec3f)->f32 {
  let z=textureLoad(sceneDepth,vec2i(screen.xy),0);
  let estimated=max(depth,0.0)/max(.32,viewY);
  let rayPath=max(0.0,eyeDepth(z)-eyeDepth(screen.z))/max(.15,dot(-view,f.forward.xyz));
  let distance=select(estimated,min(estimated,rayPath),z>0.000001);
  return (1.0-fr)*exp(-distance*select(.78,.48,lake));
}
fn footWave(xz:vec2f,level:f32,pixel:f32)->vec2f {
  var wave=vec2f(0.0);
  if(f.params.y<.5||pixel>.28||distance(xz,f.params.zw)>18.0){
    return wave;
  }
  for(var i=0u;i<6u;i++){
    let r=f.ripples[i];
    if(r.z>=2.5||abs(r.w-level)>.5){
      continue;
    }
    let delta=xz-r.xy;
    let d=length(delta);
    let radius=.12+r.z*.85;
    let envelope=exp(-pow((d-radius)/(.18+r.z*.17),2.0))*exp(-r.z*1.3);
    wave+=delta/max(d,.01)*sin((d-radius)*19.0)*envelope*.13;
  }
  return wave*(1.0-smoothstep(.05,.28,pixel));
}
`;
const WATER_GRID = /* wgsl */ `fn spread(g:vec2f,extent:f32)->vec2f {
  return sign(g)*(exp2(abs(g)*log2(1.0+extent/4.0))-1.0)*4.0;
}
fn waterGrid(g:vec2f,lake:bool)->vec2f {
  let extent=select(90000.0,2.0*f.lake.w,lake);
  let center=select(f.camera.xz,clamp(f.camera.xz,f.lake.xy-vec2f(f.lake.w),f.lake.xy+vec2f(f.lake.w)),lake);
  return center+spread(g,extent);
}
fn bankRunup(xz:vec2f,depth:f32,gradient:vec2f,lake:bool)->f32 {
  if(abs(depth)>select(2.8,0.8,lake)){
    return 0.0;
  }
  let phase=shorePhase(xz,lake,f.camera.w);
  let d=shoreDistance(depth,length(gradient),lake);
  // Small travelling crest on the existing water grid, separate from the
  // slowly moving waterline. Attenuate on dry sand and in deeper water.
  let theta=phase+max(d,0.0)*select(1.15,2.9,lake);
  let c=max(cos(theta),0.0);
  let wave=c*c*c*select(0.16,0.055,lake)*smoothstep(0.0,0.08,depth)*(1.0-smoothstep(0.35,select(10.0,4.2,lake),max(d,0.0)));
  return shoreRunup(depth,phase,lake)+wave;
}
// A conservative envelope at the waterline keeps the rasterized mesh from
// cutting analytic swash into triangles. Fragment opacity uses the true wave.
fn bankProxy(depth:f32,lake:bool)->f32{
  let outer=select(2.8,.8,lake);
  return select(.56,.205,lake)*(1.0-smoothstep(outer*.55,outer*1.5,abs(depth)));
}
fn bankVisualDepth(xz:vec2f,meanDepth:f32,gradient:vec2f,meshDepth:f32,lake:bool)->f32{
  let outer=select(2.8,.8,lake);
  let bank=1.0-smoothstep(outer*.4,outer*1.5,abs(meanDepth));
  return mix(meshDepth,meanDepth+bankRunup(xz,meanDepth,gradient,lake),bank);
}
fn bankRipples(depth:f32,gradient:vec2f,lake:bool,pixel:f32,phase:f32)->vec2f {
  let slope=length(gradient);
  let d=shoreDistance(depth,slope,lake);
  let band=1.0-smoothstep(0.3,select(10.0,4.2,lake),abs(d));
  let theta=d*select(1.15,2.9,lake)+phase;
  let s=sin(theta);
  // Slope changes sign across each crest; sharpen the front without adding
  // a second wave simulation. Normal and foam advance with the same phase.
  return gradient/max(slope,0.001)*s*(1.0+0.34*cos(theta))*band*select(0.17,0.095,lake)*(1.0-smoothstep(0.12,0.90,pixel));
}
`;
export const WATER =
  FRAME +
  world +
  noise +
  atmosphere +
  SHORE_WGSL +
  WATER_GRID +
  WATER_OPTICS +
  `@group(0) @binding(3) var dispTex:texture_2d_array<f32>;
@group(0) @binding(4) var derivTex:texture_2d_array<f32>;
@group(0) @binding(5) var momTex:texture_2d_array<f32>;
@group(0) @binding(6) var sampR:sampler;
@group(0) @binding(8) var foamHistory:texture_2d<f32>;
const PI:f32=3.14159265358979;
const PATCH:array<f32,2> = array<f32,2>(96.0,12.0);
struct Out {
  @builtin(position) pos:vec4f, @location(0) wp:vec3f, @location(1) xz:vec2f, @location(2) @interpolate(flat) kind:u32,
};
@vertex fn vert(@location(0) g:vec2f,@builtin(instance_index) kind:u32)->Out {
  let lake=kind==1u;
  let level=select(0.0,f.lake.z,lake);
  let extent=select(90000.0,2.0*f.lake.w,lake);
  let center=select(f.camera.xz,clamp(f.camera.xz,f.lake.xy-vec2f(f.lake.w),f.lake.xy+vec2f(f.lake.w)),lake);
  let xz=waterGrid(g,lake);
  let bed=shoreBed(xz);
  let depth=level-bed.x;
  let coast=smoothstep(0.0,select(2.5,0.6,lake),depth);
  let gain=select(1.0,0.16,lake)*coast;
  let spacing=(4.0+max(abs(xz.x-center.x),abs(xz.y-center.y)))*log(1.0+extent/4.0)/32.0;
  var disp=vec3f(0.0);
  for(var c=0u;c<2u;c++){
    let lod=clamp(log2(max(spacing*64.0/PATCH[c],1.0)),0.0,6.0);
    disp+=textureSampleLevel(dispTex,sampR,xz/PATCH[c],c,lod).xyz*(1.0-smoothstep(3.0,6.0,lod));
  }
  let p=vec3f(xz.x,level+bankProxy(depth,lake),xz.y)+disp*gain;
  var o:Out;
  o.wp=p;
  o.xz=xz;
  o.kind=kind;
  o.pos=f.vp*vec4f(p,1.0);
  return o;
}
` +
  SHORE_FOAM_WGSL +
  `fn fresnelWater(c:f32)->f32{
  let x=1.0-clamp(c,0.0,1.0);
  let x2=x*x;
  return 0.02+0.98*x2*x2*x;
}
fn lambdaSmith(w:vec3f,cov:vec3f)->f32{
  let xz2=max(dot(w.xz,w.xz),1e-8);
  let il=inverseSqrt(xz2);
  let az=w.xz*il;
  let sig2=az.x*az.x*cov.x+az.y*az.y*cov.y+2.0*az.x*az.y*cov.z;
  let cotT=w.y*il;
  let a=max(cotT,1e-3)/sqrt(2.0*max(sig2,1e-7));
  if(a>=1.6){
    return 0.0;
  }
  return (1.0-1.259*a+0.396*a*a)/(3.535*a+2.181*a*a);
}
@fragment fn frag(v:Out)->@location(0) vec4f {
  let xz=v.xz;
  let p=v.wp;
  let lake=v.kind==1u;
  let level=select(0.0,f.lake.z,lake);
  let pixel=max(length(dpdx(xz)),length(dpdy(xz)));
  let bed=shoreBed(p.xz);
  let meanDepth=level-bed.x;
  let depth=bankVisualDepth(p.xz,meanDepth,bed.yz,p.y-bed.x,lake);
  let dist=length(f.camera.xyz-p);
  let coast=smoothstep(0.0,select(2.5,0.6,lake),meanDepth);
  let gain=select(1.0,0.19,lake)*coast;
  let t=f.camera.w;
  let gust= mix(.55,1.45,smoothstep(.24,.76,noise(xz*.024-vec2f(.015,.010)*t)));
  var s=vec2f(0.0);
  var jxx=0.0;
  var jzz=0.0;
  var jxz=0.0;
  var cov=vec3f(0.0);
  for(var c=0u;c<2u;c++){
    let uv=xz/PATCH[c];
    let lod=clamp(log2(max(pixel*64.0/PATCH[c],1.0)),0.0,6.0);
    let bandGain=gain*select(1.0,gust,c==1u);
    let dv=textureSampleLevel(derivTex,sampR,uv,c,lod)*bandGain;
    let mv=textureSampleLevel(momTex,sampR,uv,c,lod)*(bandGain*bandGain);
    let av=textureSampleLevel(dispTex,sampR,uv,c,lod)*bandGain;
    s+=dv.xy;
    jxx+=dv.z;
    jzz+=dv.w;
    jxz+=av.w;
    cov+=vec3f(max(mv.x-dv.x*dv.x,0.0),max(mv.y-dv.y*dv.y,0.0),mv.z-dv.x*dv.y);
  }
  // Unresolved capillary waves: fade analytic micro-ripples as pixels enlarge.
  let micro=1.0-smoothstep(0.04,0.18,pixel);
  let ripple=vec2f(cos(dot(xz,vec2f(19.0,11.0))-t*7.5),cos(dot(xz,vec2f(-12.0,23.0))-t*8.2));
  s+=ripple*micro*gust*select(0.037,0.015,lake);
  s+=footWave(xz,level,pixel);
  var bankPhase=0.0;
  let nearBank=abs(meanDepth)<select(15.0,6.0,lake);
  if(nearBank){
    bankPhase=shorePhase(p.xz,lake,t);
    s+=bankRipples(meanDepth,bed.yz,lake,pixel,bankPhase);
  }
  let unres=select(0.0018,0.0005,lake)+0.0035*smoothstep(30.0,500.0,dist)*select(1.0,0.25,lake);
  cov.x+=unres*(.75+gust*.45);
  cov.y+=unres*(.85+gust*.72);
  cov.z+=unres*.23;
  let jx=max(1.0+jxx,.15);
  let jz=max(1.0+jzz,.15);
  let jdet=max(jx*jz-jxz*jxz,.06);
  let sl=vec2f(jz*s.x-jxz*s.y,jx*s.y-jxz*s.x)/jdet;
  // Transform unresolved slope moments through the same horizontal Jacobian.
  let ax=vec2f(jz,-jxz)/jdet;
  let az=vec2f(-jxz,jx)/jdet;
  let c1=vec2f(cov.x*ax.x+cov.z*ax.y,cov.z*ax.x+cov.y*ax.y);
  let c2=vec2f(cov.x*az.x+cov.z*az.y,cov.z*az.x+cov.y*az.y);
  cov=vec3f(clamp(dot(ax,c1),.0003,.28),clamp(dot(az,c2),.0003,.28),dot(ax,c2));
  let dsx=dpdx(sl);
  let dsy=dpdy(sl);
  let aa=vec3f(dsx.x*dsx.x+dsy.x*dsy.x,dsx.y*dsx.y+dsy.y*dsy.y,dsx.x*dsx.y+dsy.x*dsy.y)*0.5;
  cov+=aa*min(1.0,0.03/max(max(aa.x,aa.y),1e-8));
  cov.z=clamp(cov.z,-0.97*sqrt(cov.x*cov.y),0.97*sqrt(cov.x*cov.y));
  let N=normalize(vec3f(-sl.x,1.0,-sl.y));
  let V=normalize(f.camera.xyz-p+vec3f(0.0,1e-5,0.0));
  let Ld=normalize(f.sun.xyz);
  let J=(1.0+jxx)*(1.0+jzz)-jxz*jxz;
  // Original web-ocean anisotropic Gaussian slope distribution and Smith term.
  let Hv=normalize(V+Ld+vec3f(0.0,1e-5,0.0));
  let hs=-Hv.xz/max(Hv.y,1e-3);
  let dsl=hs-sl;
  let det=max(cov.x*cov.y-cov.z*cov.z,1e-10);
  let e=(dsl.x*dsl.x*cov.y+dsl.y*dsl.y*cov.x-2.0*dsl.x*dsl.y*cov.z)/det;
  let pdf=exp(-0.5*max(e,0.0))/(2.0*PI*sqrt(det));
  let hy2=Hv.y*Hv.y;
  let Dm=pdf/max(hy2*hy2,1e-6);
  let G=1.0/(1.0+lambdaSmith(V,cov)+lambdaSmith(Ld,cov));
  let spec=min(14.0,fresnelWater(dot(V,Hv))*Dm*G/(4.0*max(V.y,0.02)))*smoothstep(0.0,.035,Ld.y)*3.4;
  // Sky reflection with web-ocean's grazing-angle visible-facet bias.
  let vh=normalize(vec3f(V.x,0.0,V.z)+vec3f(1e-5,0.0,0.0));
  let sigV=sqrt(max(vh.x*vh.x*cov.x+vh.z*vh.z*cov.y+2.0*vh.x*vh.z*cov.z,1e-6));
  let aV=max(V.y,1e-3)/max(sqrt(max(1.0-V.y*V.y,0.0)),1e-3)/(1.4142*sigV);
  let nV=normalize(N+vh*(0.32*sigV*(1.0-smoothstep(0.0,2.5,aV))));
  var R=reflect(-V,nV);
  R.y=abs(R.y)*0.4+max(R.y,0.0)*0.6;
  R=normalize(R);
  let Fr=fresnelWater(max(dot(normalize(mix(N,vec3f(0.0,1.0,0.0),0.45)),V),0.0));
  let base=mix(vec3f(0.10,0.42,0.44),vec3f(0.014,0.10,0.19),1.0-exp(-max(0.0,depth)*0.105));
  let skyRefl=filteredSky(R,(cov.x+cov.y)*.5);
  let crest=clamp((p.y-level-.015)*3.1,0.0,1.0);
  let thin=pow(clamp(.5-.5*dot(Ld,N),0.0,1.0),2.5);
  let back=pow(max(dot(Ld,-V),0.0),4.0)*crest*crest*thin*exp(-dist/600.0);
  let body=base*(.55+.36*max(Ld.y,0.0)+skyColor(vec3f(0.0,1.0,0.0)).g*.3)+vec3f(.18,.56,.30)*back*daylight(Ld.y)*2.7;
  // Fresh offshore crest foam retains the FFT Jacobian calculation.
  let history=textureSampleLevel(foamHistory,sampR,xz/96.0,0.0).rg;
  let fresh=clamp((.76-J)*2.4,0.0,1.0)*select(1.0,0.0,lake);
  let streak=noise(vec2f(dot(xz,vec2f(.70,.72))*.11,dot(xz,vec2f(-.72,.70))*.39));
  let foamCover=max(fresh,history.x*mix(.38,1.0,streak))*select(coast,0.0,lake);
  let pat=textureSampleLevel(shoreFoamTex,sampR,xz*.42+vec2f(.013*t,0.0),clamp(log2(max(pixel*107.0,1.0)),0.0,8.0)).r;
  let fw=fwidth(pat)+0.04;
  let soft=0.04+0.14*(1.0-foamCover);
  let crestFoam=smoothstep(1.0-foamCover-fw-soft,1.0-foamCover+fw+soft,pat)*smoothstep(0.0,0.5,foamCover)*(0.68+0.32*smoothstep(0.3,0.9,max(fresh,history.y)));
  // Animated, broken swash fronts follow the slope-corrected waterline.
  var edgeFoam=vec2f(0.0,1.0);
  if(nearBank){
    edgeFoam=shoreFoam(p.xz,shoreDistance(depth,length(bed.yz),lake),shoreDistance(meanDepth,length(bed.yz),lake),bankPhase,lake,pixel,bed.yz);
    edgeFoam.x*=1.0-smoothstep(select(10.0,3.7,lake),select(15.0,6.0,lake),abs(meanDepth));
  }
  let coverage=shoreCoverage(depth);
  let foamMask=clamp(max(crestFoam*0.92,edgeFoam.x),0.0,1.0);
  let bubbles=mix(1.0,edgeFoam.y,edgeFoam.x/max(foamMask,0.001));
  let foamColor=whiteFoam(f.sun.y,bubbles);
  let tr=opticalTransmission(depth,max(V.y,0.0),Fr,lake,v.pos,V);
  if(coverage<=0.0||(lake&&distance(p.xz,f.lake.xy)>f.lake.w)){
    discard;
  }
  return compositeWater(body*lightTint(f.sun.y),skyRefl,sunTint(f.sun.y)*spec*max(daylight(f.sun.y),goldenHour(f.sun.y)*.78),Fr,tr,foamMask,foamColor,coverage,p);
}
`;
export const WATER_LITE =
  FRAME +
  world +
  noise +
  atmosphere +
  SHORE_WGSL +
  WATER_GRID +
  WATER_OPTICS +
  `@group(0) @binding(6) var sampR:sampler;
` +
  SHORE_FOAM_WGSL +
  `struct Out{
  @builtin(position) pos:vec4f,@location(0) wp:vec3f,@location(1) @interpolate(flat) kind:u32,
};
@vertex fn vert(@location(0) g:vec2f,@builtin(instance_index) kind:u32)->Out {
  let lake=kind==1u;
  let xz=waterGrid(g,lake);
  let level=select(0.0,f.lake.z,lake);
  let bed=shoreBed(xz);
  let depth=level-bed.x;
  let p=vec3f(xz.x,level+bankProxy(depth,lake),xz.y);
  var o:Out;
  o.wp=p;
  o.pos=f.vp*vec4f(p,1.0);
  o.kind=kind;
  return o;
}
@fragment fn frag(v:Out)->@location(0) vec4f {
  let p=v.wp;
  let xz=p.xz;
  let lake=v.kind==1u;
  let level=select(0.0,f.lake.z,lake);
  let bed=shoreBed(xz);
  let meanDepth=level-bed.x;
  let depth=bankVisualDepth(p.xz,meanDepth,bed.yz,p.y-bed.x,lake);
  let pixel=max(length(dpdx(xz)),length(dpdy(xz)));
  let t=f.camera.w;
  let a=xz.x*0.32+xz.y*0.21+t*0.85;
  let b=xz.x*0.74-xz.y*0.42-t*1.2;
  let c=xz.x*1.3+xz.y*0.9+t*0.57;
  let gain=select(1.0,0.25,lake)*(1.0-smoothstep(0.15,1.2,pixel));
  var sl=vec2f(cos(a)*0.1+cos(b)*0.04,sin(b)*0.1+sin(c)*0.04)*gain+footWave(xz,level,pixel);
  var bankPhase=0.0;
  let nearBank=abs(meanDepth)<select(15.0,6.0,lake);
  if(nearBank){
    bankPhase=shorePhase(xz,lake,t);
    sl+=bankRipples(meanDepth,bed.yz,lake,pixel,bankPhase);
  }
  let N=normalize(vec3f(-sl.x,1.0,-sl.y));
  let V=normalize(f.camera.xyz-p+vec3f(0.0,1e-5,0.0));
  let fr=0.02+0.98*pow(1.0-clamp(dot(N,V),0.0,1.0),5.0);
  let body=mix(vec3f(0.09,0.36,0.40),vec3f(0.016,0.11,0.20),1.0-exp(-max(0.0,depth)*0.09));
  var R=reflect(-V,N);
  R.y=abs(R.y);
  let refl=filteredSky(R,.003);
  let shine=pow(max(dot(reflect(-f.sun.xyz,N),V),0.0),100.0)*2.0;
  var foam=vec2f(0.0,1.0);
  if(nearBank){
    foam=shoreFoam(xz,shoreDistance(depth,length(bed.yz),lake),shoreDistance(meanDepth,length(bed.yz),lake),bankPhase,lake,pixel,bed.yz);
    foam.x*=1.0-smoothstep(select(10.0,3.7,lake),select(15.0,6.0,lake),abs(meanDepth));
  }
  let coverage=shoreCoverage(depth);
  let tr=opticalTransmission(depth,max(V.y,0.0),fr,lake,v.pos,V);
  if(coverage<=0.0||(lake&&distance(xz,f.lake.xy)>f.lake.w)){
    discard;
  }
  return compositeWater(body*lightTint(f.sun.y),refl,sunTint(f.sun.y)*shine*max(daylight(f.sun.y),goldenHour(f.sun.y)*.78),fr,tr,foam.x,whiteFoam(f.sun.y,foam.y),coverage,p);
}
`;
const FULLSCREEN = `struct Out{
  @builtin(position) pos:vec4f,@location(0) uv:vec2f,
};
@vertex fn vert(@builtin(vertex_index) i:u32)->Out {
  let xy=array<vec2f,3>(vec2f(-1,-1),vec2f(3,-1),vec2f(-1,3))[i];
  var o:Out;
  o.pos=vec4f(xy,0.,1.);
  o.uv=xy*vec2f(.5,-.5)+.5;
  return o;
}
@group(0) @binding(0) var image:texture_2d<f32>;
@group(0) @binding(1) var samp:sampler;
`;
export const BLOOM_EXTRACT =
  FULLSCREEN +
  `fn bright(c:vec3f)->vec3f{
  let l=max(max(c.r,c.g),c.b);
  let knee=clamp(l-.65,0.0,1.1);
  return c*max(l-1.2,knee*knee/2.2)/max(l,.001);
}
@fragment fn frag(v:Out)->@location(0) vec4f{
  let px=1.0/vec2f(textureDimensions(image));
  var c=vec3f(0.0);
  for(var y=-1;y<=1;y++){
    for(var x=-1;x<=1;x++){
      c+=bright(textureSampleLevel(image,samp,v.uv+vec2f(f32(x),f32(y))*px*1.6,0.0).rgb);
    }
  }
  return vec4f(c/9.0,1.0);
}
`;
export const BLOOM_WIDE =
  FULLSCREEN +
  `@fragment fn frag(v:Out)->@location(0) vec4f{
  let px=1.0/vec2f(textureDimensions(image));
  var c=textureSampleLevel(image,samp,v.uv,0.0).rgb*.20;
  for(var i=0u;i<8u;i++){
    let a=f32(i)*.78539816;
    let dir=vec2f(cos(a),sin(a));
    c+=textureSampleLevel(image,samp,v.uv+dir*px*3.0,0.0).rgb*.065;
    c+=textureSampleLevel(image,samp,v.uv+dir*px*6.0,0.0).rgb*.035;
  }
  return vec4f(c,1.0);
}
`;
export const PRESENT =
  FULLSCREEN +
  LIGHT_WGSL +
  GRADE_WGSL +
  `@group(0) @binding(2) var bloomNear:texture_2d<f32>;
@group(0) @binding(3) var bloomWide:texture_2d<f32>;
struct GradeFrame {
  vp:mat4x4f, camera:vec4f, sun:vec4f,
};
@group(0) @binding(4) var<uniform> gradeFrame:GradeFrame;
@fragment fn frag(v:Out)->@location(0) vec4f{
  let hdr=textureSample(image,samp,v.uv).rgb+textureSample(bloomNear,samp,v.uv).rgb*.12+textureSample(bloomWide,samp,v.uv).rgb*.27;
  let col=gradeColor(hdr,gradeFrame.sun.y);
  let px=v.pos.xy;
  let dither=(fract(52.9829189*fract(dot(px,vec2f(.06711056,.00583715))))-.5)/255.;
  return vec4f(pow(col,vec3f(1./2.2))+dither,1.);
}
`;
