import { BANK_WGSL } from '../world/bank-material.js';
// World textures use texel-center convention from Landscape Rendering's World.heightAt().
export const WORLD_WGSL = `fn sampleWorld(tex: texture_2d<f32>, xz: vec2f) -> f32 {
  let dim=vec2i(textureDimensions(tex,0));
  let p=clamp((xz/worldInfo.x+0.5)*vec2f(dim)-0.5,vec2f(0),vec2f(dim-1));
  let i=min(vec2i(floor(p)),dim-2);
  let f=p-vec2f(i);
  let a=textureLoad(tex,i,0).r;
  let b=textureLoad(tex,i+vec2i(1,0),0).r;
  let c=textureLoad(tex,i+vec2i(0,1),0).r;
  let d=textureLoad(tex,i+vec2i(1,1),0).r;
  return mix(mix(a,b,f.x),mix(c,d,f.x),f.y);
}
// Bilinearly interpolate central-difference gradients at the four texel
// centres, NOT the discontinuous derivative of a bilinear height patch.
// The 12 unique heights also reconstruct the unchanged bilinear elevation.
fn worldSurface(xz:vec2f)->vec3f {
  let dim=vec2i(textureDimensions(terrainHeight,0));
  let p=clamp((xz/worldInfo.x+0.5)*vec2f(dim)-0.5,vec2f(0.0),vec2f(dim-1));
  let i=min(vec2i(floor(p)),dim-2);
  let q=p-vec2f(i);
  let lo=vec2i(0);
  let hi=dim-1;
  let a=textureLoad(terrainHeight,i,0).r;
  let b=textureLoad(terrainHeight,i+vec2i(1,0),0).r;
  let c=textureLoad(terrainHeight,i+vec2i(0,1),0).r;
  let d=textureLoad(terrainHeight,i+vec2i(1,1),0).r;
  let l0=textureLoad(terrainHeight,clamp(i+vec2i(-1,0),lo,hi),0).r;
  let l1=textureLoad(terrainHeight,clamp(i+vec2i(-1,1),lo,hi),0).r;
  let r0=textureLoad(terrainHeight,clamp(i+vec2i(2,0),lo,hi),0).r;
  let r1=textureLoad(terrainHeight,clamp(i+vec2i(2,1),lo,hi),0).r;
  let t0=textureLoad(terrainHeight,clamp(i+vec2i(0,-1),lo,hi),0).r;
  let t1=textureLoad(terrainHeight,clamp(i+vec2i(1,-1),lo,hi),0).r;
  let b0=textureLoad(terrainHeight,clamp(i+vec2i(0,2),lo,hi),0).r;
  let b1=textureLoad(terrainHeight,clamp(i+vec2i(1,2),lo,hi),0).r;
  let gx=mix(mix(b-l0,r0-a,q.x),mix(d-l1,r1-c,q.x),q.y);
  let gz=mix(mix(c-t0,d-t1,q.x),mix(b0-a,b1-b,q.x),q.y);
  return vec3f(mix(mix(a,b,q.x),mix(c,d,q.x),q.y),vec2f(gx,gz)*vec2f(dim)/(2.0*worldInfo.x));
}
fn heightAt(xz:vec2f)->f32{
  return sampleWorld(terrainHeight,xz);
}
fn forestAt(xz:vec2f)->f32{
  return sampleWorld(terrainDensity,xz);
}
fn land(xz:vec2f,h:f32)->bool{
  return all(abs(xz)<vec2f(worldInfo.x*0.5)) && h>0.3 && (distance(xz,lake.xy)>lake.w || h>lake.z+0.3);
}
`;
// Replace global names with the uniform fields of the owning shader.
export function worldWGSL(info, lake) {
  return (WORLD_WGSL + BANK_WGSL).replaceAll('worldInfo', info).replaceAll(/\blake\b/g, lake);
}
