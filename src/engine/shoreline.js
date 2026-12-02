// Shared shoreline profile for the terrain, enhanced ocean and lightweight water.
// All lengths are metres. Horizontal distance is a local, slope-corrected
// approximation to the signed distance to the waterline, not an exact SDF.
export const SHORE = Object.freeze({
  sea: Object.freeze({
    runup: 0.38,
    fadeDepth: 2.8,
    foamWidth: 10.0,
    slopeFloor: 0.035,
    absorption: 0.78,
    waveNumber: 1.15,
    rate: 1.38,
    edgeWidth: 0.85
  }),
  lake: Object.freeze({
    runup: 0.14,
    fadeDepth: 0.8,
    foamWidth: 4.2,
    slopeFloor: 0.025,
    absorption: 0.48,
    waveNumber: 2.9,
    rate: 2.1,
    edgeWidth: 0.48
  })
});
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const smooth = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
// CPU reference for the WGSL profile (phase supplied by caller).
export function shoreProfile(depth, slope, phase, lake = false) {
  const p = lake ? SHORE.lake : SHORE.sea;
  const c = Math.cos(phase);
  const runup =
    p.runup * (0.1 + 0.9 * c + 0.12 * (c * c - 1)) * (1 - smooth(0, p.fadeDepth, Math.abs(depth)));
  const signed = depth + runup;
  return { runup, signed, distance: signed / clamp(slope, p.slopeFloor, 1.4) };
}
// Dense aerated wave front, trailing bubble film, and a moving swash rim.
// CPU reference for the shader, including its filtered texture inputs.
export function shoreBands(
  distance,
  phase,
  lake = false,
  pixel = 0,
  coarse = [0.5, 0.5, 0.5],
  fine = [0.5, 0.5, 0.5],
  meanDistance = distance
) {
  const p = lake ? SHORE.lake : SHORE.sea,
    d = Math.max(distance, 0);
  const theta = phase + Math.max(meanDistance, 0) * p.waveNumber + (coarse[2] - 0.5) * 0.68;
  const c = Math.cos(theta),
    wake = Math.sin(theta),
    aa = clamp(pixel * p.waveNumber * 0.55, 0.025, 0.55);
  const crest = smooth(0.6 - aa, 0.92, c),
    trail = smooth(-0.06, 0.62, wake) * smooth(-0.96, 0.6, c);
  const envelope = 1 - smooth(p.foamWidth * 0.38, p.foamWidth, d);
  const ew = p.edgeWidth * (0.72 + 0.65 * coarse[2]);
  const edge = 1 - smooth(ew * 0.28, ew + Math.min(pixel * 0.4, 0.36), d);
  const retreat = smooth(0.05, 0.9, Math.sin(phase));
  const resolved = 1 - smooth(0.12, 1.35, pixel);
  const rim = edge * (0.76 + 0.24 * retreat),
    head = crest * envelope;
  const dense = Math.max(rim, head * (lake ? 0.86 : 0.98));
  const pores = 0.81 + 0.19 * coarse[0];
  const lace = smooth(0.24, 0.63, coarse[0] * 0.7 + fine[1] * 0.3);
  const backwash = smooth(0.2, 0.88, -Math.sin(theta * 0.5 + phase * 0.5)) * edge * (1 - 0.75 * head);
  const film = Math.max(
    trail * envelope * (lake ? 0.52 : 0.68) * (0.28 + 0.72 * lace),
    backwash * 0.28 * lace
  );
  const opacity = clamp(Math.max(dense * pores, film * (0.72 + 0.28 * coarse[2])), 0, 1);
  const farAverage = Math.max(rim * 0.78, envelope * (lake ? 0.19 : 0.3));
  return { crest, trail, edge, band: opacity * resolved + farAverage * (1 - resolved) };
}
export function shoreWetness(depth, phase, lake = false) {
  const now = shoreProfile(depth, 1, phase, lake).signed;
  const recent = shoreProfile(depth, 1, phase - 0.92, lake).signed;
  const margin = lake ? 0.18 : 0.47;
  const older = shoreProfile(depth, 1, phase - 1.7, lake).signed;
  const damp = smooth(-margin, 0, Math.max(now, recent, older - 0.035));
  const wash = smooth(-0.025, 0.075, now);
  return clamp(damp * 0.62 + wash * 0.38, 0, 1);
}
export function waterComposite({ body, refl, spec, fr, transmission, foam, foamColor, coverage = 1 }) {
  const tr = clamp(transmission, 0, 1 - fr),
    alpha = (1 - tr * (1 - foam)) * coverage;
  return [
    ...body.map(
      (v, i) => ((v * (1 - fr - tr) + refl[i] * fr + spec[i]) * (1 - foam) + foamColor[i] * foam) * coverage
    ),
    alpha
  ];
}
// Shared continuous central-gradient field; no texel-aligned normal jumps.
export const SHORE_WGSL = /* wgsl */ `fn shoreBed(xz:vec2f)->vec3f {
  if(any(abs(xz)>=vec2f(f.worldInfo.x*0.5))){
    return vec3f(-130.0,0.0,0.0);
  }
  return worldSurface(xz);
}
fn shorePhase(xz:vec2f,lake:bool,t:f32)->f32 {
  // A slow, spatially coherent swell; no grid-aligned stripe at the bank.
  return t*select(${SHORE.sea.rate},${SHORE.lake.rate},lake)+dot(xz,select(vec2f(0.021,0.017),vec2f(0.047,-0.036),lake))+noise(xz*0.038)*2.1;
}
fn shoreRunup(depth:f32,phase:f32,lake:bool)->f32 {
  let c=cos(phase);
  return select(${SHORE.sea.runup},${SHORE.lake.runup},lake)*(0.1+0.9*c+0.12*(c*c-1.0))*(1.0-smoothstep(0.0,select(${SHORE.sea.fadeDepth},${SHORE.lake.fadeDepth},lake),abs(depth)));
}
fn shoreDistance(depth:f32,slope:f32,lake:bool)->f32 {
  return depth/clamp(slope,select(${SHORE.sea.slopeFloor},${SHORE.lake.slopeFloor},lake),1.4);
}
fn shoreWetness(depth:f32,phase:f32,lake:bool)->vec2f {
  // Retain the previous swash mark for a fraction of a wave period, so
  // retreat leaves a damp strip rather than an instantly dry border.
  let now=depth+shoreRunup(depth,phase,lake);
  let recent=depth+shoreRunup(depth,phase-0.92,lake);
  let older=depth+shoreRunup(depth,phase-1.70,lake);
  let damp=smoothstep(-select(0.47,0.18,lake),0.0,max(max(now,recent),older-.035));
  let wash=smoothstep(-0.025,0.075,now);
  return vec2f(clamp(damp*0.62+wash*0.38,0.0,1.0),wash);
}
fn shoreSand(xz:vec2f,lake:bool,pixel:f32,baseNoise:f32)->vec3f {
  // Reuse the terrain's already evaluated medium-scale noise. Spend the
  // remaining samples on grains only when they are actually resolvable.
  let macroNoise=baseNoise*0.65+noise(xz*0.89+vec2f(12.8,7.1))*0.35;
  let detail=1.0-smoothstep(0.045,0.23,pixel);
  let sand=mix(vec3f(0.36,0.285,0.18),vec3f(0.60,0.49,0.31),macroNoise);
  let silt=mix(vec3f(0.38,0.30,0.20),vec3f(0.57,0.47,0.32),macroNoise);
  var col=mix(sand,silt,select(0.0,0.66,lake));
  if(detail>0.001){
    let grains=noise(xz*19.0);
    let gravel=smoothstep(0.78,0.96,noise(xz*5.4))*detail;
    col*= (1.0+(grains-0.5)*0.20*detail)*(1.0-gravel*0.25);
  }
  return col;
}
fn shoreTransmission(depth:f32,viewY:f32,fr:f32,lake:bool)->f32 {
  // Existing opaque scene is the actual visible bottom. Approximate Beer-Lambert
  // extinction; no costly scene-color copy, refraction pass or SSR.
  let path=max(depth,0.0)/max(0.32,viewY);
  return (1.0-fr)*exp(-path*select(${SHORE.sea.absorption},${SHORE.lake.absorption},lake));
}
fn shoreCoverage(depth:f32)->f32 {
  let aa=clamp(fwidth(depth)*0.82,0.014,0.24);
  return smoothstep(-aa,aa,depth);
}
`;
// Used by both water shaders. Filtered, pre-baked irregular foam lace, advected
// toward the shore; wave fronts follow depth / local slope, not a flat height band.
export const SHORE_FOAM_WGSL = /* wgsl */ `@group(0) @binding(7) var shoreFoamTex:texture_2d<f32>;
// Returns foam opacity and the finer bubble brightness in the same two samples
// previously used by the shoreline. No foam history buffer or new texture.
fn shoreFoam(xz:vec2f,distance:f32,meanDistance:f32,phase:f32,lake:bool,pixel:f32,gradient:vec2f)->vec2f {
  let d=max(distance,0.0);
  let width=select(${SHORE.sea.foamWidth},${SHORE.lake.foamWidth},lake);
  let normal=gradient/max(length(gradient),0.001);
  let k=select(${SHORE.sea.waveNumber},${SHORE.lake.waveNumber},lake);
  // Two existing texture reads: coarse islands and fine bubbles. Never use
  // the lace mask to erase the dense white breaking crest or leading edge.
  let scale=select(0.32,0.62,lake);
  let uv=(xz-normal*(select(0.42,0.22,lake)*sin(phase)))*scale;
  let lod=clamp(log2(max(pixel*256.0*scale,1.0)),0.0,8.0);
  let coarse=textureSampleLevel(shoreFoamTex,sampR,uv,lod);
  let fine=textureSampleLevel(shoreFoamTex,sampR,uv*2.03+vec2f(0.37,0.61),min(lod+1.0,8.0));
  let theta=phase+max(meanDistance,0.0)*k+(coarse.b-0.5)*0.68;
  let c=cos(theta);
  let wake=sin(theta);
  let aa=clamp(pixel*k*0.55,0.025,0.55);
  let crest=smoothstep(0.60-aa,0.92,c);
  let trail=smoothstep(-0.06,0.62,wake)*smoothstep(-0.96,0.60,c);
  let envelope=1.0-smoothstep(width*0.38,width,d);
  let ew=select(${SHORE.sea.edgeWidth},${SHORE.lake.edgeWidth},lake)*(0.72+0.65*coarse.b);
  let edge=1.0-smoothstep(ew*0.18,ew+min(pixel*0.75,0.58),d);
  let retreat=smoothstep(0.05,0.9,sin(phase));
  let rim=edge*(0.76+0.24*retreat);
  let head=crest*envelope;
  let dense=max(rim,head*select(0.98,0.86,lake));
  let pores=0.81+0.19*coarse.r;
  let lace=smoothstep(0.24,0.63,coarse.r*0.70+fine.g*0.30);
  let backwash=smoothstep(.20,.88,-sin(theta*.5+phase*.5))*edge*(1.0-.75*head);
  let film=max(trail*envelope*select(0.68,0.52,lake)*(0.28+0.72*lace),backwash*.28*lace);
  let opacity=clamp(max(dense*pores,film*(0.72+0.28*coarse.b)),0.0,1.0);
  let resolved=1.0-smoothstep(0.12,1.35,pixel);
  // Preserve a bright, area-averaged rim when the crest is subpixel.
  let farAverage=max(rim*0.72,envelope*select(0.26,0.17,lake));
  return vec2f(mix(farAverage,opacity,resolved),mix(0.82,1.10,fine.g));
}
fn whiteFoam(sunY:f32,bubbles:f32)->vec3f {
  // Aerated water is a diffuse, highly scattering material, not transparent
  // blue water. Keep neutral HDR highlights instead of multiplying by the
  // dark, saturated water-body light tint. At night it still becomes dark.
  let lit=max(daylight(sunY),goldenHour(sunY)*0.60);
  let dayColor=mix(vec3f(1.18,1.21,1.16),vec3f(1.24,0.92,0.64),goldenHour(sunY)*0.68);
  return mix(vec3f(0.10,0.15,0.25),dayColor,lit)*bubbles;
}
fn compositeWater(body:vec3f,refl:vec3f,specular:vec3f,fr:f32,tr:f32,foam:f32,foamColor:vec3f,coverage:f32,p:vec3f)->vec4f {
  let opacity=1.0-tr*(1.0-foam);
  let rgb=mix(body*(1.0-fr-tr)+refl*fr+specular,foamColor,foam);
  // Fog the premultiplied contribution only. Destination terrain is already fogged.
  let v=p-f.camera.xyz;
  let t=clamp(1.0-exp(-length(v)*hazeDensity(p)),0.0,0.97);
  return vec4f(mix(rgb,hazeColor(normalize(v))*opacity,t)*coverage,opacity*coverage);
}
`;
