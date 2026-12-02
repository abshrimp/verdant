// Only the unresolved galactic light / dust is baked. Individual stars are
// rendered by the separate instanced star pipeline (star-field.js).
export const NIGHT_SKY_WGSL = /* wgsl */ `@group(0) @binding(1) var galaxyMap:texture_2d<f32>;
@group(0) @binding(2) var galaxySampler:sampler;
fn skyClock()->vec2f{
  return normalize(vec2f(-f.sun.y/.88,f.sun.x));
}
fn stellarDirection(dir:vec3f)->vec3f {
  let clock=skyClock();
  let c=clock.x;
  let s=clock.y;
  return vec3f(dir.x*c-dir.z*s,dir.y,dir.x*s+dir.z*c);
}
fn galacticUV(dir:vec3f)->vec2f {
  let core=normalize(vec3f(-.92,.42,-.12));
  let pole=normalize(cross(core,vec3f(.22,.38,.90)));
  let along=cross(pole,core);
  return vec2f(atan2(dot(dir,along),dot(dir,core))*.159154943+.5,.5-asin(clamp(dot(dir,pole),-1.,1.))*.318309886);
}
fn nightRadiance(dir:vec3f,pixel:f32)->vec3f {
  let uv=galacticUV(stellarDirection(dir));
  let poleScale=max(.08,sin(uv.y*3.14159265));
  let lod=max(0.,log2(max(pixel*651.9/poleScale,1.)));
  let galaxy=textureSampleLevel(galaxyMap,galaxySampler,uv,lod).rgb;
  return galaxy*1.18*smoothstep(.006,.20,dir.y);
}
`;
